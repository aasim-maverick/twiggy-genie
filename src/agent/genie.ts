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
import { getPreferences } from "@/services/memory";
import { getPendingPreview, listOrders } from "@/services/orders";
import { getUser } from "@/services/profile";
import { defaultWeather, getMoment, type WeatherProvider } from "@/services/suggestions";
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
  /** Tests inject the weather. Production asks Open-Meteo for the user's city centre. */
  weather?: WeatherProvider;
  /** The site's own address, so a group order's share link can be given in full. */
  origin?: string | null;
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

const toolNameOf = (part: unknown) => {
  const p = part as { type: string; toolName?: string };
  return p.toolName ?? p.type.replace(/^tool-/, "");
};
/** Results that carry the dish and restaurant ids later messages point at ("the second one"). */
const BROWSE_TOOLS = new Set(["search_restaurants", "get_menu"]);

/**
 * What the model sees of earlier turns. Tool results are large (a search is
 * several kilobytes), so most turns keep only their words, which already say
 * what was found and done. Two turns keep their tool results:
 *
 *   - the most recent turn that has any: what "it" and "that" refer to;
 *   - the most recent turn that searched or opened a menu: where the ids of
 *     "the second one" and "any of those" live.
 *
 * It used to be "the most recent assistant turn", full stop. The evals found
 * the hole: Genie lists three alternatives (ids in the search result), the next
 * turn is words only, and by the turn after that the ids were gone, so the
 * model made one up. A turn with nothing to keep must not be the reason the
 * last real results are dropped.
 */
export function historyForModel(stored: StoredMessage[]): GenieMessage[] {
  const recent = stored.slice(-HISTORY_WINDOW);
  const keep = new Set([
    recent.findLastIndex((m) => m.role === "assistant" && m.parts.some(isToolPart)),
    recent.findLastIndex(
      (m) => m.role === "assistant" && m.parts.some((p) => isToolPart(p) && BROWSE_TOOLS.has(toolNameOf(p))),
    ),
  ]);
  return recent
    .map((m, i) => ({
      id: m.id,
      role: m.role,
      metadata: (m.metadata ?? undefined) as TurnMetadata | undefined,
      parts: (keep.has(i)
        ? m.parts
        : m.parts.filter((p) => (p as { type?: string }).type === "text")) as GenieMessage["parts"],
    }))
    .filter((m) => m.parts.length > 0);
}

/**
 * The spending limit the user has stated for the order now being built, read
 * from their own messages by the search parser ("under 300", "250 ke andar").
 * The latest statement wins, so the user can change their mind; a placed order
 * ends it, so last week's "under 200" does not follow them around.
 *
 * Found by the evals: this number used to live only in the model's memory of
 * the conversation, and once, with nothing under the limit in the city, the
 * model showed a dearer order as if it fitted. Now code carries it into every
 * preview (see buildToolSet), so an over-budget bill is always flagged as one.
 */
export function statedOrderBudget(
  stored: StoredMessage[],
  text: string,
  read: (text: string) => number | null,
): number | null {
  let budget: number | null = null;
  for (const m of stored) {
    if (m.role === "user") {
      const said = read(
        m.parts
          .map((p) => (p as { type?: string; text?: string }).text ?? "")
          .join(" ")
          .trim(),
      );
      if (said !== null) budget = said;
    } else if (
      m.parts.some(
        (p) => isToolPart(p) && toolNameOf(p) === "place_order" && (p as { output?: ToolOutput }).output?.ok === true,
      )
    ) {
      budget = null;
    }
  }
  return read(text) ?? budget;
}

/**
 * Did this assistant message put the waiting preview in front of the user?
 * True when it previewed exactly that order, or when it tried to place it and
 * was told to ask the user a second time.
 */
