import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleMcpRequest } from "@/mcp/http";
import type { TestApi } from "./api";

export const MCP_URL = "http://twiggy.test/mcp";

/** Sends one HTTP request to the MCP endpoint, exactly as the Next.js route would. */
export const mcpFetch = (api: TestApi) => (input: string | URL | Request, init?: RequestInit) =>
  handleMcpRequest(new Request(input, init), {
    db: async () => api.t.db,
    now: () => api.clock.now,
    weather: api.weather,
  });

/**
 * A REAL MCP client (the official SDK's), speaking Streamable HTTP to our
 * endpoint. Only the socket is skipped: its fetch is wired straight to the
 * request handler.
 */
export async function connectMcp(api: TestApi, token: string): Promise<Client> {
  const client = new Client({ name: "twiggy-tests", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: mcpFetch(api),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

export interface ToolOutcome<T = Record<string, unknown>> {
  isError: boolean;
  /** structuredContent on success. */
  data: T;
  /** The parsed {code, message, details} on a refusal. */
  error: { code: string; message: string; details: Record<string, unknown> } | null;
  text: string;
}

export async function callTool<T = Record<string, unknown>>(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolOutcome<T>> {
  const result = await client.callTool({ name, arguments: args });
  const blocks = (result.content ?? []) as Array<{ type: string; text?: string }>;
  const text = blocks.map((b) => b.text ?? "").join("\n");
  let error: ToolOutcome["error"] = null;
  if (result.isError) {
    const json = blocks.map((b) => b.text ?? "").find((t) => t.startsWith('{"error"'));
    error = json
      ? (JSON.parse(json) as { error: NonNullable<ToolOutcome["error"]> }).error
      : { code: "UNPARSED", message: text, details: {} };
  }
  return { isError: Boolean(result.isError), data: (result.structuredContent ?? {}) as T, error, text };
}

/** A raw JSON-RPC POST, for testing what the SDK client would never send. */
export async function rawMcp(api: TestApi, token: string | null, body: unknown, headers: Record<string, string> = {}) {
  return mcpFetch(api)(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
