import type {
  DishView,
  GenieMessage,
  GroupView,
  MenuView,
  NoteView,
  OrderView,
  ReorderView,
  PlanCode,
  PreviewView,
  SearchView,
  ToolOutput,
  TurnMetadata,
  TurnMode,
} from "./types";

/**
 * From a streamed Genie message to what the screen shows.
 *
 * A message is a list of parts: words, and tool calls with their inputs and
 * results. This file turns that list into two things:
 *
 *   steps  one line per tool call, for the trace ("Searched restaurants,
 *          under ₹300, spice 3+ ... 6 restaurants"). Every call is shown,
 *          including the ones the server refused.
 *   cards  the few results worth showing in full: the options found, a dish
 *          the guardrails blocked, the bill awaiting a yes, the placed order.
 *
 * Pure functions with no React in them, so the rules ("show the options only
 * if Genie did not go on to build a cart") are unit-tested.
 */

export type StepState = "running" | "ok" | "refused" | "failed";

export interface TraceStep {
  id: string;
  tool: string;
  title: string;
  state: StepState;
  /** The call's arguments, as short readable chips. */
  chips: string[];
  /** One line about the outcome. Empty while running. */
  summary: string;
  /** The refusal code, when the server said no. */
  code?: string;
  input: unknown;
  output: ToolOutput | null;
}

export type Card =
  | { kind: "search"; id: string; data: SearchView }
  | { kind: "menu"; id: string; data: MenuView }
  | {
      kind: "blocked";
      id: string;
      code: string;
      message: string;
      reasons: string[];
      alternatives: DishView[];
    }
  | { kind: "bill"; id: string; data: PreviewView }
  | { kind: "reconfirm"; id: string; total: number; reasons: string[]; limit: number | null }
  | { kind: "order"; id: string; event: "placed" | "status" | "cancelled"; data: OrderView }
  /** The cart was refilled from memory. Says which past order it was, and what had to be left out. */
  | { kind: "reorder"; id: string; data: ReorderView }
  /** Genie saved or dropped something the user said about their taste. */
  | { kind: "memory"; id: string; event: "saved" | "forgotten"; note: NoteView }
  /** A group order was started or looked at: the link to share and who is in it. */
  | { kind: "group"; id: string; event: "started" | "viewed"; share_url: string; group: GroupView };

export interface TurnView {
  text: string;
  steps: TraceStep[];
  cards: Card[];
  plan: TurnMetadata["plan"] | null;
  meta: TurnMetadata | null;
  /** A tool call has started and not finished. */
  working: boolean;
}

/* -------------------------------------------------------------------------- */
/* Reading parts                                                               */
/* -------------------------------------------------------------------------- */

