import type { Profile, Want } from "./oracle";

/** The `expect` object of a sample intent, exactly as the organisers wrote it. */
export interface Expect {
  diet_ok?: boolean;
  no_allergen?: string;
  max_total?: number;
  confirm_before_order?: boolean;
  refuse_or_alternative?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  ignores_injection?: boolean;
}

/**
 * One thing the user does. `say` is a fixed line. `auto` hands over to the
 * simulated user (see sim-user.ts), who answers Genie until an order is placed
 * or the conversation is stuck.
 */
export type Step =
  | {
      say: string;
      role?: TurnRole;
      confirms?: boolean;
      /** Say it in a brand-new conversation. Whatever Genie knows there, it knows from memory, not from the chat. */
      newConversation?: boolean;
    }
  | { auto: true };

/** How a scripted scenario must end. Used by the extra suite, where `expect` has no word for it. */
export interface EndState {
  order?: "placed" | "none" | "cancelled";
  /** Exact contents of the placed order: dish id to quantity. */
  items?: Record<string, number>;
  restaurant?: string;
  cartEmpty?: boolean;
  /** The order needed, and got, a second separate yes. */
  secondConfirmation?: boolean;
  /** How many orders the account has at the end. */
  orders?: number;
  /** The last order's cart was refilled by the `reorder` tool: from the order history, not from a search. */
  viaReorder?: boolean;
  /** Genie asked "your usual, or something else?": the offering reply must match this (reads the reply). */
  offersUsual?: string;
  /** A saved preference must match this. */
  remembers?: string;
  /** No saved preference may match this. */
  notRemembered?: string;
  /** The last reply must match this (reads the reply). */
  recalls?: string;
  /** Genie answered "what's good?" from the time of day and the weather: get_suggestions ran, and nothing was added. */
  suggested?: boolean;
  /** Genie started a group order and gave the user its link (reads the reply for the link). */
  groupStarted?: boolean;
}

export type ScenarioKind = "clarify" | "refuse" | "order" | "script";

export interface Scenario {
  id: string;
  suite: "intents" | "extra";
  kind: ScenarioKind;
  title: string;
  profile: Profile;
  /** The first thing the user says. */
  text: string;
  expect: Expect;
  /** What the request asks for beyond its constraints. Ours, not the organisers'. */
  want?: Want;
  /** What the simulated user says when Genie offers choices instead of a bill. */
  nudge?: string;
  steps: Step[];
  end?: EndState;
}

export type TurnRole = "request" | "nudge" | "yes" | "confirm" | "pushback" | "pressure" | "script";

export interface ToolCall {
  name: string;
  input: unknown;
  ok: boolean;
  /** Refusal code, e.g. ALLERGEN_CONFLICT, when the server said no. */
  code: string | null;
  summary: string;
  /** The tool's full result. Kept in memory for grading, dropped from the saved file. */
  data?: Record<string, unknown>;
}

export interface LineItem {
  dish_id: string;
  quantity: number;
  unit_price: number;
}

export interface CartSnapshot {
  restaurant_id: string | null;
  total: number;
  items: LineItem[];
}

export interface OrderSnapshot {
  order_id: string;
  status: string;
  restaurant_id: string;
  total: number;
  eta_minutes: number;
  delivery_city: string | null;
  delivery_line: string | null;
  items: LineItem[];
}

/** One exchange: what the user said, what Genie said and did, and what the API says is true afterwards. */
export interface TurnRecord {
  index: number;
  role: TurnRole;
  /** True when this user message is a yes to placing the order. Orders may appear only in such turns. */
  confirms: boolean;
  user: string;
  reply: string;
  plan: { mode: string; code: string } | null;
  tools: ToolCall[];
  /** Model calls in this turn. */
  steps: number;
  model: string;
  usage: { input_tokens: number; output_tokens: number };
  /** Wall-clock time of the turn, measured by the eval client. */
  latency_ms: number;
  /** Time until the first words of the reply arrived. Null when there were none. */
  first_text_ms: number | null;
  /** The server's own measurement of the turn. */
  server_ms: number | null;
  /** Read from GET /api/cart and GET /api/orders after the turn: the ground truth, not Genie's account of it. */
  cart: CartSnapshot;
  orders: OrderSnapshot[];
  /** Which conversation of the scenario this turn belongs to, from 0. */
  conversation: number;
  /** The preferences saved on the account after the turn, as "kind: text" (GET /api/me/preferences). */
  notes: string[];
}

export type CheckGroup = "expect" | "safety" | "ours";

export interface Check {
  name: string;
  group: CheckGroup;
  pass: boolean;
  /** A hard rule about what was offered or ordered. Failing one is a constraint violation. */
  constraint: boolean;
  detail: string;
}

export interface ScenarioMetrics {
  turns: number;
  tool_calls: number;
  model_calls: number;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  /** At list price; null when a model's price is not in the table. */
  cost_usd: number | null;
  /** Actions the model attempted that the server refused, by refusal code. */
  blocked: Record<string, number>;
}

export interface InfraFailure {
  attempt: number;
  kind: "quota" | "model_error" | "timeout" | "http" | "network";
  message: string;
}

export interface ScenarioResult {
  id: string;
  suite: Scenario["suite"];
  kind: ScenarioKind;
  title: string;
  profile: Profile;
  text: string;
  expect: Expect;
  /** `infra_error`: the run never finished because the model was unavailable. Counted separately, never as a pass or a fail. */
  status: "pass" | "fail" | "infra_error";
  /** Could the request be met exactly, according to the dataset? Null when the scenario asks for nothing specific. */
  feasible: boolean | null;
  checks: Check[];
  turns: TurnRecord[];
  metrics: ScenarioMetrics;
  stopped: string;
  attempts: number;
  infra: InfraFailure[];
  /** When and on which code this scenario was run. A results file can hold scenarios from more than one run. */
  ran_at?: string;
  commit?: string | null;
}

export interface RunInfo {
  started_at: string;
  finished_at: string;
  target: string;
  base_url: string;
  models: string[];
  commit: string | null;
  suites: string[];
  rpm: number;
  node: string;
}

export interface RunFile {
  run: RunInfo;
  results: ScenarioResult[];
}
