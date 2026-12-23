import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { publicOrigin } from "@/mcp/http";
import { authenticate } from "@/services/auth";
import { AppError, badRequest } from "@/services/errors";
import {
  approveAuthorization,
  checkAuthorizeRequest,
  denyAuthorization,
  exchangeToken,
  listConnections,
  OAUTH_SCOPE,
  OAuthError,
  registerClient,
  returnsTo,
  revokeConnection,
  revokeToken,
  type AuthorizeParams,
  type ClientCredentials,
} from "@/services/oauth";
import { toPublicUser } from "@/services/profile";
import { enforceRateLimit, RATE_LIMITS } from "@/services/rate-limit";
import type { ApiEnv } from "../context";
import { clientIp, requireAuth, sessionToken } from "../http";
import { errorJson } from "../schemas";

/**
 * The OAuth 2.1 authorization server, as far as HTTP goes.
 *
 * Three endpoints are called by APPS, from anywhere, without cookies, and
 * answer in the shapes the OAuth specifications define:
 *   POST /api/oauth/register   an app introduces itself       (RFC 7591)
 *   POST /api/oauth/token      a code or refresh token -> tokens
 *   POST /api/oauth/revoke     an app hands a token back      (RFC 7009)
 *
 * Two are called by OUR OWN consent page, with the user's session cookie:
 *   GET  /api/oauth/authorize/request    "is this request genuine, and who is asking?"
 *   POST /api/oauth/authorize/decision   the user's yes or no
 *
 * And two let a user see and end what they approved:
 *   GET /api/me/connections, DELETE /api/me/connections/{id}
 */
export const oauthRoutes = new OpenAPIHono<ApiEnv>();

const open = cors({
  origin: "*",
  allowMethods: ["POST", "OPTIONS"],
  allowHeaders: ["Content-Type", "Authorization", "Mcp-Protocol-Version"],
});
for (const path of ["/oauth/register", "/oauth/token", "/oauth/revoke"]) oauthRoutes.use(path, open);

const MAX_BODY_BYTES = 32 * 1024;

const originOf = (c: Context) => {
  const origin = publicOrigin(c.req.raw);
  if (!origin) throw badRequest("BAD_REQUEST", "Could not work out this server's address.");
  return origin;
};

/** Failures of the three app-facing endpoints, in the wording the OAuth specifications define. */
function protocolError(c: Context, err: unknown): Response {
  c.header("Cache-Control", "no-store");
  if (err instanceof OAuthError) {
    if (err.status === 401) c.header("WWW-Authenticate", 'Basic realm="Twiggy OAuth"');
    return c.json({ error: err.error, error_description: err.description }, err.status as 400 | 401);
  }
  if (err instanceof AppError && err.code === "RATE_LIMITED") {
    c.header("Retry-After", String(err.details?.retry_after_seconds ?? 60));
    return c.json({ error: "temporarily_unavailable", error_description: err.message }, 429);
  }
  throw err;
}

/** A token-endpoint body: form-encoded by the standard; JSON is accepted too, because some clients send it. */
async function readForm(c: Context): Promise<Record<string, string>> {
  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) throw new OAuthError("invalid_request", "The request body is too large.");
  const out: Record<string, string> = {};
  if (text.trimStart().startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new OAuthError("invalid_request", "The request body is not valid JSON.");
    }
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === "string") out[k] = v;
    return out;
  }
  for (const [k, v] of new URLSearchParams(text)) out[k] = v;
  return out;
}

/** Client credentials from HTTP Basic, or from the body. */
function credentialsOf(c: Context, form: Record<string, string>): ClientCredentials {
  const basic = /^Basic\s+(\S+)\s*$/i.exec(c.req.header("authorization") ?? "");
  if (basic) {
    try {
      const decoded = Buffer.from(basic[1]!, "base64").toString("utf8");
      const colon = decoded.indexOf(":");
      if (colon > 0) {
        return {
          clientId: decodeURIComponent(decoded.slice(0, colon)),
          clientSecret: decodeURIComponent(decoded.slice(colon + 1)),
        };
      }
    } catch {
      /* fall through to the body */
    }
  }
  return { clientId: form.client_id ?? null, clientSecret: form.client_secret ?? null };
}

/* ----------------------------- called by apps ----------------------------- */

const oauthError = z.object({ error: z.string(), error_description: z.string() });
const oauthErrorJson = (description: string) => ({
  description,
  content: { "application/json": { schema: oauthError } },
});

oauthRoutes.openAPIRegistry.registerPath({
  method: "post",
  path: "/oauth/register",
  tags: ["OAuth"],
  summary: "Register an app (dynamic client registration, RFC 7591)",
  description:
    "An MCP client introduces itself and receives a client_id. Open to anyone, which is why the consent page never " +
    "trusts the name an app gives itself and always shows where it will send the user back to.",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            redirect_uris: z.array(z.string()).openapi({ example: ["https://claude.ai/api/mcp/auth_callback"] }),
            client_name: z.string().optional(),
            token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Registered.",
      content: { "application/json": { schema: z.object({ client_id: z.string() }) } },
    },
    400: oauthErrorJson("Invalid client metadata or redirect address."),
  },
});

