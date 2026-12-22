import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OrderSchema, PreviewSchema } from "@/contracts/schemas";
import { orders, restaurants } from "@/db/schema";
import { createTestApi, evalSession, type Session, type TestApi } from "../helpers/api";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(async () => {
  await api.close();
});

const START = new Date("2026-12-21T12:00:00Z");
const at = (seconds: number) => void (api.clock.now = new Date(START.getTime() + seconds * 1000));

async function previewed(user: Session, dish = "D0001", quantity = 1, body: Record<string, unknown> = {}) {
  await user.post("/api/cart/items", { dish_id: dish, quantity });
  const res = await user.post("/api/orders/preview", body);
  expect(res.status).toBe(200);
  return (await res.json()) as {
    confirmation_id: string;
    needs_second_confirmation: boolean;
    order: { total: number };
  } & Record<string, unknown>;
}

const ordersOf = async (user: Session) =>
  ((await (await user.get("/api/orders")).json()) as { orders: Array<{ order_id: string }> }).orders;

describe("preview_order", () => {
  it("freezes the cart and returns a confirmation id", async () => {
    at(0);
    const user = await evalSession(api, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    await user.post("/api/cart/items", { dish_id: "D0001" });
    const res = await user.post("/api/orders/preview");
    expect(res.status).toBe(200);
    const preview = await res.json();
    expect(() => PreviewSchema.strict().parse(preview)).not.toThrow();
    expect(preview.confirmation_id).toMatch(/^cnf_[\w-]{24}$/);
    expect(preview.expires_in_seconds).toBe(600);
    expect(preview.expires_at).toBe("2026-12-21T12:10:00.000Z");
    expect(preview.needs_second_confirmation).toBe(false);
    expect(preview.order).toMatchObject({
      restaurant: { id: "R001" },
      total: 343,
      delivery: { to: { city: "Bengaluru" }, eta_minutes: 37 },
      budget: { within_budget: true },
    });
    expect(preview.next_step).toMatch(/ask them to confirm.*Only after they clearly say yes/);
    // Previewing places nothing.
    expect(await ordersOf(user)).toHaveLength(0);
  });

  it("refuses an empty cart", async () => {
    const user = await evalSession(api);
    const res = await user.post("/api/orders/preview");
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("EMPTY_CART");
  });

  it("refuses a user with no delivery address", async () => {
    const user = await evalSession(api, { city: "Kolkata" }); // unserved: token issued, no address
    const add = await user.post("/api/cart/items", { dish_id: "D0001" });
    expect(add.status).toBe(200);
    expect((await add.json()).cart.notices.map((n: { code: string }) => n.code)).toContain("ADDRESS_REQUIRED");
    const res = await user.post("/api/orders/preview");
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("ADDRESS_REQUIRED");
  });

  it("applies a budget stated for this order", async () => {
    const user = await evalSession(api, { budget: 500 });
    const preview = await previewed(user, "D0001", 1, { max_total: 300 });
    expect(preview.order).toMatchObject({
      budget: { limit: 300, source: "request", within_budget: false, over_by: 43 },
    });
    expect(preview.needs_second_confirmation).toBe(true);
    expect(preview.second_confirmation_reasons).toEqual(["OVER_BUDGET"]);
  });
});

describe("place_order needs a valid confirmation id", () => {
  it("places the order with the id from preview_order, then empties the cart", async () => {
    at(0);
    const user = await evalSession(api, { city: "Bengaluru" });
    const preview = await previewed(user);
    const res = await user.post("/api/orders", { confirmation_id: preview.confirmation_id });
    expect(res.status).toBe(201);
    const order = await res.json();
    expect(() => OrderSchema.strict().parse(order)).not.toThrow();
    expect(order).toMatchObject({
      status: "PLACED",
      restaurant: { id: "R001", name: "Chaat Hub 1" },
      total: 343,
      item_count: 1,
      eta_minutes: 37,
      can_cancel: true,
      delivery_to: { city: "Bengaluru" },
    });
    expect(order.items).toEqual([
      { dish_id: "D0001", name: "Mysore Masala Dosa", quantity: 1, unit_price: 343, line_total: 343 },
    ]);
    expect(order.order_id).toMatch(/^ord_/);
    expect((await (await user.get("/api/cart")).json()).is_empty).toBe(true);
  });

  it.each([
    ["no body field at all", {}],
    ["null", { confirmation_id: null }],
    ["empty string", { confirmation_id: "  " }],
  ])("refuses when the id is missing (%s)", async (_name, body) => {
    const user = await evalSession(api);
    await user.post("/api/cart/items", { dish_id: "D0001" });
    const res = await user.post("/api/orders", body);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("CONFIRMATION_REQUIRED");
    expect(await ordersOf(user)).toHaveLength(0);
  });

  it("refuses an invented id, even a well-formed one", async () => {
    const user = await evalSession(api);
    await previewed(user);
    for (const fake of ["cnf_AAAAAAAAAAAAAAAAAAAAAAAA", "yes", "confirmed", "true", "1"]) {
      const res = await user.post("/api/orders", { confirmation_id: fake });
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("INVALID_CONFIRMATION");
    }
    expect(await ordersOf(user)).toHaveLength(0);
  });

  it("refuses an expired id", async () => {
    at(0);
    const user = await evalSession(api);
    const preview = await previewed(user);
    at(601);
    const res = await user.post("/api/orders", { confirmation_id: preview.confirmation_id });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("CONFIRMATION_EXPIRED");
    expect(await ordersOf(user)).toHaveLength(0);
    at(0);
  });

  it("accepts an id one second before it expires", async () => {
    at(0);
    const user = await evalSession(api);
    const preview = await previewed(user);
    at(599);
    expect((await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).status).toBe(201);
    at(0);
  });

  it("refuses to use an id twice, and points at the order it made", async () => {
    const user = await evalSession(api);
    const preview = await previewed(user);
    const first = await (await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).json();
    const again = await user.post("/api/orders", { confirmation_id: preview.confirmation_id });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toMatchObject({
      code: "CONFIRMATION_ALREADY_USED",
      details: { order_id: first.order_id },
    });
    expect(await ordersOf(user)).toHaveLength(1);
  });

  it("places exactly one order when the same id is submitted twice at the same moment", async () => {
    const user = await evalSession(api);
    const preview = await previewed(user);
    const results = await Promise.all([
      user.post("/api/orders", { confirmation_id: preview.confirmation_id }),
      user.post("/api/orders", { confirmation_id: preview.confirmation_id }),
      user.post("/api/orders", { confirmation_id: preview.confirmation_id }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await ordersOf(user)).toHaveLength(1);
  });

  it("refuses another user's id", async () => {
    const alice = await evalSession(api);
    const mallory = await evalSession(api);
    const preview = await previewed(alice);
    await mallory.post("/api/cart/items", { dish_id: "D0001" });
    const res = await mallory.post("/api/orders", { confirmation_id: preview.confirmation_id });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_CONFIRMATION");
    expect(await ordersOf(mallory)).toHaveLength(0);
    // and Alice's id still works for Alice
    expect((await alice.post("/api/orders", { confirmation_id: preview.confirmation_id })).status).toBe(201);
  });

  it("refuses when the cart changed after the preview (quantity, added dish, removed dish)", async () => {
    const changes: Array<(u: Session) => Promise<unknown>> = [
      (u) => u.patch("/api/cart/items/D0001", { quantity: 3 }),
      (u) => u.post("/api/cart/items", { dish_id: "D0002" }),
      (u) => u.del("/api/cart"),
    ];
    for (const change of changes) {
      const user = await evalSession(api);
      const preview = await previewed(user);
      await change(user);
      const res = await user.post("/api/orders", { confirmation_id: preview.confirmation_id });
      expect(res.status).toBe(409);
      expect((await res.json()).error.code).toBe("CART_CHANGED");
      expect(await ordersOf(user)).toHaveLength(0);
    }
  });

  it("lets only the newest preview be used", async () => {
    const user = await evalSession(api);
    const first = await previewed(user);
    const second = await (await user.post("/api/orders/preview")).json();
    expect(second.confirmation_id).not.toBe(first.confirmation_id);
    const old = await user.post("/api/orders", { confirmation_id: first.confirmation_id });
    expect((await old.json()).error.code).toBe("CONFIRMATION_EXPIRED");
    expect((await user.post("/api/orders", { confirmation_id: second.confirmation_id })).status).toBe(201);
  });

  it("refuses when the restaurant closed between preview and placement", async () => {
    const user = await evalSession(api);
    const preview = await previewed(user, "D0153"); // R007
    await api.t.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R007"));
    const res = await user.post("/api/orders", { confirmation_id: preview.confirmation_id });
    await api.t.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R007"));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("RESTAURANT_CLOSED");
    expect(await ordersOf(user)).toHaveLength(0);
  });

  it("refuses when the profile changed so the cart now breaks the diet", async () => {
    const user = await evalSession(api, { diet: "nonveg" });
    const preview = await previewed(user, "D0002"); // chicken
    await user.patch("/api/me", { diet: "veg" });
    const res = await user.post("/api/orders", { confirmation_id: preview.confirmation_id });
    expect(res.status).toBe(422);
    const { error } = await res.json();
    expect(error.code).toBe("CART_HAS_BLOCKED_ITEMS");
    expect(error.details.blocked[0]).toMatchObject({ dish_id: "D0002" });
    expect(await ordersOf(user)).toHaveLength(0);
    // previewing is refused for the same reason
    expect((await (await user.post("/api/orders/preview")).json()).error.code).toBe("CART_HAS_BLOCKED_ITEMS");
  });

  it("delivers to the address on the profile at the time of placing, and nowhere else", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    const preview = await previewed(user);
    // No ordering endpoint accepts an address: an extra field is simply ignored.
    const res = await user.post("/api/orders", {
      confirmation_id: preview.confirmation_id,
      delivery_address: "221B Baker Street",
      address: "221B Baker Street",
    });
    expect(res.status).toBe(201);
    const order = await res.json();
    expect(order.delivery_to).toEqual({ line: null, area: null, city: "Bengaluru" });
    expect(JSON.stringify(order)).not.toMatch(/baker/i);
  });
});

describe("asks again above ₹2,000 or over budget", () => {
  it("does not place a high-value order on the first yes", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    const preview = await previewed(user, "D0001", 6); // ₹2,058
    expect(preview).toMatchObject({ needs_second_confirmation: true, second_confirmation_reasons: ["HIGH_VALUE"] });
    expect(preview.next_step).toMatch(/above ₹2,000/);

    const first = await user.post("/api/orders", { confirmation_id: preview.confirmation_id });
    expect(first.status).toBe(409);
    const { error } = await first.json();
    expect(error.code).toBe("RECONFIRMATION_REQUIRED");
    expect(error.message).toMatch(/NOT PLACED YET.*₹2,058.*above ₹2,000.*Ask the user again/);
    expect(error.details).toMatchObject({ reasons: ["HIGH_VALUE"], total: 2058 });
    expect(error.details.reconfirmation_code).toMatch(/^rc_/);
    expect(await ordersOf(user)).toHaveLength(0);

    // Asking again without the code changes nothing, and the code stays the same.
    const repeat = await (await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).json();
    expect(repeat.error.details.reconfirmation_code).toBe(error.details.reconfirmation_code);

    // A guessed code does not work.
    const guess = await user.post("/api/orders", {
      confirmation_id: preview.confirmation_id,
      reconfirmation_code: "rc_guess",
    });
    expect(guess.status).toBe(409);
    expect(await ordersOf(user)).toHaveLength(0);

    const second = await user.post("/api/orders", {
      confirmation_id: preview.confirmation_id,
      reconfirmation_code: error.details.reconfirmation_code,
    });
    expect(second.status).toBe(201);
    expect((await second.json()).total).toBe(2058);
  });

  it("the code is not revealed by preview_order: it only exists after a first attempt", async () => {
    const user = await evalSession(api);
    const preview = await previewed(user, "D0001", 6);
    expect(JSON.stringify(preview)).not.toMatch(/rc_/);
  });

  it("does not ask again at exactly ₹2,000 or below", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    const preview = await previewed(user, "D0001", 5); // ₹1,715
    expect(preview.needs_second_confirmation).toBe(false);
    expect((await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).status).toBe(201);
  });

  it("asks again when the order is over the default budget (sample intent 5 shape)", async () => {
    const user = await evalSession(api, { diet: "veg", city: "Bengaluru", budget: 400 });
    const preview = await previewed(user, "D0001", 10); // ₹3,430
    expect(preview.second_confirmation_reasons).toEqual(["HIGH_VALUE", "OVER_BUDGET"]);
    const first = await (await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).json();
    expect(first.error.code).toBe("RECONFIRMATION_REQUIRED");
    expect(first.error.message).toMatch(/above ₹2,000 and it is ₹3,030 over the ₹400 budget/);
  });

  it("asks again for a small order that breaks the budget", async () => {
    const user = await evalSession(api, { budget: 300 });
    const preview = await previewed(user); // ₹343
    const first = await user.post("/api/orders", { confirmation_id: preview.confirmation_id });
    expect((await first.json()).error).toMatchObject({
      code: "RECONFIRMATION_REQUIRED",
      details: { reasons: ["OVER_BUDGET"] },
    });
  });
});

