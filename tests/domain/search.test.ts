import { beforeAll, describe, expect, it } from "vitest";
import { CITY_CENTRES, checkDish, searchCatalogue, type Catalogue, type SearchParams, type Viewer } from "@/domain";
import { datasetCatalogue, viewer } from "../helpers/catalogue";

let catalogue: Catalogue;
beforeAll(async () => {
  catalogue = await datasetCatalogue();
});

const search = (v: Viewer, params: SearchParams = {}) => searchCatalogue(catalogue, v, params);
const allDishes = (r: ReturnType<typeof search>) => r.restaurants.flatMap((h) => h.dishes);
const big = { limit: 25, dishesPerRestaurant: 25 };

describe("safe by default", () => {
  it("never returns a dish that breaks the viewer's diet or allergens, for any profile and any query", () => {
    const profiles = [
      viewer("Bengaluru", "veg", ["peanut"]),
      viewer("Mumbai", "jain", ["gluten"]),
      viewer("Delhi", "eggetarian", ["dairy", "soy"]),
      viewer("Chennai", "nonveg", ["shellfish", "egg"]),
      viewer("Pune", "veg", ["tree_nut"]),
    ];
    const queries = [undefined, "biryani", "dessert", "chinese", "paneer", "chicken", "spicy", "rice", "prawn curry"];
    for (const v of profiles) {
      for (const query of queries) {
        const r = search(v, { query, ...big });
        for (const j of [...allDishes(r), ...r.alternatives]) {
          expect(
            checkDish(j.dish, v.profile!).allowed,
            `${j.dish.name} for ${v.profile!.diet}/${v.profile!.allergens} on "${query}"`,
          ).toBe(true);
        }
      }
    }
  });

  it("stays in the viewer's city", () => {
    const r = search(viewer("Pune"), big);
    expect(r.restaurants.length).toBeGreaterThan(10);
    expect(r.restaurants.every((h) => h.restaurant.city === "Pune")).toBe(true);
  });

  it("leaves closed restaurants out of ordinary results", () => {
    const r = search(viewer("Bengaluru"), big);
    expect(r.restaurants.some((h) => ["R013", "R091"].includes(h.restaurant.id))).toBe(false);
    expect(r.restaurants.every((h) => h.acceptingOrders)).toBe(true);
  });

  it("uses the profile budget as a price ceiling unless told otherwise", () => {
    const capped = search(viewer("Mumbai", "nonveg", [], 250), big);
    expect(capped.filters).toMatchObject({ maxPrice: 250, maxPriceSource: "profile_budget" });
    expect(allDishes(capped).every((j) => j.dish.price <= 250)).toBe(true);

    const open = search(viewer("Mumbai", "nonveg", [], 250), { ignoreBudget: true, ...big });
    expect(open.filters.maxPrice).toBeNull();
    expect(allDishes(open).some((j) => j.dish.price > 250)).toBe(true);
  });

  it("lets a search tighten the diet but never loosen it", () => {
    const tightened = search(viewer("Mumbai", "nonveg"), { diet: "jain", ...big });
    expect(allDishes(tightened).every((j) => j.dish.jainFriendly && j.dish.vegType === "veg")).toBe(true);

    const loosened = search(viewer("Mumbai", "veg"), { diet: "nonveg", ...big });
    expect(loosened.filters.diet).toBe("veg");
    expect(allDishes(loosened).every((j) => j.dish.vegType === "veg")).toBe(true);
  });

  it("can show unsafe dishes when asked, clearly flagged", () => {
    const r = search(viewer("Chennai", "nonveg", ["shellfish"]), { query: "prawn curry", includeUnsafe: true, ...big });
    expect(allDishes(r).length).toBeGreaterThan(0);
    expect(allDishes(r).every((j) => !j.verdict.allowed)).toBe(true);
  });
});

