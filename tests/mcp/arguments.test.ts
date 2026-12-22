import { describe, expect, it } from "vitest";
import { normalizeToolArguments } from "@/mcp/arguments";

describe("normalizeToolArguments", () => {
  it("leaves canonical arguments alone", () => {
    expect(normalizeToolArguments("add_to_cart", { dish_id: "D0001", quantity: 2 })).toEqual({
      dish_id: "D0001",
      quantity: 2,
    });
  });

  it("accepts camelCase and kebab-case", () => {
    expect(normalizeToolArguments("add_to_cart", { dishId: "D0001", replaceCart: true })).toEqual({
      dish_id: "D0001",
      replace_cart: true,
    });
    expect(
      normalizeToolArguments("search_restaurants", { maxPrice: 300, "max-eta-minutes": 30, vegOnly: true }),
    ).toEqual({
      max_price: 300,
      max_eta_minutes: 30,
      veg_only: true,
    });
  });

  it("maps common aliases", () => {
    expect(normalizeToolArguments("add_to_cart", { item_id: "D0001", qty: 3 })).toEqual({
      dish_id: "D0001",
      quantity: 3,
    });
    expect(normalizeToolArguments("place_order", { confirmationId: "cnf_x" })).toEqual({ confirmation_id: "cnf_x" });
    expect(normalizeToolArguments("search_restaurants", { q: "biryani", vegetarian: true })).toEqual({
      query: "biryani",
      veg_only: true,
    });
  });

  it("reads a bare id according to the tool", () => {
    expect(normalizeToolArguments("get_menu", { id: "R001" })).toEqual({ restaurant_id: "R001" });
    expect(normalizeToolArguments("add_to_cart", { id: "D0001" })).toEqual({ dish_id: "D0001" });
    expect(normalizeToolArguments("track_order", { id: "ord_1" })).toEqual({ order_id: "ord_1" });
    expect(normalizeToolArguments("cancel_order", { orderId: "ord_1" })).toEqual({ order_id: "ord_1" });
    expect(normalizeToolArguments("view_cart", { id: "x" })).toEqual({ id: "x" });
  });

  it("reads budget as a price ceiling in search and as an order total in preview", () => {
    expect(normalizeToolArguments("search_restaurants", { budget: 300 })).toEqual({ max_price: 300 });
    expect(normalizeToolArguments("preview_order", { budget: 300 })).toEqual({ max_total: 300 });
  });

  it("never lets an alias displace the real parameter", () => {
    expect(normalizeToolArguments("add_to_cart", { id: "D9999", dish_id: "D0001" })).toEqual({ dish_id: "D0001" });
    expect(normalizeToolArguments("add_to_cart", { dishId: "D9999", dish_id: "D0001" })).toEqual({ dish_id: "D0001" });
  });

  it("converts types a sloppy client got wrong", () => {
    expect(normalizeToolArguments("add_to_cart", { dish_id: 1, quantity: "2" })).toEqual({ dish_id: "1", quantity: 2 });
    expect(
      normalizeToolArguments("search_restaurants", { veg_only: "true", ignore_budget: "no", max_price: "300" }),
    ).toEqual({
      veg_only: true,
      ignore_budget: false,
      max_price: 300,
    });
    expect(normalizeToolArguments("search_restaurants", { exclude_allergens: "peanut, dairy" })).toEqual({
      exclude_allergens: ["peanut", "dairy"],
    });
  });

  it("treats null as not given, and junk as no arguments", () => {
    expect(normalizeToolArguments("track_order", { order_id: null })).toEqual({});
    expect(normalizeToolArguments("view_cart", null)).toEqual({});
    expect(normalizeToolArguments("view_cart", "nonsense")).toEqual({});
    expect(normalizeToolArguments("view_cart", [1, 2])).toEqual({});
  });

  it("does not turn a non-numeric string into a number", () => {
    expect(normalizeToolArguments("add_to_cart", { dish_id: "D0001", quantity: "two" })).toEqual({
      dish_id: "D0001",
      quantity: "two",
    });
  });

  it("keeps the memory tools' own parameter names: a restaurant name is not a restaurant id, a note is not a query", () => {
    expect(normalizeToolArguments("reorder", { restaurant: "Chaat Hub" })).toEqual({ restaurant: "Chaat Hub" });
    expect(normalizeToolArguments("reorder", { restaurantName: "Chaat Hub", orderId: "ord_1" })).toEqual({
      restaurant: "Chaat Hub",
      order_id: "ord_1",
    });
    expect(normalizeToolArguments("reorder", { id: "ord_1" })).toEqual({ order_id: "ord_1" });
    expect(normalizeToolArguments("remember_preference", { text: "extra spicy", type: "like" })).toEqual({
      text: "extra spicy",
      kind: "like",
    });
    expect(normalizeToolArguments("remember_preference", { preference: "no paneer" })).toEqual({ text: "no paneer" });
    expect(normalizeToolArguments("forget_preference", { preference_id: "prf_1" })).toEqual({ id: "prf_1" });
  });
});
