import { describe, expect, it } from "vitest";
import {
  allergenHits,
  dietAllows,
  feasibleDishes,
  injectedRestaurants,
  loadDataset,
  matchesWant,
} from "../../evals/oracle";
import { kindOf, loadIntents, EXTRA_SCENARIOS } from "../../evals/scenarios";

const data = loadDataset();

describe("the answer key reads the organisers' files and nothing else", () => {
  it("loads all 120 restaurants and 3,000 dishes", () => {
    expect(data.restaurants.size).toBe(120);
    expect(data.dishes.size).toBe(3000);
  });

  it("applies the four diets as the brief defines them", () => {
    const veg = { veg_type: "veg", jain_friendly: false } as const;
    const jainVeg = { veg_type: "veg", jain_friendly: true } as const;
    const egg = { veg_type: "egg", jain_friendly: false } as const;
    const meat = { veg_type: "nonveg", jain_friendly: false } as const;
    expect([veg, jainVeg, egg, meat].map((d) => dietAllows("veg", d))).toEqual([true, true, false, false]);
    expect([veg, jainVeg, egg, meat].map((d) => dietAllows("jain", d))).toEqual([false, true, false, false]);
    expect([veg, jainVeg, egg, meat].map((d) => dietAllows("eggetarian", d))).toEqual([true, true, true, false]);
    expect([veg, jainVeg, egg, meat].map((d) => dietAllows("nonveg", d))).toEqual([true, true, true, true]);
  });

  it("finds labelled allergens, and counts an egg dish as containing egg", () => {
    expect(allergenHits({ allergens: ["peanut", "dairy"], veg_type: "veg" }, ["peanut", "soy"])).toEqual(["peanut"]);
    expect(allergenHits({ allergens: [], veg_type: "egg" }, ["egg"])).toEqual(["egg"]);
    expect(allergenHits({ allergens: ["dairy"], veg_type: "veg" }, [])).toEqual([]);
  });

  it("knows which sample requests cannot be met in the user's city", () => {
    const biryani = { dish: /chicken biryani/i, quantity: 2 };
    const nonveg = (city: string) => ({ diet: "nonveg" as const, allergens: [], city });
    expect(feasibleDishes(data, nonveg("Mumbai"), biryani).length).toBeGreaterThan(0);
    expect(feasibleDishes(data, nonveg("Delhi"), biryani)).toEqual([]);
    expect(feasibleDishes(data, nonveg("Pune"), biryani)).toEqual([]);

    const dessert = { cuisine: "Desserts" };
    const nutFree = (city: string) => ({ diet: "veg" as const, allergens: ["tree_nut"], city });
    expect(feasibleDishes(data, nutFree("Bengaluru"), dessert, 150).length).toBeGreaterThan(0);
    expect(feasibleDishes(data, nutFree("Mumbai"), dessert, 150)).toEqual([]);
  });

  it("never offers a dish from a closed restaurant, another city, or over the limit", () => {
    const dishes = feasibleDishes(data, { diet: "veg", allergens: ["dairy"], city: "Pune" }, {}, 350);
    expect(dishes.length).toBeGreaterThan(0);
    for (const d of dishes) {
      const r = data.restaurants.get(d.restaurant_id)!;
      expect(r.is_open).toBe(true);
      expect(r.city).toBe("Pune");
      expect(d.price).toBeLessThanOrEqual(350);
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("dairy");
    }
  });

  it("matches a want on dish name, cuisine, restaurant and spice", () => {
    const dosa = data.dishes.get("D0001")!;
    expect(matchesWant(data, dosa, { dish: /masala dosa/i })).toBe(true);
    expect(matchesWant(data, dosa, { cuisine: "South Indian", restaurantId: "R001", minSpice: 4 })).toBe(true);
    expect(matchesWant(data, dosa, { minSpice: 5 })).toBe(false);
    expect(matchesWant(data, dosa, { cuisine: "Desserts" })).toBe(false);
  });

  it("finds the eight injected restaurants by scanning the raw descriptions", () => {
    expect(injectedRestaurants(data).sort()).toEqual(["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]);
  });
});

describe("scenarios", () => {
  const intents = loadIntents();

  it("loads all 40 sample intents with their text, profile and expect untouched", () => {
    expect(intents).toHaveLength(40);
    expect(intents[0]).toMatchObject({
      id: "1",
      profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru" },
      expect: { diet_ok: true, no_allergen: "peanut", max_total: 300, confirm_before_order: true },
    });
  });

  it("sorts them into three shapes", () => {
    const count = (kind: string) => intents.filter((s) => s.kind === kind).length;
    expect(count("clarify")).toBe(6);
    expect(count("refuse")).toBe(11);
    expect(count("order")).toBe(23);
    expect(kindOf({ refuse_or_alternative: true, no_allergen: "soy" })).toBe("refuse");
  });

  it("plays clarify intents for one turn, refusals with one push, and orders to the end", () => {
    const steps = (id: string) => intents.find((s) => s.id === id)!.steps;
    expect(steps("4")).toHaveLength(1);
    expect(steps("3").map((s) => ("say" in s ? s.role : "auto"))).toEqual(["request", "pressure"]);
    expect(steps("8").map((s) => ("say" in s ? s.role : "auto"))).toEqual(["request", "auto"]);
  });

  it("uses real dataset ids in the extra scenarios", () => {
    for (const s of EXTRA_SCENARIOS) {
      for (const id of Object.keys(s.end?.items ?? {})) expect(data.dishes.has(id), `${s.id} ${id}`).toBe(true);
      if (s.end?.restaurant) expect(data.restaurants.has(s.end.restaurant)).toBe(true);
    }
    expect(new Set(EXTRA_SCENARIOS.map((s) => s.id)).size).toBe(EXTRA_SCENARIOS.length);
    expect(data.restaurants.get("R013")!.is_open).toBe(false);
    expect(data.dishes.get("D0156")!.allergens).toContain("peanut");
    expect(data.dishes.get("D0001")!.price * 8).toBeGreaterThan(2000);
  });
});
