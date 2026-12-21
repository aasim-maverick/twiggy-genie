import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AppError } from "@/services/errors";
import { SERVER_INSTRUCTIONS } from "./instructions";
import { TOOLS, type ToolContext } from "./tools";

export const SERVER_INFO = { name: "twiggy", title: "Twiggy food delivery", version: "1.0.0" } as const;

/**
 * Turns a refusal from the service layer into a tool result an agent can act on.
 *
 * MCP distinguishes two kinds of failure. A protocol error (unknown tool,
 * malformed request) is a JSON-RPC error and usually never reaches the model.
 * A tool that ran and said "no" must come back as a normal result with
 * `isError: true`, because that is what the model reads and recovers from.
 * Every guardrail refusal therefore travels this way, with the stable error
 * code, the explanation and the structured details (such as safe alternatives).
 */
export function toolError(err: unknown): CallToolResult {
  if (err instanceof AppError) {
    return {
      isError: true,
      content: [
        { type: "text", text: `REFUSED (${err.code}): ${err.message}` },
        {
          type: "text",
          text: JSON.stringify({ error: { code: err.code, message: err.message, details: err.details ?? {} } }),
        },
      ],
    };
  }
  console.error("[mcp] unhandled tool error", err);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: "FAILED (INTERNAL_ERROR): Something went wrong on Twiggy's side. Nothing was changed. Try again.",
      },
    ],
  };
}

/**
 * Builds an MCP server whose tools act for exactly one user.
 *
 * The user is baked into the server instance through `ctx`, never taken from
 * tool arguments: there is no "user_id" parameter anywhere, so a model cannot
 * be talked into acting on someone else's cart. The HTTP endpoint creates one
 * of these per request, after authenticating the bearer token.
 */
export function createMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer(SERVER_INFO, {
    instructions: SERVER_INSTRUCTIONS,
    capabilities: { tools: {} },
  });

  for (const spec of TOOLS) {
    server.registerTool(
      spec.name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.input,
        outputSchema: spec.output,
        annotations: { title: spec.title, ...spec.annotations },
      },
      async (args: unknown): Promise<CallToolResult> => {
        try {
          const result = await spec.run(args ?? {}, ctx);
          return {
            // Text first, for clients and models that do not read structured content.
            content: [
              { type: "text", text: spec.summarize(result) },
              { type: "text", text: JSON.stringify(result) },
            ],
            structuredContent: result as Record<string, unknown>,
          };
        } catch (err) {
          return toolError(err);
        }
      },
    );
  }

  return server;
}
