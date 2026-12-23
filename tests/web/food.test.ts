import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { baseDishName, platingFor, platingForCuisine, SPREAD } from "@/web/lib/food";

/** Every dish gets a drawing: the mapping from a dish's name to its illustration. */

const dishes = JSON.parse(readFileSync("data/dishes.json", "utf8")) as Array<{ name: string }>;
const restaurants = JSON.parse(readFileSync("data/restaurants.json", "utf8")) as Array<{ cuisine: string }>;

describe("which drawing a dish gets", () => {
  it("drops the size from a name", () => {
    expect(baseDishName("Masala Dosa (Large)")).toBe("Masala Dosa");
    expect(baseDishName("Veg Thali (Coastal) (Combo)")).toBe("Veg Thali (Coastal)");
    expect(baseDishName("  Rasmalai  ")).toBe("Rasmalai");
  });

  it("has a drawing of its own for every dish in the dataset, in every size", () => {
    const undrawn = [...new Set(dishes.map((d) => d.name))].filter((name) => platingFor(name).art === "cloche");
    expect(undrawn).toEqual([]);
  });

  it("gives every size of a dish the same drawing", () => {
    expect(platingFor("Butter Chicken (Special)")).toEqual(platingFor("Butter Chicken"));
    expect(platingFor("Veg Thali (Coastal) (Large)")).toEqual(platingFor("Veg Thali (Coastal)"));
  });

  it("tells dishes of one family apart", () => {
    expect(platingFor("Egg Biryani")).toEqual({ art: "biryani", variant: "egg", base: "plate" });
    expect(platingFor("Mutton Biryani").variant).toBe("mutton");
    expect(platingFor("Dal Makhani").variant).toBe("dal");
    expect(platingFor("Mysore Masala Dosa")).toEqual({ art: "dosa", variant: "mysore", base: "leaf" });
  });

  it("serves the south on a banana leaf", () => {
    for (const name of ["Masala Dosa", "Idli Sambar", "Medu Vada", "Rava Upma", "Lemon Rice"])
      expect(platingFor(name).base).toBe("leaf");
    expect(platingFor("Paneer Butter Masala").base).toBe("plate");
  });

  it("guesses from a word in a name it has never seen, whatever the capitals", () => {
    expect(platingFor("Kashmiri Pulao").art).toBe("biryani");
    expect(platingFor("ONION UTTAPAM").art).toBe("dosa");
    expect(platingFor("Garlic Naan").art).toBe("paratha");
    expect(platingFor("Mango Kulfi").art).toBe("custard");
    expect(platingFor("Vada Pav Deluxe").art).toBe("vadapav");
  });

  it("falls back on the kitchen's cuisine, and then on a covered plate", () => {
    expect(platingFor("Chef's Surprise", "Seafood").art).toBe("fish");
    expect(platingFor("Chef's Surprise", "Martian").art).toBe("cloche");
    expect(platingFor("Chef's Surprise").art).toBe("cloche");
    expect(platingFor("").art).toBe("cloche");
  });

  it("knows every cuisine in the dataset", () => {
    for (const cuisine of new Set(restaurants.map((r) => r.cuisine))) expect(platingForCuisine(cuisine)).not.toBeNull();
    expect(platingForCuisine(undefined)).toBeNull();
  });

  it("shows only real dishes, each once, in the landing page's spread", () => {
    const real = new Set(dishes.map((d) => baseDishName(d.name)));
    expect(SPREAD.filter((name) => !real.has(name))).toEqual([]);
    expect(new Set(SPREAD).size).toBe(SPREAD.length);
  });
});
