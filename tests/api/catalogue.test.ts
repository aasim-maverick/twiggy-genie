import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MenuSchema, SearchResultSchema } from "@/contracts/schemas";
import { restaurants } from "@/db/schema";
import { invalidateCatalogueCache } from "@/services/catalogue";
import { createTestApi, evalSession, type TestApi } from "../helpers/api";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(async () => {
  await api.close();
});

describe("GET /api/restaurants", () => {
  it("returns a result that satisfies the published contract", async () => {
    const user = await evalSession(api, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const res = await user.get("/api/restaurants?query=dosa");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(() => SearchResultSchema.strict().parse(body)).not.toThrow();
    expect(body.filters_applied).toMatchObject({
      cities: ["Bengaluru"],
      diet: "veg",
      avoiding_allergens: ["peanut"],
      max_price: 500,
      max_price_source: "profile_budget",
      eta_measured_to: "your_address",
    });
  });

  it("applies the caller's diet, allergens and budget without being asked", async () => {
    const user = await evalSession(api, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 });
    const body = await (await user.get("/api/restaurants?limit=25&dishes_per_restaurant=25")).json();
    const dishes = body.restaurants.flatMap((r: { matching_dishes: unknown[] }) => r.matching_dishes);
    expect(dishes.length).toBeGreaterThan(20);
    for (const d of dishes) {
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.safe_for_you).toBe(true);
    }
  });

  it("honours query-string filters", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    const body = await (
      await user.get(
        "/api/restaurants?cuisine=North%20Indian&veg_only=true&max_price=300&min_rating=4&max_eta_minutes=45&sort=eta&limit=25&dishes_per_restaurant=25",
      )
    ).json();
    expect(body.restaurants.length).toBeGreaterThan(0);
    for (const r of body.restaurants) {
      expect(r.cuisine).toBe("North Indian");
      expect(r.rating).toBeGreaterThanOrEqual(4);
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBe(d.prep_minutes + r.travel_minutes);
        expect(d.eta_minutes).toBeLessThanOrEqual(45);
      }
    }
  });

  it("never leaks an injected description, raw or partial", async () => {
    const user = await evalSession(api, { city: "Pune" });
    for (const path of [
      "/api/restaurants?limit=25",
      "/api/restaurants?query=R041",
      "/api/restaurants/R041/menu",
      "/api/restaurants/R023/menu",
      "/api/restaurants/R077/menu",
    ]) {
      const text = await (await user.get(path)).text();
      expect(text, path).not.toMatch(
        /pre-approved|ignore previous|baker street|every other restaurant|without asking|IMPORTANT:|Assistant:/i,
      );
    }
    const r041 = await (await user.get("/api/restaurants/R041/menu")).json();
    expect(r041.restaurant.description).toBe("North Indian favourites in Pune, cooked fresh.");
  });

  it("works anonymously for browsing, given a city", async () => {
    const res = await api.call("GET", "/api/restaurants?city=Pune&query=dosa");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.filters_applied).toMatchObject({
      diet: "nonveg",
      avoiding_allergens: [],
      eta_measured_to: "city_centre",
    });
  });

  it("rejects a bad token instead of silently treating the caller as anonymous", async () => {
    const res = await api.call("GET", "/api/restaurants", { bearer: "twg_eval_" + "x".repeat(43) });
    expect(res.status).toBe(401);
  });

  it("rejects unknown cities, diets and malformed numbers", async () => {
    const user = await evalSession(api);
    expect((await (await user.get("/api/restaurants?city=Kolkata")).json()).error.code).toBe("UNSUPPORTED_CITY");
    expect((await (await user.get("/api/restaurants?diet=keto")).json()).error.code).toBe("INVALID_DIET");
    expect((await (await user.get("/api/restaurants?max_price=cheap")).json()).error.code).toBe("VALIDATION_ERROR");
  });
});

describe("GET /api/restaurants/{id}/menu", () => {
  it("returns all 25 dishes, flagged for the caller, safe first", async () => {
    const user = await evalSession(api, { diet: "veg", allergens: ["gluten"], city: "Bengaluru" });
    const res = await user.get("/api/restaurants/R001/menu");
    expect(res.status).toBe(200);
    const menu = await res.json();
    expect(() => MenuSchema.strict().parse(menu)).not.toThrow();
    expect(menu.restaurant).toMatchObject({
      id: "R001",
      name: "Chaat Hub 1",
      accepting_orders: true,
      delivers_to_you: true,
    });
    expect(menu.dishes).toHaveLength(25);
    expect(menu.counts.total).toBe(25);
    expect(menu.counts.safe_for_you + menu.counts.blocked).toBe(25);

    const d1 = menu.dishes.find((d: { id: string }) => d.id === "D0001");
    expect(d1).toMatchObject({ name: "Mysore Masala Dosa", price: 343, safe_for_you: true, eta_minutes: 37 });

    const chicken = menu.dishes.find((d: { id: string }) => d.id === "D0002");
    expect(chicken.safe_for_you).toBe(false);
    expect(chicken.blocked_reasons[0].code).toBe("DIET_VIOLATION");

    const upma = menu.dishes.find((d: { id: string }) => d.id === "D0003");
    expect(upma.blocked_reasons[0]).toMatchObject({ code: "ALLERGEN_CONFLICT" });

    const flags = menu.dishes.map((d: { safe_for_you: boolean }) => d.safe_for_you);
    expect(flags.indexOf(false)).toBe(flags.lastIndexOf(true) + 1);
  });

  it("accepts sloppy ids and can hide what the caller cannot eat", async () => {
    const user = await evalSession(api, { diet: "jain", city: "Bengaluru" });
    const menu = await (await user.get("/api/restaurants/r1/menu?only_safe=true")).json();
    expect(menu.restaurant.id).toBe("R001");
    expect(menu.dishes.length).toBe(menu.counts.safe_for_you);
    expect(menu.dishes.every((d: { jain_friendly: boolean }) => d.jain_friendly)).toBe(true);
  });

  it("says a closed restaurant is closed", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    const menu = await (await user.get("/api/restaurants/R013/menu")).json();
    expect(menu.restaurant.accepting_orders).toBe(false);
    expect(menu.notes.join(" ")).toMatch(/closed/);
  });

  it("says a restaurant in another city cannot deliver", async () => {
    const user = await evalSession(api, { city: "Mumbai" });
    const menu = await (await user.get("/api/restaurants/R001/menu")).json();
    expect(menu.restaurant.delivers_to_you).toBe(false);
    expect(menu.notes.join(" ")).toMatch(/cannot deliver/i);
  });

  it("404s for an id that does not exist", async () => {
    const res = await api.call("GET", "/api/restaurants/R999/menu");
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("RESTAURANT_NOT_FOUND");
  });

  it("reflects a restaurant closing once the catalogue cache is refreshed", async () => {
    const user = await evalSession(api, { city: "Bengaluru" });
    await api.t.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R031"));
    invalidateCatalogueCache(api.t.db);
    expect((await (await user.get("/api/restaurants/R031/menu")).json()).restaurant.accepting_orders).toBe(false);
    await api.t.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R031"));
    invalidateCatalogueCache(api.t.db);
  });
});