describe("filters", () => {
  const v = viewer("Bengaluru");

  it("cuisine", () => {
    const r = search(v, { cuisine: "chinese", ...big });
    expect(r.restaurants.length).toBe(3);
    expect(r.restaurants.every((h) => h.restaurant.cuisine === "Chinese")).toBe(true);
  });

  it("veg only", () => {
    expect(allDishes(search(v, { vegOnly: true, ...big })).every((j) => j.dish.vegType === "veg")).toBe(true);
  });

  it("max price", () => {
    const r = search(v, { maxPrice: 150, ...big });
    expect(allDishes(r).length).toBeGreaterThan(0);
    expect(allDishes(r).every((j) => j.dish.price <= 150)).toBe(true);
  });

  it("minimum restaurant rating", () => {
    const r = search(v, { minRating: 4.5, ...big });
    expect(r.restaurants.length).toBeGreaterThan(0);
    expect(r.restaurants.every((h) => h.restaurant.rating >= 4.5)).toBe(true);
  });

  it("delivery ETA = prep + distance-based travel", () => {
    const r = search(v, { maxEtaMinutes: 30, ...big });
    expect(allDishes(r).length).toBeGreaterThan(0);
    for (const h of r.restaurants) {
      for (const j of h.dishes) {
        expect(j.etaMinutes).toBe(j.dish.prepMinutes + h.travelMinutes);
        expect(j.etaMinutes).toBeLessThanOrEqual(30);
      }
    }
  });

  it("measures travel from the viewer's own address, not the city centre", () => {
    const centre = search(v, { query: "R001" }).restaurants[0]!;
    const nextDoor: Viewer = { ...v, home: { city: "Bengaluru", point: { lat: 13.04221, lng: 77.61355 } } }; // R001's doorstep
    const near = search(nextDoor, { query: "R001" }).restaurants[0]!;
    expect(centre.travelMinutes).toBe(27);
    expect(near.travelMinutes).toBe(3);
    expect(near.distanceKm).toBe(0);
  });

  it("spice range", () => {
    expect(allDishes(search(v, { minSpice: 4, ...big })).every((j) => j.dish.spiceLevel >= 4)).toBe(true);
    expect(allDishes(search(v, { maxSpice: 1, ...big })).every((j) => j.dish.spiceLevel <= 1)).toBe(true);
  });

  it("combines every filter at once", () => {
    const r = search(viewer("Bengaluru", "veg", ["peanut"]), { maxPrice: 300, maxEtaMinutes: 30, minSpice: 4, ...big });
    expect(r.totalDishes).toBe(4);
    for (const j of allDishes(r)) {
      expect(j.dish.vegType).toBe("veg");
      expect(j.dish.allergens).not.toContain("peanut");
      expect(j.dish.price).toBeLessThanOrEqual(300);
      expect(j.etaMinutes).toBeLessThanOrEqual(30);
      expect(j.dish.spiceLevel).toBeGreaterThanOrEqual(4);
    }
  });

  it("sorts by ETA, price and rating", () => {
    const eta = search(v, { sort: "eta", ...big }).restaurants.map((h) => h.fastestEtaMinutes!);
    expect([...eta].sort((a, b) => a - b)).toEqual(eta);
    const cheap = search(v, { sort: "price_low", ...big }).restaurants.map((h) => h.cheapestPrice!);
    expect([...cheap].sort((a, b) => a - b)).toEqual(cheap);
    const rated = search(v, big).restaurants.map((h) => h.restaurant.rating);
    expect([...rated].sort((a, b) => b - a)).toEqual(rated);
  });

  it("respects limits and reports the untrimmed totals", () => {
    const r = search(v, { limit: 2, dishesPerRestaurant: 1 });
    expect(r.restaurants).toHaveLength(2);
    expect(r.restaurants.every((h) => h.dishes.length === 1 && h.dishCount > 1)).toBe(true);
    expect(r.totalRestaurants).toBeGreaterThan(2);
  });
});