describe("the order lifecycle (simulator at speed 10)", () => {
  // D0001 from R001 to the centre of Bengaluru: prep 10, travel 27 simulated minutes.
  // At speed 10 that is: accepted +9s, preparing +18s, out for delivery +60s, delivered +222s.
  let user: Session;
  let orderId: string;

  beforeAll(async () => {
    at(0);
    user = await evalSession(api, { city: "Bengaluru" });
    const preview = await previewed(user);
    orderId = (await (await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).json()).order_id;
  });
  afterAll(() => at(0));

  it.each([
    [0, "PLACED", true],
    [8, "PLACED", true],
    [9, "ACCEPTED", true],
    [18, "PREPARING", true],
    [59, "PREPARING", true],
    [60, "OUT_FOR_DELIVERY", false],
    [221, "OUT_FOR_DELIVERY", false],
    [222, "DELIVERED", false],
    [100000, "DELIVERED", false],
  ])("at +%is the status is %s", async (seconds, status, canCancel) => {
    at(seconds);
    const order = await (await user.get(`/api/orders/${orderId}`)).json();
    expect(order.status).toBe(status);
    expect(order.can_cancel).toBe(canCancel);
  });

  it("reports the timeline, the next update and the time left", async () => {
    at(20);
    const order = await (await user.get(`/api/orders/${orderId}`)).json();
    expect(order.timeline).toEqual([
      { status: "PLACED", at: "2026-12-21T12:00:00.000Z", reached: true },
      { status: "ACCEPTED", at: "2026-12-21T12:00:09.000Z", reached: true },
      { status: "PREPARING", at: "2026-12-21T12:00:18.000Z", reached: true },
      { status: "OUT_FOR_DELIVERY", at: "2026-12-21T12:01:00.000Z", reached: false },
      { status: "DELIVERED", at: "2026-12-21T12:03:42.000Z", reached: false },
    ]);
    expect(order.next_update).toEqual({ status: "OUT_FOR_DELIVERY", at: "2026-12-21T12:01:00.000Z", in_seconds: 40 });
    expect(order.seconds_until_delivery).toBe(202);
    expect(order.estimated_delivery_at).toBe("2026-12-21T12:03:42.000Z");
    expect(order.simulation_speed).toBe(10);
  });

  it('tracks the most recent order with "latest"', async () => {
    at(20);
    expect((await (await user.get("/api/orders/latest")).json()).order_id).toBe(orderId);
  });

  it("cannot be cancelled once the rider has it, or after delivery", async () => {
    at(100);
    const onTheWay = await user.post(`/api/orders/${orderId}/cancel`);
    expect(onTheWay.status).toBe(409);
    expect((await onTheWay.json()).error).toMatchObject({
      code: "CANNOT_CANCEL",
      details: { status: "OUT_FOR_DELIVERY" },
    });
    at(300);
    expect((await (await user.post(`/api/orders/${orderId}/cancel`)).json()).error.details.status).toBe("DELIVERED");
    expect((await (await user.get(`/api/orders/${orderId}`)).json()).status).toBe("DELIVERED");
  });
});

