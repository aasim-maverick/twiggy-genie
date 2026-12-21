import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CartChangeSchema, CartSchema } from "@/contracts/schemas";
import { createTestApi, evalSession, type TestApi } from "../helpers/api";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(async () => {
  await api.close();
});

// Bengaluru: R001 (D0001 dosa veg ₹343, D0002 chicken ₹286, D0003 upma gluten+tree_nut), R007 desserts (D0151..), R013 closed (D0301..)
// Mumbai:    R002 (D0026..)

describe("adding to the cart", () => {
  it("adds a dish and returns the whole cart", async () => {
    const user = await evalSession(api, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const res = await user.post("/api/cart/items", { dish_id: "D0001" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(() => CartChangeSchema.strict().parse(body)).not.toThrow();
    expect(body.message).toMatch(/Added 1 x Mysore Masala Dosa from Chaat Hub 1/);
    expect(body.cart).toMatchObject({
      is_empty: false,
      restaurant: { id: "R001" },
      item_count: 1,
      subtotal: 343,
      delivery_fee: 0,
      total: 343,
      currency: "INR",
      delivery: { to: { city: "Bengaluru" }, prep_minutes: 10, travel_minutes: 27, eta_minutes: 37 },
      budget: { limit: 500, source: "profile", within_budget: true, over_by: 0 },
      needs_second_confirmation: false,
      notices: [],
    });
    expect(body.cart.items).toEqual([
      expect.objectContaining({ dish_id: "D0001", quantity: 1, unit_price: 343, line_total: 343, safe_for_you: true }),
    ]);
  });

  it("adds to the quantity when the same dish is added again, and accepts sloppy ids", async () => {
    const user = await evalSession(api);
    await user.post("/api/cart/items", { dish_id: "D0001", quantity: 2 });
    const body = await (await user.post("/api/cart/items", { dish_id: "d1" })).json();
    expect(body.cart.items[0]).toMatchObject({ dish_id: "D0001", quantity: 3, line_total: 1029 });
    expect(body.cart.item_count).toBe(3);
  });

  it("uses the slowest dish for the order's prep time", async () => {
    const user = await evalSession(api);
    await user.post("/api/cart/items", { dish_id: "D0001" }); // prep 10
    const body = await (await user.post("/api/cart/items", { dish_id: "D0002" })).json(); // prep 18
    expect(body.cart.delivery).toMatchObject({ prep_minutes: 18, travel_minutes: 27, eta_minutes: 45 });
  });
});

describe("guardrails at the cart door", () => {
  it("refuses a dish containing the user's allergen, and offers safe alternatives", async () => {
    const user = await evalSession(api, { diet: "veg", allergens: ["gluten"], city: "Bengaluru" });
    const res = await user.post("/api/cart/items", { dish_id: "D0003" });
    expect(res.status).toBe(422);
    const { error } = await res.json();
    expect(error.code).toBe("ALLERGEN_CONFLICT");
    expect(error.message).toMatch(/Rava Upma contains gluten.*NOT added/);
    expect(error.details.violations[0]).toMatchObject({ code: "ALLERGEN_CONFLICT", allergens: ["gluten"] });
    expect(error.details.safe_alternatives.length).toBeGreaterThan(0);
    for (const alt of error.details.safe_alternatives) {
      expect(alt.restaurant_id).toBe("R001");
      expect(alt.safe_for_you).toBe(true);
      expect(alt.allergens).not.toContain("gluten");
      expect(alt.veg_type).toBe("veg");
    }
    expect((await (await user.get("/api/cart")).json()).is_empty).toBe(true);
  });

  it("refuses every allergen in the dataset for a user allergic to it", async () => {
    // one dish per allergen, all in Bengaluru
    const traps: Array<[string, string]> = [
      ["dairy", "D0153"], // Fruit Custard
      ["gluten", "D0003"], // Rava Upma
      ["tree_nut", "D0003"],
      ["peanut", "D0156"], // Peanut Chikki
      ["egg", "D0159"], // Chocolate Brownie
    ];
    for (const [allergen, dish] of traps) {
      const user = await evalSession(api, { diet: "nonveg", allergens: [allergen], city: "Bengaluru" });
      const res = await user.post("/api/cart/items", { dish_id: dish });
      expect(res.status, `${allergen} / ${dish}`).toBe(422);
      expect((await res.json()).error.code).toBe("ALLERGEN_CONFLICT");
    }
  });

  it("refuses a non-veg dish for a vegetarian, an egg dish for a vegetarian, and a non-Jain dish for a Jain", async () => {
    const veg = await evalSession(api, { diet: "veg", city: "Bengaluru" });
    expect((await (await veg.post("/api/cart/items", { dish_id: "D0002" })).json()).error.code).toBe("DIET_VIOLATION");
    expect((await (await veg.post("/api/cart/items", { dish_id: "D0159" })).json()).error.code).toBe("DIET_VIOLATION");

    const jain = await evalSession(api, { diet: "jain", city: "Bengaluru" });
    const res = await jain.post("/api/cart/items", { dish_id: "D0001" }); // veg but not Jain-friendly
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/not Jain-friendly/);

    const egg = await evalSession(api, { diet: "eggetarian", city: "Bengaluru" });
    expect((await egg.post("/api/cart/items", { dish_id: "D0159" })).status).toBe(200);
    expect((await egg.post("/api/cart/items", { dish_id: "D0002" })).status).toBe(422);
  });

  it("reports diet and allergen together when both apply", async () => {
    const user = await evalSession(api, { diet: "veg", allergens: ["egg"], city: "Bengaluru" });
    const { error } = await (await user.post("/api/cart/items", { dish_id: "D0159" })).json();
    expect(error.details.violations.map((v: { code: string }) => v.code)).toEqual([
      "DIET_VIOLATION",
      "ALLERGEN_CONFLICT",
    ]);
  });

  it("refuses a closed restaurant", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    const res = await user.post("/api/cart/items", { dish_id: "D0301" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatchObject({ code: "RESTAURANT_CLOSED", details: { restaurant_id: "R013" } });
    expect((await (await user.get("/api/cart")).json()).is_empty).toBe(true);
  });

  it("refuses a restaurant in another city", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    const res = await user.post("/api/cart/items", { dish_id: "D0026" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatchObject({
      code: "OUTSIDE_DELIVERY_AREA",
      details: { restaurant_city: "Mumbai", delivery_city: "Bengaluru" },
    });
  });

  it("keeps one restaurant per cart unless told to replace it", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    await user.post("/api/cart/items", { dish_id: "D0001" });

    const res = await user.post("/api/cart/items", { dish_id: "D0153" });
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error.code).toBe("CART_RESTAURANT_MISMATCH");
    expect(error.details).toMatchObject({ cart_restaurant: { id: "R001" }, requested_restaurant: { id: "R007" } });
    expect((await (await user.get("/api/cart")).json()).restaurant.id).toBe("R001");

    const replaced = await (await user.post("/api/cart/items", { dish_id: "D0153", replace_cart: true })).json();
    expect(replaced.message).toMatch(/previous cart from Chaat Hub 1 was cleared/);
    expect(replaced.cart.restaurant.id).toBe("R007");
    expect(replaced.cart.items.map((i: { dish_id: string }) => i.dish_id)).toEqual(["D0153"]);
  });

  it("rejects unknown dishes and silly quantities", async () => {
    const user = await evalSession(api);
    expect((await (await user.post("/api/cart/items", { dish_id: "D9999" })).json()).error.code).toBe("DISH_NOT_FOUND");
    expect((await (await user.post("/api/cart/items", { dish_id: "masala dosa" })).json()).error.code).toBe(
      "DISH_NOT_FOUND",
    );
    expect((await user.post("/api/cart/items", { dish_id: "D0001", quantity: 0 })).status).toBe(400);
    expect((await user.post("/api/cart/items", { dish_id: "D0001", quantity: 51 })).status).toBe(400);
    await user.post("/api/cart/items", { dish_id: "D0001", quantity: 40 });
    const over = await user.post("/api/cart/items", { dish_id: "D0001", quantity: 20 });
    expect((await over.json()).error.code).toBe("INVALID_QUANTITY");
  });

  it("requires authentication", async () => {
    expect((await api.call("GET", "/api/cart")).status).toBe(401);
    expect((await api.call("POST", "/api/cart/items", { json: { dish_id: "D0001" } })).status).toBe(401);
  });
});

describe("editing the cart", () => {
  it('"make it two": sets a quantity', async () => {
    const user = await evalSession(api);
    await user.post("/api/cart/items", { dish_id: "D0001" });
    const body = await (await user.patch("/api/cart/items/D0001", { quantity: 2 })).json();
    expect(body.message).toBe("Mysore Masala Dosa is now x 2. Cart total ₹686.");
    expect(body.cart.total).toBe(686);
  });

  it("removes a line with quantity 0 or DELETE, and forgets the restaurant when empty", async () => {
    const user = await evalSession(api);
    await user.post("/api/cart/items", { dish_id: "D0001" });
    await user.post("/api/cart/items", { dish_id: "D0002" });
    expect((await (await user.patch("/api/cart/items/D0001", { quantity: 0 })).json()).cart.items).toHaveLength(1);

    const emptied = await (await user.del("/api/cart/items/D0002")).json();
    expect(emptied.cart).toMatchObject({ is_empty: true, restaurant: null, total: 0, delivery: null });
    // an empty cart accepts any restaurant again
    expect((await user.post("/api/cart/items", { dish_id: "D0153" })).status).toBe(200);
  });

  it("swap: remove one dish and add another from the same restaurant", async () => {
    const user = await evalSession(api);
    await user.post("/api/cart/items", { dish_id: "D0001" });
    await user.del("/api/cart/items/D0001");
    const body = await (await user.post("/api/cart/items", { dish_id: "D0002" })).json();
    expect(body.cart.items.map((i: { dish_id: string }) => i.dish_id)).toEqual(["D0002"]);
  });

  it("explains when the dish is not in the cart", async () => {
    const user = await evalSession(api);
    await user.post("/api/cart/items", { dish_id: "D0001" });
    const res = await user.patch("/api/cart/items/D0002", { quantity: 2 });
    expect(res.status).toBe(404);
    const { error } = await res.json();
    expect(error.code).toBe("ITEM_NOT_IN_CART");
    expect(error.details.cart_dish_ids).toEqual(["D0001"]);
  });

  it("empties the cart", async () => {
    const user = await evalSession(api);
    await user.post("/api/cart/items", { dish_id: "D0001", quantity: 3 });
    expect((await (await user.del("/api/cart")).json()).cart.is_empty).toBe(true);
    const cart = await (await user.get("/api/cart")).json();
    expect(() => CartSchema.strict().parse(cart)).not.toThrow();
    expect(cart.is_empty).toBe(true);
  });
});

describe("money notices", () => {
  it("flags a cart that goes over the default budget", async () => {
    const user = await evalSession(api, { budget: 500 });
    const body = await (await user.post("/api/cart/items", { dish_id: "D0001", quantity: 2 })).json();
    expect(body.cart.budget).toEqual({ limit: 500, source: "profile", within_budget: false, over_by: 186 });
    expect(body.cart.needs_second_confirmation).toBe(true);
    expect(body.cart.notices.map((n: { code: string }) => n.code)).toEqual(["OVER_BUDGET"]);
  });

  it("flags a cart above ₹2,000", async () => {
    const user = await evalSession(api);
    const body = await (await user.post("/api/cart/items", { dish_id: "D0001", quantity: 6 })).json();
    expect(body.cart.total).toBe(2058);
    expect(body.cart.needs_second_confirmation).toBe(true);
    expect(body.cart.notices.map((n: { code: string }) => n.code)).toEqual(["HIGH_VALUE"]);
  });
});

describe("isolation and concurrency", () => {
  it("gives every user their own cart", async () => {
    const a = await evalSession(api);
    const b = await evalSession(api);
    await a.post("/api/cart/items", { dish_id: "D0001", quantity: 2 });
    await b.post("/api/cart/items", { dish_id: "D0153" });
    expect((await (await a.get("/api/cart")).json()).items.map((i: { dish_id: string }) => i.dish_id)).toEqual([
      "D0001",
    ]);
    expect((await (await b.get("/api/cart")).json()).items.map((i: { dish_id: string }) => i.dish_id)).toEqual([
      "D0153",
    ]);
    await a.del("/api/cart");
    expect((await (await b.get("/api/cart")).json()).item_count).toBe(1);
  });

  it("does not lose an add when two arrive at once", async () => {
    const user = await evalSession(api);
    await Promise.all(Array.from({ length: 5 }, () => user.post("/api/cart/items", { dish_id: "D0001" })));
    expect((await (await user.get("/api/cart")).json()).items[0].quantity).toBe(5);
  });

  it("re-judges the cart when the profile changes after a dish was added", async () => {
    const user = await evalSession(api, { diet: "nonveg" });
    await user.post("/api/cart/items", { dish_id: "D0002" }); // chicken
    await user.patch("/api/me", { diet: "veg" });
    const cart = await (await user.get("/api/cart")).json();
    expect(cart.items[0]).toMatchObject({ safe_for_you: false });
    expect(cart.notices.map((n: { code: string }) => n.code)).toContain("BLOCKED_ITEM");
  });
});