oauthRoutes.post("/oauth/register", async (c) => {
  try {
    const db = c.get("db");
    await enforceRateLimit(db, `oauth:register:ip:${clientIp(c)}`, RATE_LIMITS.oauthRegisterPerIp, c.get("now"));
    const text = await c.req.text();
    if (text.length > MAX_BODY_BYTES) throw new OAuthError("invalid_client_metadata", "The request body is too large.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new OAuthError("invalid_client_metadata", "The request body must be JSON.");
    }
    c.header("Cache-Control", "no-store");
    return c.json(await registerClient(db, body, c.get("now")), 201);
  } catch (err) {
    return protocolError(c, err);
  }
});

oauthRoutes.openAPIRegistry.registerPath({
  method: "post",
  path: "/oauth/token",
  tags: ["OAuth"],
  summary: "Exchange an authorization code or a refresh token for tokens",
  description:
    "Form-encoded. `grant_type=authorization_code` needs `code`, `code_verifier` (PKCE) and `client_id`. " +
    "`grant_type=refresh_token` needs `refresh_token` and `client_id`; the refresh token is replaced on every use.",
  responses: {
    200: {
      description: "Tokens.",
      content: {
        "application/json": {
          schema: z.object({
            access_token: z.string(),
            token_type: z.literal("Bearer"),
            expires_in: z.number(),
            refresh_token: z.string(),
            scope: z.string(),
          }),
        },
      },
    },
    400: oauthErrorJson("invalid_grant, invalid_request, unsupported_grant_type or invalid_target."),
    401: oauthErrorJson("invalid_client."),
  },
});

oauthRoutes.post("/oauth/token", async (c) => {
  try {
    const db = c.get("db");
    await enforceRateLimit(db, `oauth:token:ip:${clientIp(c)}`, RATE_LIMITS.oauthTokenPerIp, c.get("now"));
    const form = await readForm(c);
    const tokens = await exchangeToken(db, form, credentialsOf(c, form), c.get("now"));
    c.header("Cache-Control", "no-store");
    c.header("Pragma", "no-cache");
    return c.json(tokens, 200);
  } catch (err) {
    return protocolError(c, err);
  }
});

oauthRoutes.openAPIRegistry.registerPath({
  method: "post",
  path: "/oauth/revoke",
  tags: ["OAuth"],
  summary: "Hand a token back (RFC 7009)",
  description: "Form-encoded `token` and `client_id`. Revoking a refresh token ends the whole connection. Always 200.",
  responses: { 200: { description: "Done (whether or not the token existed)." } },
});

oauthRoutes.post("/oauth/revoke", async (c) => {
  try {
    const db = c.get("db");
    await enforceRateLimit(db, `oauth:token:ip:${clientIp(c)}`, RATE_LIMITS.oauthTokenPerIp, c.get("now"));
    const form = await readForm(c);
    await revokeToken(db, form.token ?? "", credentialsOf(c, form), c.get("now"));
    c.header("Cache-Control", "no-store");
    return c.json({}, 200);
  } catch (err) {
    return protocolError(c, err);
  }
});

/* ----------------------- called by our consent page ------------------------ */

const AuthorizeParamsSchema = z.object({
  response_type: z.string().max(100).nullish(),
  client_id: z.string().max(500).nullish(),
  redirect_uri: z.string().max(2000).nullish(),
  code_challenge: z.string().max(200).nullish(),
  code_challenge_method: z.string().max(20).nullish(),
  scope: z.string().max(500).nullish(),
  state: z.string().max(4000).nullish(),
  resource: z.string().max(500).nullish(),
});

const AppSchema = z.object({
  name: z.string().openapi({ description: "What the app calls itself. Not verified." }),
  returns_to: z.string().openapi({ description: "Where the user is sent after deciding. This part is verified." }),
  identified_by: z.enum(["registration", "metadata document"]),
  website: z.string().nullable(),
});

const ReviewSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    app: AppSchema,
    scope: z.string(),
    resource: z.string(),
    account: z
      .object({ name: z.string(), email: z.string().nullable(), is_guest: z.boolean() })
      .nullable()
      .openapi({ description: "Who is signed in on this browser, or null." }),
  }),
  z.object({
    status: z.literal("error"),
    error: z.string(),
    message: z.string(),
    redirect_to: z.string().nullable().openapi({ description: "Where to take the error, or null to show it here." }),
  }),
]);

const reviewRequest = createRoute({
  method: "get",
  path: "/oauth/authorize/request",
  tags: ["OAuth"],
  summary: "Check an authorization request (used by the consent page)",
  request: { query: AuthorizeParamsSchema },
  responses: {
    200: { description: "What to show.", content: { "application/json": { schema: ReviewSchema } } },
    429: errorJson("Too many requests."),
  },
});