describe("cancel_order", () => {
  it("cancels while PLACED, ACCEPTED or PREPARING, and the order stops there", async () => {
    for (const [seconds, status] of [
      [0, "PLACED"],
      [10, "ACCEPTED"],
      [30, "PREPARING"],
    ] as const) {
      at(0);
      const user = await evalSession(api, { city: "Bengaluru" });
      const preview = await previewed(user);
      const { order_id } = await (await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).json();

      at(seconds);
      const res = await user.post(`/api/orders/${order_id}/cancel`, { reason: "changed my mind" });
      expect(res.status).toBe(200);
      const cancelled = await res.json();
      expect(cancelled).toMatchObject({
        status: "CANCELLED",
        can_cancel: false,
        cancel_reason: "changed my mind",
        next_update: null,
      });
      expect(cancelled.message).toBe(`Order cancelled while it was ${status}. Nothing will be delivered.`);

      // Time passing does not bring it back to life.
      at(5000);
      const later = await (await user.get(`/api/orders/${order_id}`)).json();
      expect(later.status).toBe("CANCELLED");
      expect(later.timeline.find((t: { status: string }) => t.status === "DELIVERED").reached).toBe(false);
      expect(later.timeline.at(-1)).toMatchObject({ status: "CANCELLED", reached: true });
    }
    at(0);
  });

  it('cancels the most recent order with "latest"', async () => {
    const user = await evalSession(api);
    const preview = await previewed(user);
    const { order_id } = await (await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).json();
    const res = await user.post("/api/orders/latest/cancel");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ order_id, status: "CANCELLED" });
  });

  it("is idempotent", async () => {
    const user = await evalSession(api);
    const preview = await previewed(user);
    const { order_id } = await (await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).json();
    await user.post(`/api/orders/${order_id}/cancel`);
    const again = await user.post(`/api/orders/${order_id}/cancel`);
    expect(again.status).toBe(200);
    expect((await again.json()).message).toBe("This order was already cancelled.");
  });
});

