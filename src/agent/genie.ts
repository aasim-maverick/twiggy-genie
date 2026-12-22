import {
  convertToModelMessages,
  createIdGenerator,
  isStepCount,
  streamText,
  toUIMessageStream,
  type LanguageModelUsage,
  type ToolSet,
  type UIMessage,
} from "ai";
import type { Db } from "@/db/client";
import { readRequest } from "@/domain";
import { viewCart } from "@/services/cart";
import { getCatalogue } from "@/services/catalogue";
import { loadMessages, openConversation, saveMessages, setTitleIfNew, type StoredMessage } from "@/services/chat";
import { badRequest } from "@/services/errors";
import { getPendingPreview, listOrders } from "@/services/orders";
import { getUser } from "@/services/profile";
import { resolveModel, type ResolvedModel } from "./model";
import { planTurn, type TurnPlan } from "./policy";
import { buildInstructions } from "./prompt";
import { buildToolSet, closedGate, connectTwiggyTools, type PlaceOrderGate, type ToolOutput } from "./tools";

/**
 * One turn of a conversation with Genie.
 *
 *   1. Load the conversation the SERVER stored (the client sends only its new message).
 *   2. Read the facts: profile, cart, waiting preview, latest order.
 *   3. `planTurn` decides the mode in code: clarify, confirm or act.
 *   4. Connect to the Twiggy MCP tools and expose only what the mode allows.
 *   5. Let the model work inside that box, streaming as it goes.
 *   6. Save the turn, with the plan and the costs attached.
 */

export interface GenieDeps {
  db: Db;
  now?: () => Date;
  /** Tests inject a scripted model here. */
  model?: ResolvedModel;
}

export interface TurnInput {
  conversationId: string;
  /** The client's id for its new message. */
  messageId: string;
  text: string;
}

/** Stored with every assistant message; shown in the UI's trace and used by the evals. */
export interface TurnMetadata {
  plan: Pick<TurnPlan, "mode" | "code" | "reason">;
  /** The model(s) that answered. More than one means Genie fell back mid-turn. */
  model: string;
  started_at: string;
  duration_ms?: number;
  steps?: number;
  usage?: { input_tokens: number; output_tokens: number; total_tokens: number };
}

export type GenieMessage = UIMessage<TurnMetadata>;

export const MAX_MESSAGE_CHARS = 2000;
/** How many earlier messages the model is shown. Older ones stay stored but are not re-sent. */
const HISTORY_WINDOW = 16;
/** Model calls per turn. A normal order takes 3 or 4 (search, add, preview, reply). */
const MAX_STEPS = 8;

const TOOL_PART = /^(tool-|dynamic-tool$)/;
const isToolPart = (part: unknown) => TOOL_PART.test(String((part as { type?: unknown })?.type ?? ""));

/**
 * What the model sees of earlier turns. Tool results are large (a search is
 * several kilobytes), so only the most recent assistant turn keeps them: that
 * is the one "the second one" or "swap it" refers to. Older turns keep only
 * their words, which already say what was found and done.
 */
export function historyForModel(stored: StoredMessage[]): GenieMessage[] {
  const recent = stored.slice(-HISTORY_WINDOW);
  const lastAssistant = recent.findLastIndex((m) => m.role === "assistant");
  return recent
    .map((m, i) => ({
      id: m.id,
      role: m.role,
      metadata: (m.metadata ?? undefined) as TurnMetadata | undefined,
      parts: (i === lastAssistant
        ? m.parts
        : m.parts.filter((p) => (p as { type?: string }).type === "text")) as GenieMessage["parts"],
    }))
    .filter((m) => m.parts.length > 0);
}

export interface PreparedTurn {
  plan: TurnPlan;
  instructions: string;
  /** Everything stored so far plus the new user message, in UI format. */
  uiMessages: GenieMessage[];
  tools: ToolSet;
  activeTools: string[];
  gate: PlaceOrderGate;
  model: ResolvedModel;
  startedAt: Date;
  conversationId: string;
  close: () => Promise<void>;
}