export function presentedPreview(message: StoredMessage | undefined, previewId: string): boolean {
  if (!message) return false;
  return message.parts.filter(isToolPart).some((p) => {
    const part = p as { type: string; toolName?: string; output?: ToolOutput };
    const name = part.toolName ?? part.type.replace(/^tool-/, "");
    if (name === "preview_order") return part.output?.ok === true && part.output.data?.confirmation_id === previewId;
    if (name === "place_order") return part.output?.error?.code === "RECONFIRMATION_REQUIRED";
    return false;
  });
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
  const [cart, pendingPreview, recentOrders, memory] = await Promise.all([
    viewCart(deps.db, user, startedAt),
    getPendingPreview(deps.db, user, startedAt),
    listOrders(deps.db, user, 1, startedAt),
    getPreferences(deps.db, user, startedAt),
  ]);
  const weather = deps.weather ?? defaultWeather();
  // The time of day and the weather, so Genie can say "it is raining" without a tool call. Cached per city.
  const moment = await getMoment(user, startedAt, weather);
  // What "the usual" would be today: a repeated order if there is one, else the last order, and only if it can be ordered.
  const repeatBasket = memory.usual?.can_reorder
    ? memory.usual
    : memory.last_order?.can_reorder
      ? memory.last_order
      : null;
  const repeatable = repeatBasket
    ? {
        label: `${repeatBasket.items.map((i) => `${i.quantity} x ${i.name}`).join(", ")} from ${repeatBasket.restaurant.name}`,
        kind: repeatBasket === memory.usual ? ("usual" as const) : ("last_order" as const),
      }
    : null;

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
    previewJustPresented: pendingPreview !== null && presentedPreview(previous, pendingPreview.id),
    repeatable,
    previousTurnOfferedUsual: previousPlan?.code === "OFFER_USUAL",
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
    weather,
    origin: deps.origin,
  });
  const orderBudget = statedOrderBudget(
    stored.filter((m) => m.id !== input.messageId),
    text,
    (t) => readRequest(catalogue, t).statedMaxPrice,
  );
  const tools = buildToolSet(connection, gate, { orderBudget });
  // clarify: no tools at all. Otherwise every tool is visible, and place_order is
  // guarded by the gate above: a model that reaches for it too early gets a refusal
  // that tells it what to do instead, which reads better than a tool that vanishes.
  // get_preferences is for outside assistants: Genie is handed the same facts in <state> on every turn.
  const activeTools = plan.mode === "clarify" ? [] : Object.keys(tools).filter((name) => name !== "get_preferences");

  const userMessage: GenieMessage = { id: input.messageId, role: "user", parts: [{ type: "text", text }] };
  // Save the user's message straight away: if the model call fails, their words are not lost.
  await saveMessages(deps.db, conversation.id, [userMessage as StoredMessage], startedAt);
  if (stored.length === 0) await setTitleIfNew(deps.db, conversation.id, text);

  const cuisines = [
    ...new Set(
      catalogue.restaurants.filter((r) => r.isOpen && (!user.city || r.city === user.city)).map((r) => r.cuisine),
    ),
  ].sort();

  return {
    plan,
    instructions: buildInstructions(
      {
        user,
        cart,
        pendingPreview,
        latestOrder: recentOrders[0] ?? null,
        now: startedAt,
        cuisines,
        orderBudget,
        memory,
        moment,
      },
      plan,
    ),
    // A retried message (same id) is already in the stored history; it must not be shown to the model twice.
    uiMessages: [...historyForModel(stored.filter((m) => m.id !== input.messageId)), userMessage],
    tools,
    activeTools,
    gate,
    model,
    startedAt,
    conversationId: conversation.id,
    close: connection.close,
  };
}

/**
 * What the user is told when the model could not answer. The common cause on a
 * free model key is the per-minute quota, so that case is named plainly: it is
 * not the user's fault and it passes within a minute.
 */
export function describeFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const status = (error as { statusCode?: number })?.statusCode;
  if (status === 429 || /quota|rate.?limit|resource.?exhausted/i.test(message)) {
    return "GENIE_BUSY: Genie's AI model has used up its free quota for now. Nothing was ordered and your cart is safe. Please try again in a minute.";
  }
  if ((status && status >= 500) || /overloaded|high demand|unavailable|timed out|timeout/i.test(message)) {
    return "GENIE_BUSY: Genie's AI model is overloaded right now. Nothing was ordered and your cart is safe. Please try again in a moment.";
  }
  return "GENIE_ERROR: Genie hit a snag. Nothing was ordered. Please try again.";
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
      return describeFailure(error);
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
