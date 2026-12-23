import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Db } from "@/db/client";
import { authenticate } from "@/services/auth";
import { authenticateAccessToken, OAUTH_SCOPE } from "@/services/oauth";
import { getUser } from "@/services/profile";
import { AppError } from "@/services/errors";
import { enforceRateLimit, RATE_LIMITS } from "@/services/rate-limit";
import { normalizeToolArguments } from "./arguments";
import type { WeatherProvider } from "@/services/suggestions";
import { createMcpServer } from "./server";

export interface McpHttpDeps {
  db: () => Promise<Db>;
  now?: () => Date;
  /** Tests inject the weather used by get_suggestions. */
  weather?: WeatherProvider;
}

/**
 * The remote MCP endpoint (Streamable HTTP), mounted at /mcp.
 *
 * Who may call: see the three kinds of token below. An OAuth access token is
 * accepted here and only here; the REST API under /api does not take it.
 *
 * Stateless by design: every POST is authenticated on its own, gets a fresh
 * server instance bound to that user, and is answered with plain JSON. There
 * is no session to keep in memory, so it behaves the same on one long-lived
 * process or on a thousand short-lived serverless ones, and a request can be
 * handled by any instance.
 */

const CORS: Record<string, string> = {
  // Any origin may call: access is granted by the bearer token, never by cookies,
  // so a web page gains nothing here that it could not do with the token anyway.
  // This is what lets browser-based clients such as MCP Inspector connect.
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

const MAX_BODY_BYTES = 1024 * 1024;

function rpcError(status: number, code: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "Content-Type": "application/json", ...CORS, ...headers },
  });
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function bearerOf(request: Request): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  return m ? m[1]! : null;
}

/** Applies argument forgiveness to every tools/call in the body (a body may be one message or a batch). */
function normalizeBody(body: unknown): unknown {
  const fix = (message: unknown) => {
    if (typeof message !== "object" || message === null) return message;
    const m = message as { method?: unknown; params?: { name?: unknown; arguments?: unknown } };
    if (m.method === "tools/call" && m.params && typeof m.params.name === "string") {
      return { ...m, params: { ...m.params, arguments: normalizeToolArguments(m.params.name, m.params.arguments) } };
    }
    return message;
  };
  return Array.isArray(body) ? body.map(fix) : fix(body);
}

/** The address this server is reached at, as the caller sees it (behind a proxy, the forwarded one). */
export function publicOrigin(request: Request): string | null {
  try {
    const url = new URL(request.url);
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
    const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
    // Header values come from outside: accept only what looks like a host name, with an optional port.
    if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host) || !/^https?$/.test(proto)) return url.origin;
    return `${proto}://${host}`;
  } catch {
    return null;
  }
}

export async function handleMcpRequest(request: Request, deps: McpHttpDeps): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  if (request.method !== "POST") {
    // No server-initiated stream and no session to delete: the spec's answer for both is 405.
    return rpcError(405, -32000, "Method not allowed. This MCP endpoint is stateless: send JSON-RPC with POST.", {
      Allow: "POST, OPTIONS",
    });
  }

  const now = deps.now?.() ?? new Date();
  const db = await deps.db();

  /* ---- who is calling? Every request, including initialize, must carry a valid token. ---- */
  // Three kinds of token open this door: an eval token, a personal access token, or an access token an
  // assistant obtained through OAuth. Each is looked up by its own code, in its own table.
  const bearer = bearerOf(request);
  const origin = publicOrigin(request);
  const auth =
    (await authenticate(db, bearer, ["api", "eval"], now)) ?? (await authenticateAccessToken(db, bearer, now));
  if (!auth) {
    // The last part is how an assistant that has no token yet finds out how to get one (RFC 9728).
    const discovery = origin
      ? `, resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${OAUTH_SCOPE}"`
      : "";
    return rpcError(
      401,
      -32001,
      "Unauthorized. Send 'Authorization: Bearer <token>'. Get a test token from POST /api/eval/token, create one in your Twiggy account, or connect with OAuth.",
      {
        "WWW-Authenticate":
          'Bearer realm="Twiggy MCP", error="invalid_token", error_description="A valid Twiggy access token is required"' +
          discovery,
      },
    );
  }

  try {
    await enforceRateLimit(db, `mcp:user:${auth.user.id}`, RATE_LIMITS.mcpPerUser, now);
  } catch (err) {
    if (err instanceof AppError) {
      return rpcError(429, -32002, err.message, { "Retry-After": String(err.details?.retry_after_seconds ?? 60) });
    }
    throw err;
  }

  /* ---- read the JSON-RPC body ourselves so tool arguments can be normalised ---- */
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return rpcError(413, -32600, "Request body too large.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return rpcError(400, -32700, "Parse error: the body is not valid JSON.");
  }

  /* ---- one server per request, bound to this user ---- */
  const userId = auth.user.id;
  let user = auth.user;
  let fresh = true;
  const server = createMcpServer({
    db,
    // The row we just loaded serves the first read; later reads in the same request re-fetch,
    // so a batch that edits and then reads never sees a stale profile.
    user: async () => {
      if (fresh) {
        fresh = false;
        return user;
      }
      user = await getUser(db, userId);
      return user;
    },
    now: () => deps.now?.() ?? new Date(),
    weather: deps.weather,
    origin,
  });

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true, // a plain JSON answer per POST; nothing here needs a stream
  });

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request, {
      parsedBody: normalizeBody(body),
      authInfo: { token: "redacted", clientId: userId, scopes: [OAUTH_SCOPE] },
    });
    return withCors(response);
  } catch (err) {
    console.error("[mcp] transport error", err);
    return rpcError(500, -32603, "Internal error.");
  } finally {
    await server.close().catch(() => undefined);
  }
}