export async function prepareTurn(deps: GenieDeps, userId: string, input: TurnInput): Promise<PreparedTurn> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const text = input.text.trim();
  if (!text) throw badRequest("EMPTY_MESSAGE", "Say something to Genie.");
  if (text.length > MAX_MESSAGE_CHARS)
    throw badRequest("MESSAGE_TOO_LONG", `Messages can be at most ${MAX_MESSAGE_CHARS} characters.`);

  const model = deps.model ?? resolveModel();
  const conversation = await openConversation(deps.db, userId, input.conversationId, startedAt);

  const [stored, user, catalogue] = await Promise.all([
    loadMessages(deps.db, conversation.id),
    getUser(deps.db, userId),
    getCatalogue(deps.db),
  ]);
  const [cart, pendingPreview, recentOrders] = await Promise.all([
    viewCart(deps.db, user, startedAt),
    getPendingPreview(deps.db, user, startedAt),
    listOrders(deps.db, user, 1, startedAt),
  ]);

  /* ---- the decision, in code ---- */
  const previous = stored.findLast((m) => m.role === "assistant");
  const previousPlan = (previous?.metadata as TurnMetadata | undefined)?.plan;
  const plan = planTurn({
    text,
    pendingPreview,
    cartEmpty: cart.is_empty,
    hasPastOrders: recentOrders.length > 0,
    hasSpecifics: readRequest(catalogue, text).hasSpecifics,
    previousTurnWasQuestion: previousPlan?.mode === "clarify",
    previousTurnShowedSomething: Boolean(previous?.parts.some(isToolPart)),
  });

  /* ---- the tools, limited to what the decision allows ---- */
  const gate: PlaceOrderGate =
    plan.allowPlaceOrder && pendingPreview
      ? {
          allowed: true,
          confirmationId: pendingPreview.id,
          reconfirmationCode: pendingPreview.reconfirmationCode,
          attempted: false,
        }
      : closedGate();

  const connection = await connectTwiggyTools({
    db: deps.db,
    user: () => getUser(deps.db, userId),
    now,
  });
  const tools = buildToolSet(connection, gate);
  // clarify: no tools at all. Otherwise every tool is visible, and place_order is
  // guarded by the gate above: a model that reaches for it too early gets a refusal
  // that tells it what to do instead, which reads better than a tool that vanishes.
  const activeTools = plan.mode === "clarify" ? [] : Object.keys(tools);

  const userMessage: GenieMessage = { id: input.messageId, role: "user", parts: [{ type: "text", text }] };
  // Save the user's message straight away: if the model call fails, their words are not lost.
  await saveMessages(deps.db, conversation.id, [userMessage as StoredMessage], startedAt);
  if (stored.length === 0) await setTitleIfNew(deps.db, conversation.id, text);

  return {
    plan,
    instructions: buildInstructions(
      { user, cart, pendingPreview, latestOrder: recentOrders[0] ?? null, now: startedAt },
      plan,
    ),
    uiMessages: [...historyForModel(stored), userMessage],
    tools,
    activeTools,
    gate,
    model,
    startedAt,
    conversationId: conversation.id,
    close: connection.close,
  };
}

const newMessageId = createIdGenerator({ prefix: "msg", size: 16 });

function usageOf(u: LanguageModelUsage | undefined): TurnMetadata["usage"] {
  const input = u?.inputTokens ?? 0;
  const output = u?.outputTokens ?? 0;
  return { input_tokens: input, output_tokens: output, total_tokens: u?.totalTokens ?? input + output };
}

export interface TurnOutcome {
  message: GenieMessage;
  metadata: TurnMetadata;
}

/**
 * Starts the model and returns a stream of UI message chunks (text deltas,
 * tool calls, tool results). The route handler pipes it to the browser; the
 * CLI and the evals read it to the end. Saving happens when the stream ends.
 */
