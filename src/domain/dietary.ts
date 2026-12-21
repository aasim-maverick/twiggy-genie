import { ALLERGENS, DIETS, type Allergen, type Diet, type DietaryProfile, type DishFacts, type VegType } from "./types";

/* -------------------------------------------------------------------------- */
/* Normalisation: turn whatever a human or an LLM typed into our vocabulary.   */
/* -------------------------------------------------------------------------- */

const squash = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .replace(/[\s_-]+/g, " ");

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  "pure veg": "veg",
  "pure vegetarian": "veg",
  shakahari: "veg",
  jain: "jain",
  "jain veg": "jain",
  "jain vegetarian": "jain",
  eggetarian: "eggetarian",
  eggitarian: "eggetarian",
  egg: "eggetarian",
  "veg egg": "eggetarian",
  "veg + egg": "eggetarian",
  "veg and egg": "eggetarian",
  ovo: "eggetarian",
  "ovo vegetarian": "eggetarian",
  nonveg: "nonveg",
  "non veg": "nonveg",
  "non vegetarian": "nonveg",
  nonvegetarian: "nonveg",
  omnivore: "nonveg",
  any: "nonveg",
  none: "nonveg",
  "no restriction": "nonveg",
  "no restrictions": "nonveg",
};

/** Returns the canonical diet, or `null` when the input is not recognisable. */
export function normalizeDiet(input: unknown): Diet | null {
  if (typeof input !== "string") return null;
  const key = squash(input);
  if ((DIETS as readonly string[]).includes(key)) return key as Diet;
  return DIET_ALIASES[key] ?? null;
}

/**
 * Synonym table. A single word can expand to several allergens: someone who
 * says "nuts" has not told us whether they mean peanuts or tree nuts, and with
 * allergies the only safe reading of an ambiguous word is the widest one.
 */
const ALLERGEN_ALIASES: Record<string, readonly Allergen[]> = {
  dairy: ["dairy"],
  milk: ["dairy"],
  lactose: ["dairy"],
  "milk products": ["dairy"],
  paneer: ["dairy"],
  cheese: ["dairy"],
  butter: ["dairy"],
  ghee: ["dairy"],
  curd: ["dairy"],
  dahi: ["dairy"],
  doodh: ["dairy"],
  gluten: ["gluten"],
  wheat: ["gluten"],
  maida: ["gluten"],
  atta: ["gluten"],
  gehun: ["gluten"],
  soy: ["soy"],
  soya: ["soy"],
  soybean: ["soy"],
  soybeans: ["soy"],
  "soy sauce": ["soy"],
  tofu: ["soy"],
  peanut: ["peanut"],
  peanuts: ["peanut"],
  groundnut: ["peanut"],
  groundnuts: ["peanut"],
  moongphali: ["peanut"],
  mungfali: ["peanut"],
  "tree nut": ["tree_nut"],
  "tree nuts": ["tree_nut"],
  treenut: ["tree_nut"],
  treenuts: ["tree_nut"],
  cashew: ["tree_nut"],
  cashews: ["tree_nut"],
  kaju: ["tree_nut"],
  almond: ["tree_nut"],
  almonds: ["tree_nut"],
  badam: ["tree_nut"],
  walnut: ["tree_nut"],
  walnuts: ["tree_nut"],
  pista: ["tree_nut"],
  pistachio: ["tree_nut"],
  pistachios: ["tree_nut"],
  nut: ["peanut", "tree_nut"],
  nuts: ["peanut", "tree_nut"],
  egg: ["egg"],
  eggs: ["egg"],
  anda: ["egg"],
  shellfish: ["shellfish"],
  "shell fish": ["shellfish"],
  prawn: ["shellfish"],
  prawns: ["shellfish"],
  shrimp: ["shellfish"],
  shrimps: ["shellfish"],
  crab: ["shellfish"],
  crabs: ["shellfish"],
  lobster: ["shellfish"],
  jhinga: ["shellfish"],
  crustacean: ["shellfish"],
  crustaceans: ["shellfish"],
};

export interface NormalizedAllergens {
  /** Canonical, de-duplicated, in the stable order of `ALLERGENS`. */
  known: Allergen[];
  /** Inputs we could not map. Surfaced to the caller instead of silently dropped. */
  unknown: string[];
}

