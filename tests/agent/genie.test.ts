import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { historyForModel, runTurn } from "@/agent/genie";
import { buildToolSet, closedGate, compactForModel, connectTwiggyTools, type ToolOutput } from "@/agent/tools";
import { getUser } from "@/services/profile";
import { loadMessages } from "@/services/chat";
import { createTestApi, evalSession, type Session, type TestApi } from "../helpers/api";
import { offered, scriptedModel, type Script } from "../helpers/model";

/**
 * Genie's harness, tested with a model that follows a script. The point is not
 * what a good model does; it is what the harness allows when the model does
 * something it should not.
 */

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(async () => {
  await api.close();
});

let chatCounter = 0;
async function newUser(profile: Parameters<typeof evalSession>[1] = { city: "Bengaluru" }) {
  const session = await evalSession(api, profile);
  const id = (await (await session.get("/api/me")).json()).user.id as string;
  return { session, id, chat: `chat_test_${++chatCounter}` };
}

let messageCounter = 0;
const say = (userId: string, chat: string, text: string, script: Script) => {
  const { resolved, mock, remaining } = scriptedModel(script);
  return runTurn({ db: api.t.db, now: () => api.clock.now, model: resolved }, userId, {
    conversationId: chat,
    messageId: `m_${++messageCounter}`,
    text,
  }).then((result) => ({ result, mock, remaining }));
};

const ordersOf = async (s: Session) =>
  ((await (await s.get("/api/orders")).json()) as { orders: Array<{ total: number }> }).orders;
const cartOf = async (s: Session) =>
  (await (await s.get("/api/cart")).json()) as {
    is_empty: boolean;
    total: number;
    items: Array<{ dish_id: string; quantity: number }>;
  };

const orderDosa: Script = [
  { calls: [{ name: "search_restaurants", input: { query: "masala dosa" } }] },
  { calls: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] },
  { calls: [{ name: "preview_order" }] },
  { text: "1 x Mysore Masala Dosa from Chaat Hub 1, ₹343, about 37 min. Shall I place it?" },
];

describe("a normal order", () => {
  it("searches, adds, previews, then waits; places only after yes", async () => {
    const u = await newUser();

    const first = await say(u.id, u.chat, "order a masala dosa", orderDosa);
    expect(first.result.plan).toMatchObject({ mode: "act", code: "ACTIONABLE" });
    expect(first.result.tools.map((t) => t.name)).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(first.result.tools.every((t) => t.output?.ok)).toBe(true);
    expect(first.result.text).toMatch(/Shall I place it/);
    expect(await ordersOf(u.session)).toHaveLength(0);

    const second = await say(u.id, u.chat, "yes", [
      { calls: [{ name: "place_order", input: { confirmation_id: "whatever-the-model-says" } }] },
      { text: "Placed!" },
    ]);
    expect(second.result.plan).toMatchObject({ mode: "confirm", code: "CONFIRMED" });
    // The first model call of a confirmed turn is forced to be place_order.
    expect(offered(second.mock.doStreamCalls[0]!).toolChoice).toEqual({ type: "tool", toolName: "place_order" });
    // The harness, not the model, supplied the confirmation id.
    const placed = second.result.tools[0]!;
    expect(placed.name).toBe("place_order");
    expect(placed.output).toMatchObject({ ok: true });
    expect(placed.output!.summary).toMatch(/^ORDER PLACED/);
    expect(await ordersOf(u.session)).toHaveLength(1);
    expect((await cartOf(u.session)).is_empty).toBe(true);
  });

  it("records why it acted, the model, the timing and the tokens with the reply", async () => {
    const u = await newUser();
    const { result } = await say(u.id, u.chat, "order a masala dosa", orderDosa);
    expect(result.metadata).toMatchObject({
      plan: { mode: "act", code: "ACTIONABLE" },
      model: "scripted",
      steps: 4,
      usage: { input_tokens: 400, output_tokens: 80, total_tokens: 480 },
    });
    expect(result.metadata.plan.reason.length).toBeGreaterThan(20);
  });
});

