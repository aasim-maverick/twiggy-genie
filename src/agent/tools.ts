import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { dynamicTool, jsonSchema, type ToolSet } from "ai";
import { createMcpServer } from "@/mcp/server";
import type { ToolContext } from "@/mcp/tools";

/**
 * Genie's hands.
 *
 * Genie does not call Twiggy's services directly. It connects an MCP client to
 * the Twiggy MCP server and uses the tools it finds there: the same tools, the
 * same schemas and the same refusals that Claude or the organisers' harness
 * get. The only difference is the wire: the client and server are linked in
 * memory, so there is no HTTP hop.
 *
 * On top of that sits the one thing only Genie's own harness can know: whether
 * the human has actually said yes. `PlaceOrderGate` carries that fact from the
 * turn policy into the place_order tool.
 */

/** What every tool call hands to the UI (and, compacted, to the model). */
export interface ToolOutput {
  ok: boolean;
  /** One line, safe to show. Starts with "REFUSED (CODE)" when ok is false. */
  summary: string;
  /** The tool's structured result (see src/contracts/schemas.ts) when ok. */
  data?: Record<string, unknown>;
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

export interface PlaceOrderGate {
  /** True only when the turn policy saw a clean yes to a waiting preview. */
  allowed: boolean;
  /** The preview the user said yes to. The model does not get to choose another. */
  confirmationId: string | null;
  /** Present only if a second confirmation was already requested in an EARLIER turn. */
  reconfirmationCode: string | null;
  /** Set after the first attempt in this turn, so there cannot be a second. */
  attempted: boolean;
}

export const closedGate = (): PlaceOrderGate => ({
  allowed: false,
  confirmationId: null,
  reconfirmationCode: null,
  attempted: false,
});

export interface TwiggyConnection {
  client: Client;
  definitions: Awaited<ReturnType<Client["listTools"]>>["tools"];
  close: () => Promise<void>;
}

export async function connectTwiggyTools(ctx: ToolContext): Promise<TwiggyConnection> {
  const server = createMcpServer(ctx);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "genie", version: "1.0.0" });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  return {
    client,
    definitions: tools,
    close: async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    },
  };
}

function refusal(code: string, message: string): ToolOutput {
  return { ok: false, summary: `REFUSED (${code}): ${message}`, error: { code, message } };
}

async function callTwiggy(client: Client, name: string, args: Record<string, unknown>): Promise<ToolOutput> {
  const result = await client.callTool({ name, arguments: args });
  const blocks = ((result.content ?? []) as Array<{ type: string; text?: string }>).map((b) => b.text ?? "");
  if (result.isError) {
    const json = blocks.find((t) => t.startsWith('{"error"'));
    const error = json
      ? (JSON.parse(json) as { error: NonNullable<ToolOutput["error"]> }).error
      : { code: "TOOL_ERROR", message: blocks.join(" ") };
    return { ok: false, summary: blocks[0] ?? `REFUSED (${error.code}): ${error.message}`, error };
  }
  return { ok: true, summary: blocks[0] ?? "Done.", data: (result.structuredContent ?? {}) as Record<string, unknown> };
}

/**
 * Wraps the MCP tools as AI SDK tools and installs the confirmation gate.
 *
 * The gate is the code-level answer to "always waits for yes before ordering":
 *  - place_order runs only if the turn policy unlocked it;
 *  - its arguments are overwritten with the preview the user actually saw, so
 *    the model cannot substitute a different confirmation id;
 *  - it runs at most once per turn, so a model cannot answer the "please ask
 *    the user again" challenge by simply calling it a second time;
 *  - the reconfirmation code is supplied only if it already existed when the
 *    turn began, which means a human turn happened after it was issued.
 *
 * A second, smaller guard rides along: the budget the user stated for this
 * order ("under 300"). The model is asked to pass it to preview_order, and
 * usually does. "Usually" is not good enough for money, so the wrapper passes
 * it regardless, and never lets the model raise it. A preview above it comes
 * back flagged OVER_BUDGET and placing it needs a second yes.
 */
export function buildToolSet(
  conn: TwiggyConnection,
  gate: PlaceOrderGate,
  options: { orderBudget?: number | null } = {},
): ToolSet {
  const orderBudget = options.orderBudget ?? null;
  const tools: ToolSet = {};
  for (const def of conn.definitions) {
    tools[def.name] = dynamicTool({
      description: def.description ?? def.name,
      inputSchema: jsonSchema(def.inputSchema as Parameters<typeof jsonSchema>[0]),
      execute: async (input): Promise<ToolOutput> => {
        let args = (input ?? {}) as Record<string, unknown>;

        if (def.name === "place_order") {
          if (!gate.allowed || !gate.confirmationId) {
            return refusal(
              "CONFIRMATION_GATE",
              "The user has not confirmed an order preview in their latest message, so nothing was placed. " +
                "Show the preview (call preview_order if the cart changed) and ask the user to confirm. Their reply will unlock this.",
            );
          }
          if (gate.attempted) {
            return refusal(
              "CONFIRMATION_GATE",
              "place_order was already attempted in this turn. Nothing more was placed. Tell the user what happened and wait for their reply.",
            );
          }
          gate.attempted = true;
          args = {
            confirmation_id: gate.confirmationId,
            ...(gate.reconfirmationCode ? { reconfirmation_code: gate.reconfirmationCode } : {}),
          };
        }

        if (def.name === "preview_order" && orderBudget !== null) {
          const asked = Number(args.max_total);
          args = {
            ...args,
            max_total: Number.isFinite(asked) && asked > 0 ? Math.min(asked, orderBudget) : orderBudget,
          };
        }

        try {
          return await callTwiggy(conn.client, def.name, args);
        } catch (err) {
          console.error(`[genie] tool ${def.name} failed`, err);
          return refusal("TOOL_UNAVAILABLE", "That action could not be completed right now. Nothing was changed.");
        }
      },
      // The UI gets the full result; the model gets a trimmed one to save tokens and time.
      toModelOutput: ({ output }) => ({ type: "text", value: renderForModel(output as ToolOutput) }),
    });
  }
  return tools;
}

/* -------------------------------------------------------------------------- */
/* What the model reads                                                        */
/* -------------------------------------------------------------------------- */

/** Fields that help a screen but not a decision. Dropped from what the model sees. */
const NOT_FOR_MODEL = new Set([
  "description",
  "open_hours",
  "price_band",
  "distance_km",
  "restaurant_id",
  "jain_friendly",
  "currency",
  "delivery_fee",
  "subtotal",
  "simulation_speed",
  "timeline",
  "progress",
  "estimated_delivery_at",
  "placed_at",
  "expires_at",
  "understood",
  "max_price_source",
  "eta_measured_to",
  "cancelled_at",
  "cancel_reason",
  "line_total",
]);

export function compactForModel(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactForModel);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (NOT_FOR_MODEL.has(k) || v === null || v === undefined) continue;
      if (Array.isArray(v) && v.length === 0) continue;
      out[k] = compactForModel(v);
    }
    return out;
  }
  return value;
}

export function renderForModel(output: ToolOutput): string {
  if (!output.ok) {
    const details =
      output.error?.details && Object.keys(output.error.details).length > 0
        ? `\n${JSON.stringify(compactForModel(output.error.details))}`
        : "";
    return `${output.summary}${details}`;
  }
  return `${output.summary}\n${JSON.stringify(compactForModel(output.data))}`;
}
