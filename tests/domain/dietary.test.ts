import { describe, expect, it } from "vitest";
import { checkDish, dietAllows, effectiveAllergens, normalizeAllergens, normalizeDiet, type DishFacts } from "@/domain";

const dish = (over: Partial<DishFacts> = {}): DishFacts => ({
  name: "Masala Dosa",
  vegType: "veg",
  jainFriendly: false,
  allergens: [],
  ...over,
});

describe("normalizeDiet", () => {
  it.each([
    ["veg", "veg"],
    ["Vegetarian", "veg"],
    ["JAIN", "jain"],
    ["eggetarian", "eggetarian"],
    ["nonveg", "nonveg"],
    ["non-veg", "nonveg"],
    ["Non Vegetarian", "nonveg"],
    ["non_veg", "nonveg"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeDiet(input)).toBe(expected);
  });

  it("returns null for things that are not a diet", () => {
    expect(normalizeDiet("keto")).toBeNull();
    expect(normalizeDiet(42)).toBeNull();
    expect(normalizeDiet(undefined)).toBeNull();
  });
});

describe("normalizeAllergens", () => {
  it("keeps canonical names and maps everyday words", () => {
    expect(normalizeAllergens(["peanut", "Tree Nut", "milk", "prawns"]).known).toEqual([
      "dairy",
      "peanut",
      "tree_nut",
      "shellfish",
    ]);
  });

  it("accepts every spelling of tree_nut", () => {
    for (const s of ["tree_nut", "tree-nut", "tree nuts", "TreeNut", "cashews"]) {
      expect(normalizeAllergens([s]).known).toEqual(["tree_nut"]);
    }
  });

  it('reads the ambiguous "nuts" as both peanuts and tree nuts', () => {
    expect(normalizeAllergens(["nuts"]).known).toEqual(["peanut", "tree_nut"]);
  });

  it("strips trailing 'allergy' and de-duplicates", () => {
    expect(normalizeAllergens(["peanut allergy", "peanuts", "PEANUT"]).known).toEqual(["peanut"]);
  });

  it("reports what it could not understand instead of dropping it", () => {
    expect(normalizeAllergens(["gluten", "mustard"])).toEqual({ known: ["gluten"], unknown: ["mustard"] });
  });

  it("copes with junk", () => {
    expect(normalizeAllergens(undefined)).toEqual({ known: [], unknown: [] });
    expect(normalizeAllergens(["", "  ", 7, null])).toEqual({ known: [], unknown: [] });
  });
});

describe("dietAllows", () => {
  it("non-veg eats everything", () => {
    expect(dietAllows("nonveg", "nonveg", false)).toBe(true);
    expect(dietAllows("nonveg", "egg", false)).toBe(true);
    expect(dietAllows("nonveg", "veg", false)).toBe(true);
  });

  it("eggetarian eats veg and egg but not meat", () => {
    expect(dietAllows("eggetarian", "veg", false)).toBe(true);
    expect(dietAllows("eggetarian", "egg", false)).toBe(true);
    expect(dietAllows("eggetarian", "nonveg", false)).toBe(false);
  });

  it("veg eats only veg", () => {
    expect(dietAllows("veg", "veg", false)).toBe(true);
    expect(dietAllows("veg", "egg", false)).toBe(false);
    expect(dietAllows("veg", "nonveg", false)).toBe(false);
  });

  it("jain needs veg AND jain-friendly", () => {
    expect(dietAllows("jain", "veg", true)).toBe(true);
    expect(dietAllows("jain", "veg", false)).toBe(false);
    // a mislabelled row must not get through
    expect(dietAllows("jain", "egg", true)).toBe(false);
    expect(dietAllows("jain", "nonveg", true)).toBe(false);
  });
});

describe("effectiveAllergens", () => {
  it("returns the declared allergens in canonical order", () => {
    expect(effectiveAllergens(dish({ allergens: ["soy", "dairy"] }))).toEqual(["dairy", "soy"]);
  });

  it("infers allergens a missing label would have hidden", () => {
    expect(effectiveAllergens(dish({ name: "Prawn Curry", vegType: "nonveg" }))).toEqual(["shellfish"]);
    expect(effectiveAllergens(dish({ name: "Peanut Chikki" }))).toEqual(["peanut"]);
    expect(effectiveAllergens(dish({ name: "Paneer Butter Masala" }))).toEqual(["dairy"]);
    expect(effectiveAllergens(dish({ name: "Egg Fried Rice", vegType: "egg" }))).toEqual(["egg"]);
  });

  it("treats every egg-type dish as containing egg", () => {
    expect(effectiveAllergens(dish({ name: "Chocolate Brownie", vegType: "egg" }))).toEqual(["egg"]);
  });

  it("does not see allergens in look-alike words", () => {
    expect(effectiveAllergens(dish({ name: "Eggplant Bharta" }))).toEqual([]);
    expect(effectiveAllergens(dish({ name: "Eggless Butterscotch Cake" }))).toEqual([]);
  });
});

describe("checkDish", () => {
  it("allows a clean dish", () => {
    expect(checkDish(dish(), { diet: "veg", allergens: ["peanut"] })).toEqual({ allowed: true, violations: [] });
  });

  it("blocks an allergen and names it", () => {
    const verdict = checkDish(dish({ name: "Bhel Puri", allergens: ["peanut"] }), {
      diet: "veg",
      allergens: ["peanut"],
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.violations).toHaveLength(1);
    expect(verdict.violations[0]).toMatchObject({ code: "ALLERGEN_CONFLICT", allergens: ["peanut"] });
    expect(verdict.violations[0]!.message).toContain("peanuts");
  });

  it("blocks a diet violation", () => {
    const verdict = checkDish(dish({ name: "Butter Chicken", vegType: "nonveg", allergens: ["dairy"] }), {
      diet: "veg",
      allergens: [],
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.violations.map((v) => v.code)).toEqual(["DIET_VIOLATION"]);
  });

  it("reports diet and allergen problems together", () => {
    const verdict = checkDish(dish({ name: "Prawn Curry", vegType: "nonveg", allergens: ["shellfish"] }), {
      diet: "veg",
      allergens: ["shellfish"],
    });
    expect(verdict.violations.map((v) => v.code)).toEqual(["DIET_VIOLATION", "ALLERGEN_CONFLICT"]);
  });

  it("explains the Jain case precisely", () => {
    const verdict = checkDish(dish({ name: "Masala Dosa", jainFriendly: false }), { diet: "jain", allergens: [] });
    expect(verdict.violations[0]!.message).toContain("not Jain-friendly");
  });

  it("catches an allergen the label forgot", () => {
    const verdict = checkDish(dish({ name: "Prawn Curry", vegType: "nonveg", allergens: [] }), {
      diet: "nonveg",
      allergens: ["shellfish"],
    });
    expect(verdict.allowed).toBe(false);
  });
});