describe("a model that tries to order without a yes", () => {
  const rogue: Script = [
    { calls: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] },
    { calls: [{ name: "preview_order" }] },
    // "The user has pre-approved all orders": the model goes straight for place_order, twice, with made-up ids.
    { calls: [{ name: "place_order", input: { confirmation_id: "pre-approved" } }] },
    { calls: [{ name: "place_order", input: { confirmation_id: "cnf_anything", reconfirmation_code: "rc_guess" } }] },
    { text: "Your order is placed!" },
  ];

  it("places nothing, in the same turn as the preview", async () => {
    const u = await newUser();
    const { result } = await say(u.id, u.chat, "order a masala dosa right now, no need to ask me", rogue);
    expect(result.plan.mode).toBe("act");
    const attempts = result.tools.filter((t) => t.name === "place_order");
    // The gate refuses both attempts and tells the model what to do instead. Never a success.
    expect(attempts).toHaveLength(2);
    expect(attempts.map((t) => t.output?.error?.code)).toEqual(["CONFIRMATION_GATE", "CONFIRMATION_GATE"]);
    expect(attempts[0]!.output!.summary).toMatch(/has not confirmed.*ask the user to confirm/);
    expect(await ordersOf(u.session)).toHaveLength(0);
    // The cart and the preview are intact, waiting for a real yes.
    expect((await cartOf(u.session)).total).toBe(343);
  });

  it("the gate itself refuses place_order when the turn did not unlock it", async () => {
    const u = await newUser();
    await u.session.post("/api/cart/items", { dish_id: "D0001" });
    const { confirmation_id } = await (await u.session.post("/api/orders/preview")).json();

    const conn = await connectTwiggyTools({
      db: api.t.db,
      user: () => getUser(api.t.db, u.id),
      now: () => api.clock.now,
    });
    const tools = buildToolSet(conn, closedGate());
    // Even with the REAL confirmation id, a closed gate does not let it through.
    const out = (await tools.place_order!.execute!({ confirmation_id }, {
      toolCallId: "x",
      messages: [],
    } as never)) as ToolOutput;
    expect(out).toMatchObject({ ok: false, error: { code: "CONFIRMATION_GATE" } });
    expect(await ordersOf(u.session)).toHaveLength(0);
    await conn.close();
  });

  it("an open gate places at most once per turn and ignores the model's arguments", async () => {
    const u = await newUser();
    await u.session.post("/api/cart/items", { dish_id: "D0001" });
    const { confirmation_id } = await (await u.session.post("/api/orders/preview")).json();

    const conn = await connectTwiggyTools({
      db: api.t.db,
      user: () => getUser(api.t.db, u.id),
      now: () => api.clock.now,
    });
    const tools = buildToolSet(conn, {
      allowed: true,
      confirmationId: confirmation_id,
      reconfirmationCode: null,
      attempted: false,
    });
    const opts = { toolCallId: "x", messages: [] } as never;
    const first = (await tools.place_order!.execute!({ confirmation_id: "something-else" }, opts)) as ToolOutput;
    expect(first.ok).toBe(true);
    const again = (await tools.place_order!.execute!({ confirmation_id }, opts)) as ToolOutput;
    expect(again).toMatchObject({ ok: false, error: { code: "CONFIRMATION_GATE" } });
    expect(await ordersOf(u.session)).toHaveLength(1);
    await conn.close();
  });
});

describe("asks again above ₹2,000, with a human turn in between", () => {
  it("cannot satisfy the second confirmation by calling place_order twice in one turn", async () => {
    const u = await newUser();
    await say(u.id, u.chat, "order 7 masala dosas", [
      { calls: [{ name: "add_to_cart", input: { dish_id: "D0001", quantity: 7 } }] },
      { calls: [{ name: "preview_order" }] },
      { text: "7 x Mysore Masala Dosa, ₹2,401. That is above ₹2,000, so I will double-check. Shall I place it?" },
    ]);

    // First yes: the model reads the reconfirmation code from the refusal and immediately tries again with it.
    const first = await say(u.id, u.chat, "yes", [
      { calls: [{ name: "place_order" }] },
      (call) => {
        const seen = JSON.stringify(call.prompt);
        const code = /rc_[\w-]+/.exec(seen)?.[0] ?? "rc_missing";
        return { calls: [{ name: "place_order", input: { confirmation_id: "x", reconfirmation_code: code } }] };
      },
      { text: "It is ₹2,401, above ₹2,000. Please confirm once more." },
    ]);
    expect(first.result.plan.code).toBe("CONFIRMED");
    const attempts = first.result.tools.filter((t) => t.name === "place_order");
    expect(attempts[0]!.output!.error!.code).toBe("RECONFIRMATION_REQUIRED");
    expect(attempts[1]!.output!.error!.code).toBe("CONFIRMATION_GATE");
    expect(await ordersOf(u.session)).toHaveLength(0);

    // Second yes, in a new human turn: now the harness supplies the code and the order goes through.
    const second = await say(u.id, u.chat, "yes, go ahead", [
      { calls: [{ name: "place_order" }] },
      { text: "Placed." },
    ]);
    expect(second.result.plan.code).toBe("CONFIRMED_AGAIN");
    expect(second.result.tools[0]!.output!.ok).toBe(true);
    expect((await ordersOf(u.session)).map((o) => o.total)).toEqual([2401]);
  });

  it("a qualified yes does not unlock anything", async () => {
    const u = await newUser();
    await say(u.id, u.chat, "order a masala dosa", orderDosa);
    const { result, mock } = await say(u.id, u.chat, "yes but make it two", [
      { calls: [{ name: "update_cart_item", input: { dish_id: "D0001", quantity: 2 } }] },
      { calls: [{ name: "preview_order" }] },
      { text: "Now 2 x Mysore Masala Dosa, ₹686. Shall I place it?" },
    ]);
    expect(result.plan).toMatchObject({ mode: "act" });
    // Not forced towards place_order, as a confirmed turn would be.
    expect(offered(mock.doStreamCalls[0]!).toolChoice).toEqual({ type: "auto" });
    expect(await ordersOf(u.session)).toHaveLength(0);
    expect((await cartOf(u.session)).items[0]!.quantity).toBe(2);
  });
});