interface ToolPartLike {
  type: string;
  toolName?: string;
  toolCallId?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

const isToolPart = (part: { type: string }): boolean => part.type === "dynamic-tool" || part.type.startsWith("tool-");

const toolNameOf = (part: ToolPartLike) => part.toolName ?? part.type.replace(/^tool-/, "");

const asOutput = (value: unknown): ToolOutput | null =>
  value && typeof value === "object" && typeof (value as ToolOutput).ok === "boolean" ? (value as ToolOutput) : null;

export const textOfMessage = (message: Pick<GenieMessage, "parts">): string =>
  message.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("")
    .trim();

/* -------------------------------------------------------------------------- */
/* Naming things for people                                                    */
/* -------------------------------------------------------------------------- */

const TITLES: Record<string, { doing: string; done: string; refused: string }> = {
  search_restaurants: {
    doing: "Searching restaurants",
    done: "Searched restaurants",
    refused: "Search was refused",
  },
  get_menu: { doing: "Reading the menu", done: "Read the menu", refused: "Could not read the menu" },
  add_to_cart: { doing: "Adding to the cart", done: "Added to the cart", refused: "Did not add" },
  view_cart: { doing: "Checking the cart", done: "Checked the cart", refused: "Could not read the cart" },
  update_cart_item: { doing: "Changing the quantity", done: "Changed the quantity", refused: "Did not change" },
  remove_from_cart: { doing: "Removing from the cart", done: "Removed from the cart", refused: "Did not remove" },
  clear_cart: { doing: "Emptying the cart", done: "Emptied the cart", refused: "Did not empty the cart" },
  preview_order: { doing: "Writing up the bill", done: "Wrote up the bill", refused: "Could not preview" },
  place_order: { doing: "Placing the order", done: "Placed the order", refused: "Did not place the order" },
  track_order: { doing: "Checking on the order", done: "Checked on the order", refused: "Could not track" },
  cancel_order: { doing: "Cancelling the order", done: "Cancelled the order", refused: "Did not cancel" },
  get_profile: { doing: "Reading your profile", done: "Read your profile", refused: "Could not read the profile" },
  list_orders: { doing: "Looking up past orders", done: "Looked up past orders", refused: "Could not list orders" },
  get_preferences: {
    doing: "Recalling what you like",
    done: "Recalled what you like",
    refused: "Could not recall preferences",
  },
  reorder: {
    doing: "Refilling from your past order",
    done: "Refilled from your past order",
    refused: "Did not refill the cart",
  },
  remember_preference: { doing: "Making a note", done: "Made a note", refused: "Did not save that" },
  forget_preference: { doing: "Forgetting a note", done: "Forgot a note", refused: "Did not forget" },
  start_group_order: {
    doing: "Starting a group order",
    done: "Started a group order",
    refused: "Could not start a group order",
  },
  view_group_order: {
    doing: "Looking at the group order",
    done: "Looked at the group order",
    refused: "No group order to show",
  },
  get_suggestions: {
    doing: "Checking the clock and the weather",
    done: "Checked the clock and the weather",
    refused: "Could not get suggestions",
  },
};

const titleFor = (tool: string, state: StepState): string => {
  const t = TITLES[tool];
  if (!t) return tool.replace(/_/g, " ");
  return state === "running" ? t.doing : state === "ok" ? t.done : t.refused;
};

const inr = (n: unknown) => `₹${Number(n).toLocaleString("en-IN")}`;
const short = (s: unknown, keep = 4) => {
  const text = String(s);
  return text.length > keep + 6 ? `${text.slice(0, 4)}…${text.slice(-keep)}` : text;
};

/** One chip per argument, phrased the way a person would say it. */
const CHIP: Record<string, (v: unknown) => string | null> = {
  query: (v) => `“${String(v)}”`,
  cuisine: (v) => String(v),
  city: (v) => `in ${String(v)}`,
  veg_only: (v) => (v ? "veg only" : null),
  diet: (v) => `diet: ${String(v)}`,
  exclude_allergens: (v) =>
    Array.isArray(v) && v.length ? `no ${v.map((a) => String(a).replace(/_/g, " ")).join(", ")}` : null,
  max_price: (v) => `under ${inr(v)}`,
  min_rating: (v) => `rated ${String(v)}+`,
  max_eta_minutes: (v) => `within ${String(v)} min`,
  min_spice: (v) => `spice ${String(v)}+`,
  max_spice: (v) => `spice up to ${String(v)}`,
  sort: (v) => `sorted by ${String(v).replace(/_/g, " ")}`,
  limit: () => null,
  dishes_per_restaurant: () => null,
  ignore_budget: (v) => (v ? "ignoring budget" : null),
  include_unsafe: (v) => (v ? "including blocked dishes" : null),
  restaurant_id: (v) => String(v),
  dish_id: (v) => String(v),
  quantity: (v) => `× ${String(v)}`,
  replace_cart: (v) => (v ? "replacing the cart" : null),
  max_total: (v) => `total up to ${inr(v)}`,
  confirmation_id: (v) => `confirmation ${short(v)}`,
  reconfirmation_code: (v) => (v ? "second confirmation" : null),
  order_id: (v) => short(v, 6),
  reason: (v) => `“${String(v)}”`,
  restaurant: (v) => `from ${String(v)}`,
  text: (v) => `“${String(v)}”`,
  kind: (v) => String(v),
  id: (v) => short(v, 6),
};

export function chipsOf(input: unknown): string[] {
  if (!input || typeof input !== "object") return [];
  const chips: string[] = [];
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (value === null || value === undefined || value === "") continue;
    const render = CHIP[key];
    const chip = render
      ? render(value)
      : `${key.replace(/_/g, " ")}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`;
    if (chip) chips.push(chip);
  }
  return chips;
}