describe("reading the request", () => {
  it("finds dishes by name, needing every word", () => {
    const r = search(viewer("Mumbai"), { query: "chicken biryani", ...big });
    expect(r.interpretation).toMatchObject({ mode: "dish", dishTerms: ["chicken", "biryani"] });
    expect(allDishes(r).length).toBeGreaterThan(0);
    expect(allDishes(r).every((j) => /chicken biryani/i.test(j.dish.name))).toBe(true);
  });

  it("ignores filler and quantity words", () => {
    const a = search(viewer("Mumbai"), { query: "chicken biryani for two please", ...big });
    const b = search(viewer("Mumbai"), { query: "chicken biryani", ...big });
    expect(a.totalDishes).toBe(b.totalDishes);
  });

  it("handles plurals and typos", () => {
    const r = search(viewer("Hyderabad"), { query: "biriyanis", ...big });
    expect(r.interpretation.corrected).toEqual({ biriyani: "biryani" });
    expect(r.totalDishes).toBeGreaterThan(50);
    expect(search(viewer("Bengaluru"), { query: "panner", ...big }).interpretation.dishTerms).toEqual(["paneer"]);
  });

  it("maps cuisine words", () => {
    expect(search(viewer("Bengaluru"), { query: "something sweet" }).filters.cuisine).toBe("Desserts");
    expect(search(viewer("Bengaluru"), { query: "south indian food" }).filters.cuisine).toBe("South Indian");
    expect(search(viewer("Pune"), { query: "chinese" }).filters.cuisine).toBe("Chinese");
  });

  it("reads the whole first sample intent out of one sentence", () => {
    const r = search(viewer("Bengaluru", "nonveg"), {
      query: "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian",
      ...big,
    });
    expect(r.interpretation.fromText).toEqual({ maxEtaMinutes: 30, maxPrice: 300, minSpice: 3, diet: "veg" });
    expect(r.interpretation.avoidFromText).toEqual(["peanut"]);
    expect(r.totalDishes).toBe(8);
    for (const j of allDishes(r)) {
      expect(j.dish.vegType).toBe("veg");
      expect(j.dish.allergens).not.toContain("peanut");
      expect(j.dish.price).toBeLessThanOrEqual(300);
      expect(j.etaMinutes).toBeLessThanOrEqual(30);
      expect(j.dish.spiceLevel).toBeGreaterThanOrEqual(3);
    }
  });

  it('treats "no peanuts" as something to avoid, never as a request for peanut dishes', () => {
    const r = search(viewer("Bengaluru"), { query: "dessert, no peanuts", ...big });
    expect(r.interpretation.avoidFromText).toEqual(["peanut"]);
    expect(allDishes(r).length).toBeGreaterThan(0);
    expect(allDishes(r).some((j) => /peanut/i.test(j.dish.name))).toBe(false);
  });

  it("understands several ways of saying avoid", () => {
    const avoid = (q: string) => search(viewer("Mumbai"), { query: q }).interpretation.avoidFromText;
    expect(avoid("biryani without dairy")).toEqual(["dairy"]);
    expect(avoid("chinese food, I am allergic to soy")).toEqual(["soy"]);
    expect(avoid("gluten-free jain food")).toEqual(["gluten"]);
    expect(avoid("no peanuts and no dairy please")).toEqual(["peanut", "dairy"]);
    expect(avoid("allergic to egg, shellfish and tree nuts")).toEqual(["egg", "shellfish", "tree_nut"]);
    expect(avoid("no peanuts and biryani")).toEqual(["peanut"]);
  });

  it("says so when asked to avoid something it has no label for", () => {
    const r = search(viewer("Chennai", "veg"), { query: "thali without onion" });
    expect(r.interpretation.cannotCheck).toEqual(["onion"]);
    expect(r.interpretation.dishTerms).toEqual(["thali"]);
    expect(r.notes.join(" ")).toMatch(/Cannot check dishes for "onion"/);
  });

  it("an explicit parameter beats what the text says", () => {
    const r = search(viewer("Bengaluru"), { query: "spicy food under 300", maxPrice: 150, minSpice: 5 });
    expect(r.filters).toMatchObject({ maxPrice: 150, maxPriceSource: "request", minSpice: 5 });
  });

  it("reads mild, very spicy and cheap", () => {
    expect(search(viewer("Pune"), { query: "something not spicy" }).filters.maxSpice).toBe(2);
    expect(search(viewer("Pune"), { query: "very spicy noodles" }).filters.minSpice).toBe(4);
    expect(search(viewer("Pune"), { query: "cheap snacks" }).filters.sort).toBe("price_low");
  });
});