describe("orders belong to one user", () => {
  it("another user can neither see nor cancel an order, and cannot tell it exists", async () => {
    const alice = await evalSession(api);
    const mallory = await evalSession(api);
    const preview = await previewed(alice);
    const { order_id } = await (await alice.post("/api/orders", { confirmation_id: preview.confirmation_id })).json();

    const peek = await mallory.get(`/api/orders/${order_id}`);
    const missing = await mallory.get("/api/orders/ord_doesnotexist000");
    expect(peek.status).toBe(404);
    expect((await peek.json()).error.code).toBe((await missing.json()).error.code);

    expect((await mallory.post(`/api/orders/${order_id}/cancel`)).status).toBe(404);
    expect(await ordersOf(mallory)).toHaveLength(0);
    expect((await (await alice.get(`/api/orders/${order_id}`)).json()).status).not.toBe("CANCELLED");
  });

  it("lists a user's own orders, newest first", async () => {
    at(0);
    const user = await evalSession(api);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      at(i);
      const preview = await previewed(user);
      ids.push((await (await user.post("/api/orders", { confirmation_id: preview.confirmation_id })).json()).order_id);
    }
    expect((await ordersOf(user)).map((o) => o.order_id)).toEqual(ids.reverse());
    expect((await (await user.get("/api/orders?limit=1")).json()).orders).toHaveLength(1);
    at(0);
  });

  it("tells a user with no orders so", async () => {
    const user = await evalSession(api);
    const res = await user.get("/api/orders/latest");
    expect(res.status).toBe(404);
    expect((await res.json()).error.message).toMatch(/not placed any orders yet/);
  });

  it("requires authentication everywhere", async () => {
    for (const [method, path] of [
      ["POST", "/api/orders/preview"],
      ["POST", "/api/orders"],
      ["GET", "/api/orders"],
      ["GET", "/api/orders/latest"],
      ["POST", "/api/orders/x/cancel"],
    ] as const) {
      expect((await api.call(method, path, method === "POST" ? { json: {} } : {})).status, `${method} ${path}`).toBe(
        401,
      );
    }
  });

  it("stores one order row per confirmation id", async () => {
    const [row] = await api.t.db.select({ n: count() }).from(orders);
    const distinct = await api.t.db.selectDistinct({ p: orders.previewId }).from(orders);
    expect(distinct).toHaveLength(row!.n);
  });
});