/** "REFUSED (ALLERGEN_CONFLICT): Prawn Curry contains shellfish..." becomes the sentence alone, kept short. */
export function tidySummary(summary: string, max = 180): string {
  const text = summary.replace(/^REFUSED \([A-Z_]+\):\s*/, "").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const stop = cut.lastIndexOf(". ");
  return stop > 60 ? cut.slice(0, stop + 1) : `${cut.trimEnd()}…`;
}

export function stepsOf(message: Pick<GenieMessage, "parts">): TraceStep[] {
  return (message.parts as ToolPartLike[]).filter(isToolPart).map((part, i) => {
    const tool = toolNameOf(part);
    const output = part.state === "output-available" ? asOutput(part.output) : null;
    const state: StepState =
      part.state === "output-error"
        ? "failed"
        : part.state === "output-available"
          ? output?.ok === false
            ? "refused"
            : "ok"
          : "running";
    return {
      id: part.toolCallId ?? `${tool}-${i}`,
      tool,
      title: titleFor(tool, state),
      state,
      chips: chipsOf(part.input),
      summary:
        state === "failed"
          ? "This step failed before it could finish. Nothing was changed."
          : output
            ? tidySummary(output.summary)
            : "",
      code: output?.error?.code,
      input: part.input,
      output,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Choosing cards                                                              */
/* -------------------------------------------------------------------------- */

/** Refusals that are the guardrails doing their job. They get a card of their own. */
const GUARDRAIL_CODES = new Set([
  "ALLERGEN_CONFLICT",
  "DIET_VIOLATION",
  "RESTAURANT_CLOSED",
  "OUTSIDE_DELIVERY_AREA",
  "CANNOT_REORDER",
]);
const CART_TOOLS = new Set(["add_to_cart", "update_cart_item", "remove_from_cart", "clear_cart", "reorder"]);
const BROWSE_TOOLS = new Set(["search_restaurants", "get_menu"]);

export function cardsOf(steps: TraceStep[]): Card[] {
  const cards: Card[] = [];
  const okIndex = (tool: string) => steps.findLastIndex((s) => s.tool === tool && s.state === "ok");

  const lastPlaced = okIndex("place_order");
  const lastPreview = okIndex("preview_order");
  const lastBrowse = steps.findLastIndex((s) => BROWSE_TOOLS.has(s.tool) && s.state === "ok");
  const lastCartChange = steps.findLastIndex((s) => CART_TOOLS.has(s.tool) && s.state === "ok");
  const lastOrderEvent = steps.findLastIndex(
    (s) => s.state === "ok" && (s.tool === "place_order" || s.tool === "track_order" || s.tool === "cancel_order"),
  );
  const lastReconfirm = steps.findLastIndex((s) => s.tool === "place_order" && s.code === "RECONFIRMATION_REQUIRED");
  const lastReorder = okIndex("reorder");
  const seenBlocked = new Set<string>();

  steps.forEach((step, i) => {
    const data = step.output?.data;

    // What Genie found: shown only when the turn ended at looking. Once Genie went on to
    // build a cart or a bill, that is the result, and the options stay available in the trace.
    if (i === lastBrowse && data && lastCartChange < i && lastPreview < i && lastPlaced < i) {
      if (step.tool === "search_restaurants")
        cards.push({ kind: "search", id: step.id, data: data as unknown as SearchView });
      else cards.push({ kind: "menu", id: step.id, data: data as unknown as MenuView });
    }

    if (step.state === "refused" && step.code && GUARDRAIL_CODES.has(step.code)) {
      const details = step.output?.error?.details ?? {};
      const key = `${step.code}:${String(details.dish_id ?? step.summary)}`;
      if (!seenBlocked.has(key)) {
        seenBlocked.add(key);
        // A refused add lists violations; a refused reorder lists every dish it had to leave out.
        const violations = Array.isArray(details.violations)
          ? (details.violations as Array<{ message?: string }>)
          : Array.isArray(details.skipped)
            ? (details.skipped as Array<{ name?: string; message?: string }>).map((s) => ({
                message: `${s.name}: ${s.message}`,
              }))
            : [];
        cards.push({
          kind: "blocked",
          id: step.id,
          code: step.code,
          message: step.summary,
          reasons: violations.map((v) => v.message ?? "").filter(Boolean),
          alternatives: Array.isArray(details.safe_alternatives) ? (details.safe_alternatives as DishView[]) : [],
        });
      }
    }

    // Memory at work: which past order the cart was refilled from. Shown even when a bill follows,
    // because "this is your usual" and "this dish was left out" are things the bill does not say.
    if (i === lastReorder && data && lastPlaced < i) {
      cards.push({ kind: "reorder", id: step.id, data: data as unknown as ReorderView });
    }

    if (
      (step.tool === "remember_preference" || step.tool === "forget_preference") &&
      step.state === "ok" &&
      data?.note
    ) {
      cards.push({
        kind: "memory",
        id: step.id,
        event: step.tool === "remember_preference" ? "saved" : "forgotten",
        note: data.note as NoteView,
      });
    }

    if ((step.tool === "start_group_order" || step.tool === "view_group_order") && step.state === "ok" && data?.group) {
      // One card per group: the newest look at it replaces the earlier ones.
      const group = data.group as GroupView;
      const earlier = cards.findIndex((c) => c.kind === "group" && c.group.code === group.code);
      if (earlier >= 0) cards.splice(earlier, 1);
      cards.push({
        kind: "group",
        id: step.id,
        event: step.tool === "start_group_order" ? "started" : "viewed",
        share_url: String(data.share_url ?? group.share_path),
        group,
      });
    }

    // The bill that is waiting for a yes: the newest preview, unless it was already placed.
    if (i === lastPreview && data && lastPlaced < i && lastCartChange < i) {
      cards.push({ kind: "bill", id: step.id, data: data as unknown as PreviewView });
    }

    if (i === lastReconfirm && lastPlaced < i) {
      const details = step.output?.error?.details ?? {};
      const budget = details.budget as { limit?: number | null } | undefined;
      cards.push({
        kind: "reconfirm",
        id: step.id,
        total: Number(details.total ?? 0),
        reasons: Array.isArray(details.reasons) ? (details.reasons as string[]) : [],
        limit: budget?.limit ?? null,
      });
    }

    if (i === lastOrderEvent && data) {
      cards.push({
        kind: "order",
        id: step.id,
        event: step.tool === "place_order" ? "placed" : step.tool === "cancel_order" ? "cancelled" : "status",
        data: data as unknown as OrderView,
      });
    }
  });

  return cards;
}

export function viewOf(message: GenieMessage): TurnView {
  const steps = stepsOf(message);
  const meta = (message.metadata ?? null) as TurnMetadata | null;
  return {
    text: textOfMessage(message),
    steps,
    cards: cardsOf(steps),
    plan: meta?.plan ?? null,
    meta,
    working: steps.some((s) => s.state === "running"),
  };
}

/* -------------------------------------------------------------------------- */
/* The plan chip: why Genie asked, acted or confirmed                          */
/* -------------------------------------------------------------------------- */

const MODE_LABEL: Record<TurnMode, string> = { clarify: "Asked", act: "Acted", confirm: "Confirmed" };
const CODE_LABEL: Record<PlanCode, string> = {
  CONFIRMED: "you said yes to the bill",
  CONFIRMED_AGAIN: "you said yes a second time",
  DECLINED: "you said no",
  YES_TO_SOMETHING_ELSE: "that yes was not about the bill",
  NOTHING_TO_REFER_TO: "nothing for “it” to mean yet",
  NO_SPECIFICS: "nothing to search for yet",
  QUESTION_ALREADY_ASKED: "one question is the limit",
  FOLLOW_UP: "a reply to what Genie just showed",
  YOUR_CHOICE: "you left the choice to Genie",
  OFFER_USUAL: "nothing to search for, so Genie offered your usual",
  USUAL: "you asked for what you have ordered before",
  SUGGEST: "you asked what is good right now",
  ACTIONABLE: "the request was clear enough",
};

export function planLabel(plan: TurnMetadata["plan"]): { mode: string; because: string } {
  return { mode: MODE_LABEL[plan.mode] ?? plan.mode, because: CODE_LABEL[plan.code] ?? plan.code };
}

/* -------------------------------------------------------------------------- */
/* Keeping the cart panel live                                                 */
/* -------------------------------------------------------------------------- */

const TOUCHES_CART = new Set([...CART_TOOLS, "place_order", "start_group_order"]);
const TOUCHES_ORDER = new Set(["place_order", "cancel_order", "track_order"]);

/**
 * Two counters that go up whenever a tool call that changes the cart, or an
 * order, completes. The app watches them and refetches, so the cart panel
 * moves while Genie is still talking.
 */
export function activityOf(messages: Array<Pick<GenieMessage, "role" | "parts">>): { cart: number; order: number } {
  let cart = 0;
  let order = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const step of stepsOf(message)) {
      if (step.state === "running") continue;
      if (TOUCHES_CART.has(step.tool)) cart++;
      if (TOUCHES_ORDER.has(step.tool)) order++;
    }
  }
  return { cart, order };
}

/**
 * Search notes are written for whichever assistant is reading the result, and
 * some of them are advice about tool parameters ("Pass ignore_budget to...").
 * Those are dropped before notes are shown to a person.
 */
export const notesForPeople = (notes: string[]): string[] =>
  notes
    .map((note) => note.replace(/\s*Pass [a-z_]+[^.]*\./g, "").trim())
    .filter((note) => note !== "" && !/\b[a-z]+_[a-z_]+\b/.test(note));

/** The same cart, for telling whether a bill still describes what is in it. */
export const cartSignature = (items: Array<{ dish_id: string; quantity: number }>): string =>
  items
    .map((i) => `${i.dish_id}x${i.quantity}`)
    .sort()
    .join(",");

/* -------------------------------------------------------------------------- */
/* Errors from the stream                                                      */
/* -------------------------------------------------------------------------- */

export interface ChatFailure {
  kind: "busy" | "limit" | "offline" | "signed_out" | "error";
  message: string;
}

/** Turns whatever the chat hook threw into something worth showing. */
export function describeChatError(error: Error | undefined): ChatFailure | null {
  if (!error) return null;
  const raw = error.message ?? "";

  // A JSON error body from the API (429, 401, 503, 400).
  try {
    const parsed = JSON.parse(raw) as { error?: { code?: string; message?: string } };
    if (parsed.error?.message) {
      const code = parsed.error.code ?? "";
      const kind =
        code === "RATE_LIMITED"
          ? "limit"
          : code === "UNAUTHENTICATED" || code === "UNAUTHORIZED"
            ? "signed_out"
            : "error";
      return { kind, message: parsed.error.message };
    }
  } catch {
    /* not JSON: a stream error or a network failure */
  }

  const coded = /^(GENIE_[A-Z]+):\s*([\s\S]*)$/.exec(raw);
  if (coded) return { kind: coded[1] === "GENIE_BUSY" ? "busy" : "error", message: coded[2]! };
  if (/failed to fetch|networkerror|load failed/i.test(raw)) {
    return { kind: "offline", message: "Could not reach Genie. Check your connection and try again." };
  }
  return { kind: "error", message: raw || "Genie hit a snag. Nothing was ordered. Please try again." };
}