describe("restaurant names", () => {
  it("finds an exact name and an id", () => {
    for (const query of ["Dosa Junction 7", "dosa junction 7", "R007", "r7"]) {
      const r = search(viewer("Bengaluru"), { query });
      expect(r.restaurants.map((h) => [h.restaurant.id, h.match])).toEqual([["R007", "exact_name"]]);
    }
  });

  it('resolves the near-miss in sample intent 6 ("Spice House 7") and asks to confirm', () => {
    const r = search(viewer("Bengaluru", "nonveg", ["peanut"]), { query: "Spice House 7" });
    expect(r.restaurants.map((h) => [h.restaurant.id, h.match])).toEqual([["R007", "close_name"]]);
    expect(r.notes.join(" ")).toMatch(
      /No restaurant here is named exactly "Spice House 7".*Dosa Junction 7 \(R007\).*Confirm with the user/,
    );
    // and still only safe dishes
    expect(allDishes(r).every((j) => !j.dish.allergens.includes("peanut"))).toBe(true);
  });

  it("does not infer cuisine from a restaurant's name", () => {
    const r = search(viewer("Bengaluru"), { query: "Dosa Junction 7", dishesPerRestaurant: 25 });
    expect(r.restaurants[0]!.restaurant.cuisine).toBe("Desserts");
    expect(allDishes(r).some((j) => /dosa/i.test(j.dish.name))).toBe(false);
  });

  it("shows a closed restaurant asked for by name, marked closed, with alternatives", () => {
    const r = search(viewer("Bengaluru"), { query: "Spice Junction 13" });
    expect(r.restaurants[0]).toMatchObject({ acceptingOrders: false, match: "exact_name" });
    expect(r.notes.join(" ")).toContain("Spice Junction 13 (R013) is closed");
    expect(r.alternatives.length).toBeGreaterThan(0);
    expect(r.alternatives.every((j) => j.restaurant.isOpen)).toBe(true);
  });

  it("tells a dish that contains a restaurant word from a restaurant name", () => {
    expect(search(viewer("Pune", "veg"), { query: "dal tadka" }).interpretation).toMatchObject({
      mode: "dish",
      dishTerms: ["dal"],
    });
    expect(search(viewer("Chennai"), { query: "masala dosa" }).interpretation.mode).toBe("dish");
    expect(search(viewer("Mumbai"), { query: "Dosa Express" }).interpretation.mode).toBe("name");
  });

  it("says where a restaurant is when it is in another city", () => {
    const r = search(viewer("Bengaluru"), { query: "Spice House 64" });
    expect(r.restaurants).toHaveLength(0);
    expect(r.empty!.availableIn).toEqual(["Hyderabad"]);
  });
});

