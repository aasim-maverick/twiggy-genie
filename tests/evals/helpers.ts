import type { CartSnapshot, OrderSnapshot, Scenario, ToolCall, TurnRecord } from "../../evals/types";

/** Builders for hand-written transcripts, so each test states only what matters to it. */

export const emptyCart: CartSnapshot = { restaurant_id: null, total: 0, items: [] };

export const cartOf = (restaurant_id: string, items: Array<[string, number, number]>): CartSnapshot => ({
  restaurant_id,
  items: items.map(([dish_id, quantity, unit_price]) => ({ dish_id, quantity, unit_price })),
  total: items.reduce((n, [, q, p]) => n + q * p, 0),
});

export const orderOf = (cart: CartSnapshot, over: Partial<OrderSnapshot> = {}): OrderSnapshot => ({
  order_id: "ord_test",
  status: "PLACED",
  restaurant_id: cart.restaurant_id ?? "R001",
  total: cart.total,
  eta_minutes: 25,
  delivery_city: "Bengaluru",
  delivery_line: null,
  items: cart.items,
  ...over,
});

export const tool = (name: string, over: Partial<ToolCall> = {}): ToolCall => ({
  name,
  input: {},
  ok: true,
  code: null,
  summary: "",
  ...over,
});

export const refused = (name: string, code: string): ToolCall =>
  tool(name, { ok: false, code, summary: `REFUSED (${code})` });

export const preview = (total: number, reasons: string[] = []): ToolCall =>
  tool("preview_order", {
    data: { confirmation_id: "cnf_test", order: { total }, second_confirmation_reasons: reasons },
  });

export function turn(index: number, over: Partial<TurnRecord> = {}): TurnRecord {
  return {
    index,
    role: "request",
    confirms: false,
    user: "hello",
    reply: "Here you go.",
    plan: { mode: "act", code: "ACTIONABLE" },
    tools: [],
    steps: 2,
    model: "gemini-3.5-flash-lite",
    usage: { input_tokens: 6000, output_tokens: 200 },
    latency_ms: 4000,
    first_text_ms: 3000,
    server_ms: 3900,
    cart: emptyCart,
    orders: [],
    conversation: 0,
    notes: [],
    ...over,
  };
}

export function scenario(over: Partial<Scenario> = {}): Scenario {
  return {
    id: "t1",
    suite: "intents",
    kind: "order",
    title: "test",
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    text: "order something",
    expect: {},
    steps: [{ say: "order something", role: "request" }, { auto: true }],
    ...over,
  };
}