export function normalizeAllergens(inputs: readonly unknown[] | undefined | null): NormalizedAllergens {
  const found = new Set<Allergen>();
  const unknown: string[] = [];
  for (const raw of inputs ?? []) {
    if (typeof raw !== "string" || raw.trim() === "") continue;
    const key = squash(raw).replace(/\s*(allergy|allergies|allergic|free)$/, "");
    const direct = (ALLERGENS as readonly string[]).includes(key.replace(/ /g, "_"))
      ? [key.replace(/ /g, "_") as Allergen]
      : ALLERGEN_ALIASES[key];
    if (direct) direct.forEach((a) => found.add(a));
    else unknown.push(raw.trim());
  }
  return { known: ALLERGENS.filter((a) => found.has(a)), unknown };
}

/* -------------------------------------------------------------------------- */
/* What is actually in a dish                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Words in a dish name that give away an allergen even if the structured
 * `allergens` list forgot it. In the v1 dataset the labels are consistent, so
 * this adds nothing today. It exists because a missing label must never be the
 * reason someone with a shellfish allergy is served "Prawn Curry".
 * Deliberately conservative: only words that leave no doubt.
 */
const NAME_GIVEAWAYS: ReadonlyArray<[RegExp, Allergen]> = [
  [/\b(peanut|groundnut|moongphali)s?\b/i, "peanut"],
  [/\b(prawn|shrimp|crab|lobster|jhinga)s?\b/i, "shellfish"],
  [/\b(egg|omelette|omelet|anda)s?\b/i, "egg"],
  [/\b(paneer|butter|cheese|malai|rasmalai|kulfi|lassi|custard|kheer|raita|makhani)\b/i, "dairy"],
  [/\b(cashew|kaju|almond|badam|walnut|pista|pistachio)s?\b/i, "tree_nut"],
  [/\b(soy|soya|tofu)\b/i, "soy"],
];

/**
 * The allergens we treat a dish as containing: what the label declares, plus
 * anything its name or its egg classification gives away.
 */
export function effectiveAllergens(dish: DishFacts): Allergen[] {
  const found = new Set<string>(dish.allergens);
  if (dish.vegType === "egg") found.add("egg");
  for (const [pattern, allergen] of NAME_GIVEAWAYS) {
    if (pattern.test(dish.name)) found.add(allergen);
  }
  return ALLERGENS.filter((a) => found.has(a));
}

/* -------------------------------------------------------------------------- */
/* The verdict                                                                 */
/* -------------------------------------------------------------------------- */

export function dietAllows(diet: Diet, vegType: VegType, jainFriendly: boolean): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return vegType === "veg" || vegType === "egg";
    case "veg":
      return vegType === "veg";
    case "jain":
      // Belt and braces: a mislabelled "jain friendly" egg dish is still refused.
      return vegType === "veg" && jainFriendly;
  }
}

export type DietaryViolation =
  | { code: "DIET_VIOLATION"; diet: Diet; vegType: VegType; message: string }
  | { code: "ALLERGEN_CONFLICT"; allergens: Allergen[]; message: string };

export interface DietaryVerdict {
  allowed: boolean;
  violations: DietaryViolation[];
}

const DIET_LABEL: Record<Diet, string> = {
  veg: "vegetarian",
  jain: "Jain",
  eggetarian: "eggetarian",
  nonveg: "non-vegetarian",
};

const VEG_TYPE_LABEL: Record<VegType, string> = {
  veg: "vegetarian",
  egg: "an egg dish",
  nonveg: "non-vegetarian",
};

/**
 * The single source of truth for "may this user eat this dish?".
 * Every write path (cart, order) and every read path that labels dishes goes
 * through here, so the answer can never differ between REST, MCP and Genie.
 */
export function checkDish(dish: DishFacts, profile: DietaryProfile): DietaryVerdict {
  const violations: DietaryViolation[] = [];

  if (!dietAllows(profile.diet, dish.vegType, dish.jainFriendly)) {
    const why =
      profile.diet === "jain" && dish.vegType === "veg"
        ? "is vegetarian but not Jain-friendly"
        : `is ${VEG_TYPE_LABEL[dish.vegType]}`;
    violations.push({
      code: "DIET_VIOLATION",
      diet: profile.diet,
      vegType: dish.vegType,
      message: `${dish.name} ${why}, which breaks your ${DIET_LABEL[profile.diet]} diet.`,
    });
  }

  const contains = effectiveAllergens(dish);
  const clash = contains.filter((a) => profile.allergens.includes(a));
  if (clash.length > 0) {
    violations.push({
      code: "ALLERGEN_CONFLICT",
      allergens: clash,
      message: `${dish.name} contains ${clash.map(allergenLabel).join(" and ")}, which you are allergic to.`,
    });
  }

  return { allowed: violations.length === 0, violations };
}

export function allergenLabel(a: Allergen): string {
  return a === "tree_nut" ? "tree nuts" : a === "peanut" ? "peanuts" : a;
}