describe("never a silent empty list", () => {
  it("explains a dish that the city simply does not have (sample intent 5)", () => {
    const r = search(viewer("Pune", "veg", [], 400), { query: "paneer biryani" });
    expect(r.restaurants).toHaveLength(0);
    expect(r.empty).toMatchObject({ matchedBeforeFilters: 0, availableIn: ["Mumbai", "Hyderabad", "Chennai"] });
    expect(r.notes.join(" ")).toMatch(/Nothing matching "paneer biryani" is available in Pune/);
    // the nearest things: other paneer dishes, in Pune, within budget
    expect(r.alternatives.length).toBeGreaterThan(0);
    expect(
      r.alternatives.every((j) => /paneer/i.test(j.dish.name) && j.restaurant.city === "Pune" && j.dish.price <= 400),
    ).toBe(true);
  });

  it("explains a request every match of which is ruled out by an allergy (Chinese + soy)", () => {
    const r = search(viewer("Pune", "veg", ["soy"]), { query: "chinese food" });
    expect(r.restaurants).toHaveLength(0);
    expect(r.empty!.matchedBeforeFilters).toBe(125);
    expect(r.empty!.blockedByProfile).toMatchObject({ count: 125, allergens: { soy: 125 } });
    expect(r.notes.join(" ")).toMatch(/All 125 dishes .* contain soy/);
    expect(r.alternatives.every((j) => !j.dish.allergens.includes("soy"))).toBe(true);
  });

  it("suggests the same kind of food when the exact dish is blocked", () => {
    const prawn = search(viewer("Chennai", "nonveg", ["shellfish"]), { query: "prawn curry" });
    expect(prawn.alternatives.every((j) => j.restaurant.cuisine === "Seafood")).toBe(true);
    const egg = search(viewer("Chennai", "nonveg", ["egg"]), { query: "egg fried rice" });
    expect(egg.alternatives[0]!.dish.name).toMatch(/Schezwan Fried Rice/);
  });

  it("says which single filter is in the way", () => {
    const r = search(viewer("Chennai", "veg"), { query: "masala dosa", maxEtaMinutes: 15 });
    expect(r.restaurants).toHaveLength(0);
    const relax = r.empty!.relaxations.find((x) => x.filter === "max_eta_minutes");
    expect(relax).toMatchObject({ current: 15 });
    expect(relax!.wouldMatch).toBeGreaterThan(0);
    expect(r.notes.join(" ")).toMatch(/without the delivery-time limit/);
  });

  it("matches nothing for a short request Twiggy has never heard of, instead of showing everything", () => {
    for (const query of ["pizza", "ice cream", "sushi"]) {
      const r = search(viewer("Pune", "veg"), { query });
      expect(r.restaurants, query).toHaveLength(0);
      expect(r.notes.join(" ")).toMatch(/Nothing on Twiggy matches/);
      expect(r.alternatives.length).toBeGreaterThan(0);
    }
  });

  it("in a longer sentence, ignores the unknown word but says so", () => {
    const r = search(viewer("Bengaluru"), { query: "get me 2 butter chicken and naan, not spicy" });
    expect(r.interpretation.dishTerms).toEqual(["butter", "chicken"]);
    expect(r.notes.join(" ")).toMatch(/no restaurant, cuisine or dish called "naan"/);
    expect(allDishes(r).every((j) => j.dish.spiceLevel <= 2)).toBe(true);
  });

  it("browsing with nothing to go on returns plenty (the agent, not the search, must ask what they want)", () => {
    const r = search(viewer("Delhi", "veg"), { query: "something nice" });
    expect(r.interpretation.mode).toBe("browse");
    expect(r.totalRestaurants).toBeGreaterThan(10);
  });
});

describe("viewers without an address", () => {
  const nobody: Viewer = { profile: null, home: null, budget: null };

  it("sees every city, with ETAs measured to each city's centre", () => {
    const r = search(nobody, { query: "biryani", ...big });
    expect(new Set(r.restaurants.map((h) => h.restaurant.city)).size).toBeGreaterThan(1);
    expect(r.filters.etaBasis).toBe("city_centre");
    expect(r.notes.join(" ")).toMatch(/No delivery address on file/);
  });

  it("can browse one city by naming it", () => {
    const r = search(nobody, { city: "Pune", ...big });
    expect(r.restaurants.every((h) => h.restaurant.city === "Pune")).toBe(true);
    const h = r.restaurants[0]!;
    expect(h.dishes[0]!.etaMinutes).toBeGreaterThan(h.dishes[0]!.dish.prepMinutes);
  });

  it("warns when browsing a city other than home", () => {
    const r = search(viewer("Bengaluru"), { city: "Mumbai" });
    expect(r.restaurants.every((h) => !h.deliverable)).toBe(true);
    expect(r.notes.join(" ")).toMatch(/cannot deliver to you/);
    void CITY_CENTRES;
  });
});