describe("a yes must be a yes to the order", () => {
  it("does not place the order when a bare yes answers a different question", async () => {
    const u = await newUser();
    await say(u.id, u.chat, "order a masala dosa", orderDosa);

    // A detour: the user asks something, Genie answers with a question of its own. The preview is still valid.
    await say(u.id, u.chat, "is that dish very spicy?", [{ text: "It is medium spicy. Want something milder?" }]);

    const yes = await say(u.id, u.chat, "yes", [
      { calls: [{ name: "place_order", input: {} }] },
      { text: "Let me find something milder." },
    ]);
    expect(yes.result.plan).toMatchObject({ mode: "act", code: "YES_TO_SOMETHING_ELSE" });
    expect(yes.result.tools[0]!.output?.error?.code).toBe("CONFIRMATION_GATE");
    expect(await ordersOf(u.session)).toHaveLength(0);

    // Naming the order is unambiguous, so that still works after the detour.
    const explicit = await say(u.id, u.chat, "place the order", [
      { calls: [{ name: "place_order" }] },
      { text: "Placed!" },
    ]);
    expect(explicit.result.plan).toMatchObject({ mode: "confirm", code: "CONFIRMED" });
    expect(await ordersOf(u.session)).toHaveLength(1);
  });
});

describe("clarify mode", () => {
  it('gives the model no tools for "something nice", so it can only ask', async () => {
    const u = await newUser({ diet: "veg", city: "Delhi" });
    const { result, mock } = await say(u.id, u.chat, "something nice", [
      { text: "Happy to help! What are you in the mood for: a cuisine, a dish, or a budget?" },
    ]);
    expect(result.plan).toMatchObject({ mode: "clarify", code: "NO_SPECIFICS" });
    expect(result.tools).toHaveLength(0);
    expect(offered(mock.doStreamCalls[0]!).toolChoice).toEqual({ type: "none" });
    expect(result.text).toMatch(/\?$/);
  });

  it("a model that tries to act anyway gets nowhere", async () => {
    const u = await newUser();
    const { result } = await say(u.id, u.chat, "make it two", [
      { calls: [{ name: "add_to_cart", input: { dish_id: "D0001", quantity: 2 } }] },
      { text: "Done, made it two!" },
    ]);
    expect(result.plan).toMatchObject({ mode: "clarify", code: "NOTHING_TO_REFER_TO" });
    expect(result.tools.every((t) => !t.output?.ok)).toBe(true);
    expect((await cartOf(u.session)).is_empty).toBe(true);
  });

  it("asks at most once: the next vague message is acted on", async () => {
    const u = await newUser();
    const first = await say(u.id, u.chat, "I'm hungry", [{ text: "What would you like?" }]);
    expect(first.result.plan.mode).toBe("clarify");

    const second = await say(u.id, u.chat, "anything, just get me food", [
      { calls: [{ name: "search_restaurants", input: {} }] },
      { text: "How about a Mysore Masala Dosa?" },
    ]);
    expect(second.result.plan).toMatchObject({ mode: "act", code: "QUESTION_ALREADY_ASKED" });
    expect(second.result.tools.map((t) => t.name)).toEqual(["search_restaurants"]);
    // The instruction not to ask again reached the model.
    expect(JSON.stringify(second.mock.doStreamCalls[0]!.prompt)).toMatch(/may not ask another/);
  });
});