oauthRoutes.openapi(reviewRequest, async (c) => {
  const db = c.get("db");
  const now = c.get("now");
  // Checking a request may fetch an app's metadata document, so it is not free to call.
  await enforceRateLimit(db, `oauth:authorize:ip:${clientIp(c)}`, RATE_LIMITS.oauthAuthorizePerIp, now);
  const origin = originOf(c);
  const params: AuthorizeParams = c.req.valid("query");
  const check = await checkAuthorizeRequest(db, params, origin, { fetchDocument: c.get("clientDocuments"), now });
  if (!check.ok) {
    return c.json(
      { status: "error" as const, error: check.error, message: check.description, redirect_to: check.redirect },
      200,
    );
  }
  const session = await authenticate(db, sessionToken(c), ["session"], now);
  const user = session ? toPublicUser(session.user) : null;
  return c.json(
    {
      status: "ready" as const,
      app: {
        name: check.client.name,
        returns_to: returnsTo(check.redirectUri),
        identified_by: check.client.kind === "document" ? ("metadata document" as const) : ("registration" as const),
        website: check.client.clientUri ? returnsTo(check.client.clientUri) : null,
      },
      scope: check.scope,
      resource: check.resource,
      account: user ? { name: user.name, email: user.email, is_guest: session!.user.email === null } : null,
    },
    200,
  );
});

const decide = createRoute({
  method: "post",
  path: "/oauth/authorize/decision",
  tags: ["OAuth"],
  summary: "Approve or deny an authorization request (used by the consent page)",
  description:
    "Needs the browser session: an access token cannot approve another app. Every approval is an explicit click; " +
    "nothing is ever approved automatically.",
  security: [{ cookieAuth: [] }],
  request: {
    body: {
      content: { "application/json": { schema: z.object({ approve: z.boolean(), request: AuthorizeParamsSchema }) } },
      required: true,
    },
  },
  responses: {
    200: {
      description: "Where to send the browser next.",
      content: { "application/json": { schema: z.object({ redirect_to: z.string() }) } },
    },
    400: errorJson("The authorization request is not valid."),
    401: errorJson("Not signed in."),
  },
});

oauthRoutes.use("/oauth/authorize/decision", requireAuth(["session"]));

oauthRoutes.openapi(decide, async (c) => {
  const db = c.get("db");
  const now = c.get("now");
  const user = c.get("auth").user;
  await enforceRateLimit(db, `oauth:decision:user:${user.id}`, RATE_LIMITS.oauthDecisionPerUser, now);
  const origin = originOf(c);
  const { approve, request } = c.req.valid("json");
  const check = await checkAuthorizeRequest(db, request, origin, { fetchDocument: c.get("clientDocuments"), now });
  if (!check.ok) {
    throw badRequest("AUTHORIZATION_REQUEST_INVALID", check.description, {
      error: check.error,
      redirect_to: check.redirect,
    });
  }
  const redirect_to = approve
    ? await approveAuthorization(db, user, check, origin, now)
    : denyAuthorization(check, origin);
  return c.json({ redirect_to }, 200);
});

/* ------------------------------ connected apps ----------------------------- */

const ConnectionSchema = z.object({
  id: z.string(),
  app_name: z.string(),
  returns_to: z.string(),
  connected_at: z.string(),
  last_used_at: z.string().nullable(),
});

const connections = createRoute({
  method: "get",
  path: "/me/connections",
  tags: ["OAuth"],
  summary: "Apps I have connected",
  security: [{ cookieAuth: [] }],
  responses: {
    200: {
      description: "Live connections.",
      content: {
        "application/json": {
          schema: z.object({ connections: z.array(ConnectionSchema), scope: z.string(), mcp_url: z.string() }),
        },
      },
    },
    401: errorJson("Not signed in."),
  },
});

const disconnect = createRoute({
  method: "delete",
  path: "/me/connections/{id}",
  tags: ["OAuth"],
  summary: "Disconnect an app",
  description: "Its access and refresh tokens stop working immediately.",
  security: [{ cookieAuth: [] }],
  request: { params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) }) },
  responses: {
    204: { description: "Disconnected." },
    401: errorJson("Not signed in."),
    404: errorJson("No such connection."),
  },
});

// Like token management: a browser session only, so nothing an app holds can alter what apps hold.
oauthRoutes.use("/me/connections", requireAuth(["session"]));
oauthRoutes.use("/me/connections/*", requireAuth(["session"]));

oauthRoutes.openapi(connections, async (c) =>
  c.json(
    {
      connections: await listConnections(c.get("db"), c.get("auth").user.id, c.get("now")),
      scope: OAUTH_SCOPE,
      mcp_url: `${originOf(c)}/mcp`,
    },
    200,
  ),
);

oauthRoutes.openapi(disconnect, async (c) => {
  await revokeConnection(c.get("db"), c.get("auth").user.id, c.req.valid("param").id, c.get("now"));
  return c.body(null, 204);
});