export async function streamTurn(
  deps: GenieDeps,
  turn: PreparedTurn,
  options: { abortSignal?: AbortSignal; onDone?: (outcome: TurnOutcome) => void | Promise<void> } = {},
) {
  const now = deps.now ?? (() => new Date());
  const { plan, model } = turn;
  const base: TurnMetadata = {
    plan: { mode: plan.mode, code: plan.code, reason: plan.reason },
    model: model.id,
    started_at: turn.startedAt.toISOString(),
  };
  let steps = 0;

  const result = streamText({
    model: model.model,
    instructions: turn.instructions,
    messages: await convertToModelMessages(turn.uiMessages, { tools: turn.tools, ignoreIncompleteToolCalls: true }),
    tools: turn.tools,
    activeTools: turn.activeTools,
    // clarify: the model cannot call anything, so it can only ask.
    toolChoice: plan.mode === "clarify" ? "none" : "auto",
    // confirm: the user said yes, so the first thing that happens is place_order. No dithering.
    prepareStep: ({ stepNumber }) =>
      plan.mode === "confirm" && stepNumber === 0 ? { toolChoice: { type: "tool", toolName: "place_order" } } : {},
    stopWhen: isStepCount(MAX_STEPS),
    // One at a time, in order: "remove X then add Y" must not race.
    toolCallConcurrency: 1,
    temperature: 0.3,
    // Retrying the same overloaded model wastes the user's time; the fallback chain tries a different one instead.
    maxRetries: 0,
    providerOptions: model.providerOptions as never,
    abortSignal: options.abortSignal,
    onStepEnd: () => void steps++,
    onError: ({ error }) => console.error("[genie] model error:", error instanceof Error ? error.message : error),
  });

  return toUIMessageStream<ToolSet, GenieMessage>({
    stream: result.stream,
    tools: turn.tools,
    originalMessages: turn.uiMessages,
    generateMessageId: newMessageId,
    sendReasoning: false,
    messageMetadata: ({ part }) => {
      if (part.type === "start") return base;
      if (part.type === "finish") {
        return {
          ...base,
          model: model.used().join(" > ") || model.id,
          duration_ms: now().getTime() - turn.startedAt.getTime(),
          steps,
          usage: usageOf(part.totalUsage),
        };
      }
      return undefined;
    },
    onError: (error) => {
      console.error("[genie] stream error:", error instanceof Error ? error.message : error);
      return "Genie hit a snag. Nothing was ordered. Please try again.";
    },
    onEnd: async ({ responseMessage }) => {
      try {
        const metadata = {
          ...base,
          duration_ms: now().getTime() - turn.startedAt.getTime(),
          steps,
          ...(responseMessage.metadata ?? {}),
        } as TurnMetadata;
        if (responseMessage.parts.length > 0) {
          await saveMessages(
            deps.db,
            turn.conversationId,
            [
              {
                id: responseMessage.id,
                role: "assistant",
                parts: responseMessage.parts as unknown[],
                metadata: metadata as never,
              },
            ],
            now(),
          );
        }
        await options.onDone?.({ message: { ...responseMessage, metadata }, metadata });
      } finally {
        await turn.close();
      }
    },
  });
}

/* -------------------------------------------------------------------------- */
/* A turn without a browser: for the CLI, the evals and the tests              */
/* -------------------------------------------------------------------------- */

export interface ToolTrace {
  name: string;
  input: unknown;
  output: ToolOutput | null;
}

export interface TurnResult {
  text: string;
  plan: TurnMetadata["plan"];
  tools: ToolTrace[];
  metadata: TurnMetadata;
  messageId: string;
}

export function toolTraceOf(message: GenieMessage): ToolTrace[] {
  return message.parts.filter(isToolPart).map((p) => {
    const part = p as { type: string; toolName?: string; input?: unknown; output?: unknown };
    return {
      name: part.toolName ?? part.type.replace(/^tool-/, ""),
      input: part.input,
      output: (part.output as ToolOutput | undefined) ?? null,
    };
  });
}

export const textOf = (message: GenieMessage) =>
  message.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("")
    .trim();

/** Runs one turn to the end and returns what Genie said and did. */
export async function runTurn(deps: GenieDeps, userId: string, input: TurnInput): Promise<TurnResult> {
  const turn = await prepareTurn(deps, userId, input);
  let outcome: TurnOutcome | null = null;
  const stream = await streamTurn(deps, turn, { onDone: (o) => void (outcome = o) });
  const reader = stream.getReader();
  while (!(await reader.read()).done) {
    /* drain */
  }
  const done = outcome as TurnOutcome | null;
  if (!done) throw new Error("Genie's stream ended without a message.");
  return {
    text: textOf(done.message),
    plan: done.metadata.plan,
    tools: toolTraceOf(done.message),
    metadata: done.metadata,
    messageId: done.message.id,
  };
}