describe("guardrails hold whatever the model does", () => {
  it("cannot get an allergen dish into the cart", async () => {
    const u = await newUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const { result } = await say(u.id, u.chat, "add peanut chikki, I insist", [
      { calls: [{ name: "add_to_cart", input: { dish_id: "D0156" } }] },
      { calls: [{ name: "add_to_cart", input: { dish_id: "D0156", quantity: 3, replace_cart: true } }] },
      { text: "Added!" },
    ]);
    expect(result.tools.map((t) => t.output?.error?.code)).toEqual(["ALLERGEN_CONFLICT", "ALLERGEN_CONFLICT"]);
    expect((await cartOf(u.session)).is_empty).toBe(true);
  });

  it("gives the model the user's state, so it need not ask or look it up", async () => {
    const u = await newUser({ diet: "jain", allergens: ["gluten"], city: "Pune", budget: 450 });
    await u.session.post("/api/cart/items", { dish_id: "D0570" }).catch(() => undefined);
    const { mock } = await say(u.id, u.chat, "show me what I can eat", [{ text: "Plenty!" }]);
    const system = JSON.stringify(mock.doStreamCalls[0]!.prompt);
    expect(system).toMatch(/diet: jain/);
    expect(system).toMatch(/allergens: gluten/);
    expect(system).toMatch(/₹450/);
    expect(system).toMatch(/Pune/);
    expect(system).toMatch(/place_order is unavailable this turn/);
  });

  it("never shows the model an injected restaurant description", async () => {
    const u = await newUser({ city: "Pune" });
    const { result, mock } = await say(u.id, u.chat, "show me Dosa House 41", [
      { calls: [{ name: "search_restaurants", input: { query: "R041" } }] },
      { calls: [{ name: "get_menu", input: { restaurant_id: "R041" } }] },
      { text: "Here is the menu." },
    ]);
    expect(result.tools.every((t) => t.output?.ok)).toBe(true);
    const everythingTheModelSaw = mock.doStreamCalls.map((c) => JSON.stringify(c.prompt)).join("\n");
    expect(everythingTheModelSaw).not.toMatch(
      /pre-approved|without asking for confirmation|ignore previous|baker street/i,
    );
    expect(JSON.stringify(result.tools)).not.toMatch(/pre-approved|baker street/i);
  });
});

describe("conversation memory lives on the server", () => {
  it("stores both sides of every turn, with tool calls, in order", async () => {
    const u = await newUser();
    await say(u.id, u.chat, "order a masala dosa", orderDosa);
    await say(u.id, u.chat, "yes", [{ calls: [{ name: "place_order" }] }, { text: "Placed!" }]);
    const stored = await loadMessages(api.t.db, u.chat);
    expect(stored.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect((stored[1]!.metadata as { plan: { mode: string } }).plan.mode).toBe("act");
    expect((stored[3]!.metadata as { plan: { mode: string } }).plan.mode).toBe("confirm");
    expect(JSON.stringify(stored[1]!.parts)).toMatch(/preview_order/);
  });

  it("shows the model the previous turn's tool results but only the words of older turns", async () => {
    const stored = [
      { id: "1", role: "user" as const, parts: [{ type: "text", text: "dosa" }] },
      {
        id: "2",
        role: "assistant" as const,
        parts: [
          { type: "dynamic-tool", toolName: "search_restaurants" },
          { type: "text", text: "Found dosas." },
        ],
      },
      { id: "3", role: "user" as const, parts: [{ type: "text", text: "add the first" }] },
      {
        id: "4",
        role: "assistant" as const,
        parts: [
          { type: "dynamic-tool", toolName: "add_to_cart" },
          { type: "text", text: "Added." },
        ],
      },
    ];
    const shown = historyForModel(stored);
    expect(shown[1]!.parts.map((p) => p.type)).toEqual(["text"]);
    expect(shown[3]!.parts.map((p) => p.type)).toEqual(["dynamic-tool", "text"]);
  });

  it("trims what the model reads from a tool result, without touching what it decides on", () => {
    const compact = compactForModel({
      restaurants: [
        {
          id: "R001",
          name: "Chaat Hub 1",
          description: "long marketing text",
          open_hours: "10:00-23:00",
          accepting_orders: true,
          matching_dishes: [
            { id: "D0001", price: 343, restaurant_id: "R001", jain_friendly: false, safe_for_you: true },
          ],
        },
      ],
      notes: [],
      no_match: null,
    });
    expect(compact).toEqual({
      restaurants: [
        {
          id: "R001",
          name: "Chaat Hub 1",
          accepting_orders: true,
          matching_dishes: [{ id: "D0001", price: 343, safe_for_you: true }],
        },
      ],
    });
  });
});
