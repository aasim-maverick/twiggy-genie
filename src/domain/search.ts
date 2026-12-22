import { checkDish, normalizeAllergens, type DietaryVerdict } from "./dietary";
import { travelMinutes } from "./eta";
import { CITY_CENTRES, haversineKm } from "./geo";
import { canonicalHinglish } from "./hinglish";
import { isWithinHours } from "./hours";
import { normalizeDishId, normalizeRestaurantId } from "./ids";
import { CITIES, type Allergen, type City, type Diet, type DietaryProfile, type LatLng, type VegType } from "./types";

/**
 * Catalogue search.
 *
 * A pure function over the catalogue: (restaurants, dishes, who is asking,
 * what they asked) -> ranked restaurants with the dishes that match.
 *
 * Two ideas shape it:
 *
 * 1. Safe by default. Results are filtered through the asker's diet, allergens
 *    and budget before anything else, so an agent that forgets to mention
 *    "vegetarian, no peanuts" still only sees dishes that person can eat.
 *
 * 2. Never a silent empty list. When nothing matches, the result says why
 *    (which filter removed how many dishes, whether the dish exists in another
 *    city, whether every match was blocked by an allergy) and offers the
 *    nearest safe alternatives. An agent can only be honest with the user if
 *    the tool was honest with the agent.
 */

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

export interface CatalogueRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  /** Already sanitised. */
  description: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  opensMin: number;
  closesMin: number;
  isOpen: boolean;
  priceBand: number;
}

export interface CatalogueDish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepMinutes: number;
  rating: number;
}

export interface Catalogue {
  restaurants: readonly CatalogueRestaurant[];
  dishes: readonly CatalogueDish[];
}

/** Who is asking. Every field may be absent (an anonymous visitor browsing). */
export interface Viewer {
  profile: DietaryProfile | null;
  home: { city: City; point: LatLng } | null;
  /** Default spending limit per order, rupees. */
  budget: number | null;
}

export const SORTS = ["relevance", "rating", "eta", "price_low", "price_high", "distance"] as const;
export type SearchSort = (typeof SORTS)[number];

export interface SearchParams {
  query?: string;
  city?: City;
  cuisine?: string;
  /** Tighten the diet for this search. It can never loosen the profile's diet. */
  diet?: Diet;
  vegOnly?: boolean;
  /** Extra allergens to avoid for this search, on top of the profile's. */
  excludeAllergens?: readonly Allergen[];
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  minSpice?: number;
  maxSpice?: number;
  /** Show dishes the viewer cannot eat, flagged, instead of leaving them out. */
  includeUnsafe?: boolean;
  /** Do not apply the profile's default budget as a price ceiling. */
  ignoreBudget?: boolean;
  includeClosed?: boolean;
  sort?: SearchSort;
  limit?: number;
  dishesPerRestaurant?: number;
}

export interface SearchOptions {
  /** When set, a restaurant outside its opening hours counts as closed. */
  enforceHoursAt?: { minuteOfDay: number } | null;
}

export interface JudgedDish {
  dish: CatalogueDish;
  restaurant: CatalogueRestaurant;
  verdict: DietaryVerdict;
  /** Prep time plus travel to the viewer. Null when we do not know where the viewer is. */
  etaMinutes: number;
  withinBudget: boolean;
}

export interface RestaurantHit {
  restaurant: CatalogueRestaurant;
  distanceKm: number;
  travelMinutes: number;
  acceptingOrders: boolean;
  /** Delivers to the viewer's saved address (same city). */
  deliverable: boolean;
  match: "exact_name" | "close_name" | "dish" | "cuisine" | "browse";
  nameScore: number;
  dishes: JudgedDish[];
  /** How many of its dishes matched before `dishesPerRestaurant` trimmed the list. */
  dishCount: number;
  fastestEtaMinutes: number | null;
  cheapestPrice: number | null;
}

export interface QueryInterpretation {
  mode: "name" | "dish" | "browse";
  dishTerms: string[];
  cuisines: string[];
  nameTerms: string[];
  /** Words we did not recognise and therefore ignored. */
  ignoredTerms: string[];
  /** Spelling fixes we applied, e.g. { biriyani: "biryani" }. */
  corrected: Record<string, string>;
  /** Filters read out of the free text ("under 300", "spicy"). Explicit parameters win over these. */
  fromText: Partial<Pick<SearchParams, "maxPrice" | "maxEtaMinutes" | "minSpice" | "maxSpice" | "diet" | "sort">>;
  /** Allergens the text asked to avoid ("no peanuts", "allergic to soy", "gluten-free"). */
  avoidFromText: Allergen[];
  /** Things the text asked to avoid that we have no label for ("no onion"). */
  cannotCheck: string[];
}

export interface EffectiveFilters {
  cities: City[];
  etaBasis: "your_address" | "city_centre";
  diet: Diet;
  allergens: Allergen[];
  cuisine: string | null;
  maxPrice: number | null;
  maxPriceSource: "request" | "query_text" | "profile_budget" | null;
  minRating: number | null;
  maxEtaMinutes: number | null;
  minSpice: number | null;
  maxSpice: number | null;
  sort: SearchSort;
}

export interface EmptyExplanation {
  /** Dishes that matched the words of the request, before any filter. */
  matchedBeforeFilters: number;
  /** Of those, how many the viewer's diet or allergies rule out, and why. */
  blockedByProfile: { count: number; diet: number; allergens: Partial<Record<Allergen, number>> };
  /** For each active filter: how many dishes would match if only that filter were dropped. */
  relaxations: Array<{
    filter: "max_price" | "max_eta_minutes" | "min_spice" | "max_spice" | "min_rating" | "closed";
    current: number | boolean;
    wouldMatch: number;
  }>;
  /** Other cities where the requested dish or restaurant does exist. */
  availableIn: City[];
}

export interface SearchResult {
  interpretation: QueryInterpretation;
  filters: EffectiveFilters;
  restaurants: RestaurantHit[];
  /** Restaurants that matched before `limit` trimmed the list. */
  totalRestaurants: number;
  totalDishes: number;
  /** Present only when `restaurants` is empty. */
  empty: EmptyExplanation | null;
  /** Safe, orderable dishes close to what was asked. Filled when `restaurants` is empty. */
  alternatives: JudgedDish[];
  notes: string[];
}

/* -------------------------------------------------------------------------- */
/* Words                                                                       */
/* -------------------------------------------------------------------------- */

const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map(stem);
}

const STOPWORDS = new Set(
  (
    "a an the and or of for to from in on at by with without me my i we us you your our is are be it this that " +
    "some any something anything nothing thing food item dish meal order ordering get give want need like love craving " +
    "crave hungry eat eating have having please pls kindly can could would should let show find search look looking " +
    "good great nice best better tasty yummy delicious awesome popular famous top rated favourite favorite quick fast " +
    "quickly soon light heavy filling fresh hot new restaurant place outlet near nearby around here today tonight now " +
    "lunch dinner breakfast brunch supper evening morning night one two three four five six ten people person office " +
    "friend family party indian india style type kind option suggest suggestion recommend recommended whatever they " +
    "their there kuch chahiye khana mujhe do de dena hai ka ki ke aur ya bhi wala wali ek " +
    "am was were been being does did will shall may might must not no yes ok okay hi hello hey thanks thank so but " +
    "if then than which who what when where how why all also just only very really too more less most much many " +
    "few bit little lot up down out off over under again about into onto as im ive id m s t re ve ll " +
    "arrive come bring send deliver delivered delivery reach make take go add put buy try tell help think feel " +
    "pick choose select minute time price cost rupee money choice home door allergic allergy within before after " +
    "serve serving portion plate people guys tonight tomorrow asap"
  )
    .split(" ")
    .map(stem),
);

/** Phrases that mean a cuisine. Multi-word phrases are matched before single words. */
const CUISINE_PHRASES: ReadonlyArray<[words: string[], cuisine: string]> = (
  [
    ["south indian", "South Indian"],
    ["north indian", "North Indian"],
    ["street food", "Street Food"],
    ["sea food", "Seafood"],
    ["indo chinese", "Chinese"],
    ["punjabi", "North Indian"],
    ["mughlai", "North Indian"],
    ["chinese", "Chinese"],
    ["indochinese", "Chinese"],
    ["seafood", "Seafood"],
    ["coastal", "Seafood"],
    ["healthy", "Healthy"],
    ["chaat", "Street Food"],
    ["snack", "Street Food"],
    ["dessert", "Desserts"],
    ["sweet", "Desserts"],
    ["mithai", "Desserts"],
    ["meetha", "Desserts"],
    ["biryani", "Biryani"],
  ] as const
).map(([phrase, cuisine]) => [tokenize(phrase), cuisine]);

interface Index {
  dishWords: Set<string>;
  nameWords: Set<string>;
  vocabulary: string[];
  dishTokens: Map<string, Set<string>>;
  restaurants: Map<string, { words: Set<string>; number: string | null; normalized: string }>;
  restaurantById: Map<string, CatalogueRestaurant>;
  dishesByRestaurant: Map<string, CatalogueDish[]>;
}

const indexCache = new WeakMap<Catalogue, Index>();

function indexOf(catalogue: Catalogue): Index {
  const cached = indexCache.get(catalogue);
  if (cached) return cached;

  const index: Index = {
    dishWords: new Set(),
    nameWords: new Set(),
    vocabulary: [],
    dishTokens: new Map(),
    restaurants: new Map(),
    restaurantById: new Map(),
    dishesByRestaurant: new Map(),
  };
  for (const r of catalogue.restaurants) {
    const tokens = tokenize(r.name);
    const words = new Set(tokens.filter((t) => !/^\d+$/.test(t)));
    words.forEach((w) => index.nameWords.add(w));
    index.restaurants.set(r.id, {
      words,
      number: tokens.findLast((t) => /^\d+$/.test(t)) ?? null,
      normalized: tokens.join(" "),
    });
    index.restaurantById.set(r.id, r);
    index.dishesByRestaurant.set(r.id, []);
  }
  for (const d of catalogue.dishes) {
    const tokens = new Set(tokenize(d.name));
    tokens.forEach((w) => index.dishWords.add(w));
    index.dishTokens.set(d.id, tokens);
    index.dishesByRestaurant.get(d.restaurantId)?.push(d);
  }
  index.vocabulary = [...new Set([...index.dishWords, ...index.nameWords, ...CUISINE_PHRASES.flatMap(([w]) => w)])];
  indexCache.set(catalogue, index);
  return index;
}

/** Edit distance, capped: returns `max + 1` as soon as the words are further apart than `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      row.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev = row;
  }
  return prev[b.length]!;
}

/** "biriyani" -> "biryani". Only for words of 5+ letters, and only when one candidate is clearly closest. */
function correctSpelling(word: string, vocabulary: readonly string[]): string | null {
  if (word.length < 5 || /\d/.test(word)) return null;
  const max = word.length >= 8 ? 2 : 1;
  let best: string | null = null;
  let bestDistance = max + 1;
  let tie = false;
  for (const candidate of vocabulary) {
    if (candidate.length < 4) continue;
    const d = editDistance(word, candidate, max);
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
      tie = false;
    } else if (d === bestDistance && candidate !== best) {
      tie = true;
    }
  }
  return best && bestDistance <= max && !tie ? best : null;
}

/* -------------------------------------------------------------------------- */
/* Reading the free-text query                                                 */
/* -------------------------------------------------------------------------- */

interface ParsedQuery extends QueryInterpretation {
  /** Dish words that are also cuisine names ("biryani", "chaat"): match by name OR by cuisine. */
  dualTerms: Map<string, string>;
  number: string | null;
  restaurantIds: string[];
  dishIds: string[];
  normalized: string;
}

const TEXT_FILTERS: ReadonlyArray<[RegExp, (m: RegExpExecArray, out: ParsedQuery["fromText"]) => void]> = [
  [/\b(\d{1,3})\s*(?:min|mins|minute|minutes)\b/, (m, out) => void (out.maxEtaMinutes = Number(m[1]))],
  [
    /(?:\b(?:under|below|less than|within|upto|up to|max|maximum|not more than)|<=?)\s*(?:rs\.?|inr|rupees|₹)?\s*(\d{2,5})\b(?:\s*(?:rs\.?|inr|rupees|bucks))?/,
    (m, out) => void (out.maxPrice = Number(m[1])),
  ],
  // The limit after the number: "250 ke andar", "150 or less", "300 tak", "400 max".
  [
    /(?:^|[^\d])(\d{2,5})\s*(?:rs\.?|inr|rupees|bucks)?\s*(?:ke andar|ke under|ke neeche|se kam|tak|or less|or under|or below|or lower|max|maximum)\b/,
    (m, out) => void (out.maxPrice ??= Number(m[1])),
  ],
  [
    /\b(?:non|not|less|no|low|without)[\s-]*(?:spicy|spice|teekha|tikha)\b|\b(?:mild|bland)\b/,
    (_m, out) => void (out.maxSpice = 2),
  ],
  [/\b(?:very|extra|super|really|bahut)\s+(?:spicy|teekha|tikha)\b/, (_m, out) => void (out.minSpice = 4)],
  [/\b(?:spicy|teekha|tikha|fiery)\b/, (_m, out) => void (out.minSpice ??= 3)],
  [/\bnon[\s-]*veg(?:etarian)?\b/, () => undefined],
  [/\bjain\b/, (_m, out) => void (out.diet = "jain")],
  [/\b(?:pure\s+)?veg(?:etarian)?\b/, (_m, out) => void (out.diet ??= "veg")],
  [/\b(?:cheap|cheapest|budget|affordable|inexpensive|sasta|sasti)\b/, (_m, out) => void (out.sort = "price_low")],
];

const AVOID_LEAD =
  /\b(no|without|free of|free from|allergic to|allergy to|avoid|avoiding|except|minus|hold the|skip the)\s+(?:any\s+|the\s+)?/;
const ITEM = /^([a-z]+(?:\s+nuts?)?)/;
const MORE = /^\s*(?:,|and|or|&|,\s*and|,\s*or)\s*(?:no\s+)?/;

/**
 * Pulls "things to avoid" out of the text: "no peanuts", "without dairy",
 * "allergic to soy and egg", "gluten-free". Without this, "no peanuts" would
 * be read as a request FOR peanut dishes, the exact opposite of what was meant.
 */
function extractAvoidances(text: string, parsed: ParsedQuery): string {
  // "gluten-free", "nut free"
  text = text.replace(/\b([a-z]+(?:\s+nut)?)[\s-]free\b/g, (whole, word: string) => {
    const { known } = normalizeAllergens([word]);
    if (known.length === 0) return whole;
    parsed.avoidFromText.push(...known);
    return " ";
  });

  for (let guard = 0; guard < 8; guard++) {
    const lead = AVOID_LEAD.exec(text);
    if (!lead) break;
    const start = lead.index;
    let cursor = start + lead[0].length;
    let took = 0;
    for (;;) {
      const item = ITEM.exec(text.slice(cursor));
      if (!item) break;
      // Try the two-word reading first ("tree nuts"), then the single word.
      const candidates = [item[1]!, item[1]!.split(/\s+/)[0]!];
      const hit = candidates.find((c) => normalizeAllergens([c]).known.length > 0);
      if (!hit) {
        // "without onion": we cannot check that, but it is certainly not a dish request.
        if (took === 0 && lead[1] !== "no") {
          parsed.cannotCheck.push(candidates[1]!);
          cursor += candidates[1]!.length;
          took++;
        }
        break;
      }
      parsed.avoidFromText.push(...normalizeAllergens([hit]).known);
      cursor += hit.length;
      took++;
      const more = MORE.exec(text.slice(cursor));
      if (!more) break;
      // Only continue the list if the next item is an allergen too ("no peanuts and biryani" stops here).
      const next = ITEM.exec(text.slice(cursor + more[0].length));
      const nextIsAllergen =
        next && [next[1]!, next[1]!.split(/\s+/)[0]!].some((c) => normalizeAllergens([c]).known.length > 0);
      if (!nextIsAllergen) break;
      cursor += more[0].length;
    }
    // Nothing recognisable followed ("no rush"): blank only the lead word so the loop moves on.
    text =
      took > 0
        ? `${text.slice(0, start)} ${text.slice(cursor)}`
        : `${text.slice(0, start)} ${text.slice(start + lead[1]!.length)}`;
  }
  parsed.avoidFromText = [...new Set(parsed.avoidFromText)];
  return text;
}

function parseQuery(query: string | undefined, index: Index): ParsedQuery {
  const parsed: ParsedQuery = {
    mode: "browse",
    dishTerms: [],
    cuisines: [],
    nameTerms: [],
    ignoredTerms: [],
    corrected: {},
    fromText: {},
    avoidFromText: [],
    cannotCheck: [],
    dualTerms: new Map(),
    number: null,
    restaurantIds: [],
    dishIds: [],
    normalized: "",
  };
  if (!query?.trim()) return parsed;

  // Hindi in Devanagari and Hinglish vocabulary are brought to the Roman words the rules below read.
  query = canonicalHinglish(query);
  let text = ` ${query} `;
  parsed.normalized = tokenize(query).join(" ");
  const exactName = [...index.restaurants.entries()].find(([, r]) => r.normalized === parsed.normalized);

  if (!exactName) {
    for (const [pattern, apply] of TEXT_FILTERS) {
      const m = pattern.exec(text);
      if (m) {
        apply(m, parsed.fromText);
        text = text.replace(m[0], " ");
      }
    }
    text = extractAvoidances(text, parsed);
  }

  let tokens = tokenize(text);

  // Ids typed as words: "R007", "d42".
  tokens = tokens.filter((t) => {
    if (/^r\d{1,4}$/.test(t)) {
      parsed.restaurantIds.push(normalizeRestaurantId(t)!);
      return false;
    }
    if (/^d\d{1,5}$/.test(t)) {
      parsed.dishIds.push(normalizeDishId(t)!);
      return false;
    }
    return true;
  });

  // Cuisine phrases, longest first.
  const cuisineOnly = new Set<string>();
  for (const [words, cuisine] of CUISINE_PHRASES) {
    for (let i = 0; i + words.length <= tokens.length; i++) {
      if (words.every((w, k) => tokens[i + k] === w)) {
        if (words.length === 1 && index.dishWords.has(words[0]!)) {
          parsed.dualTerms.set(words[0]!, cuisine);
        } else {
          cuisineOnly.add(cuisine);
          // A cuisine word that is also in restaurant names ("Sweet Co") stays available for name matching.
          if (words.length === 1 && index.nameWords.has(words[0]!)) parsed.nameTerms.push(words[0]!);
          tokens.splice(i, words.length);
          i--;
        }
      }
    }
  }

  for (const raw of tokens) {
    if (/^\d+$/.test(raw)) {
      parsed.number ??= raw;
      continue;
    }
    if (STOPWORDS.has(raw)) continue;

    let token = raw;
    if (!index.dishWords.has(token) && !index.nameWords.has(token)) {
      const fixed = correctSpelling(token, index.vocabulary);
      if (!fixed) {
        parsed.ignoredTerms.push(raw);
        continue;
      }
      parsed.corrected[raw] = fixed;
      token = fixed;
      const asCuisine = CUISINE_PHRASES.find(([w]) => w.length === 1 && w[0] === fixed);
      if (asCuisine && !index.dishWords.has(fixed)) {
        cuisineOnly.add(asCuisine[1]);
        continue;
      }
      if (asCuisine) parsed.dualTerms.set(fixed, asCuisine[1]);
    }
    if (index.dishWords.has(token)) parsed.dishTerms.push(token);
    if (index.nameWords.has(token)) parsed.nameTerms.push(token);
  }

  parsed.cuisines = [...cuisineOnly];
  parsed.dishTerms = [...new Set(parsed.dishTerms)];
  parsed.nameTerms = [...new Set(parsed.nameTerms)];

  // It reads like a restaurant name when it names one exactly, gives an id, or
  // contains a word that only ever appears in restaurant names ("House",
  // "Junction", "Spice") AND is not mostly about a dish: "Spice House 7" and
  // "Dosa Junction" are names, "dal tadka" is a dish request that happens to
  // contain a restaurant word.
  const hasNameOnlyWord = parsed.nameTerms.some(
    (t) => !index.dishWords.has(t) && !CUISINE_PHRASES.some(([w]) => w[0] === t),
  );
  const dishOnlyWords = parsed.dishTerms.filter((t) => !index.nameWords.has(t)).length;
  const looksLikeName =
    hasNameOnlyWord && (parsed.number != null || parsed.nameTerms.length >= 2 || dishOnlyWords === 0);
  if (exactName || looksLikeName || parsed.restaurantIds.length > 0) {
    parsed.mode = "name";
    // Words used up by the restaurant's name are not also dish requirements.
    parsed.dishTerms = parsed.dishTerms.filter((t) => !index.nameWords.has(t));
    if (exactName) parsed.cuisines = [];
  } else if (parsed.dishTerms.length > 0 || parsed.cuisines.length > 0 || parsed.dishIds.length > 0) {
    parsed.mode = "dish";
    parsed.nameTerms = [];
  } else {
    parsed.nameTerms = [];
  }
  return parsed;
}

/**
 * What a piece of text gives us to go on, according to the same reader that
 * powers search. Genie uses this to decide whether a request is specific
 * enough to act on, so "is this actionable?" has one definition everywhere.
 */
export interface RequestSignals {
  /** True when the text names a dish, a cuisine or a restaurant, or states any constraint (price, time, spice, diet, something to avoid). */
  hasSpecifics: boolean;
  namesSomething: boolean;
  hasConstraints: boolean;
  /** Words that looked like a request for a thing Twiggy does not have ("pizza"). */
  unknownTerms: string[];
  /** A spending limit stated in the text ("under 300", "250 ke andar"), or null. */
  statedMaxPrice: number | null;
}

export function readRequest(catalogue: Catalogue, text: string): RequestSignals {
  const q = parseQuery(text, indexOf(catalogue));
  const namesSomething =
    q.mode === "name" ||
    q.dishTerms.length > 0 ||
    q.cuisines.length > 0 ||
    q.dishIds.length > 0 ||
    q.restaurantIds.length > 0;
  const hasConstraints = Object.keys(q.fromText).length > 0 || q.avoidFromText.length > 0 || q.cannotCheck.length > 0;
  return {
    hasSpecifics: namesSomething || hasConstraints,
    namesSomething,
    hasConstraints,
    unknownTerms: q.ignoredTerms,
    statedMaxPrice: q.fromText.maxPrice ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* Judging one dish for one viewer                                             */
/* -------------------------------------------------------------------------- */

const DIET_STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
export const stricterDiet = (a: Diet, b: Diet): Diet => (DIET_STRICTNESS[a] >= DIET_STRICTNESS[b] ? a : b);

/** Where travel time is measured to, for a restaurant in a given city. */
export function dropoffFor(
  viewer: Viewer,
  restaurantCity: string,
): { point: LatLng; basis: "your_address" | "city_centre" } {
  if (viewer.home && viewer.home.city === restaurantCity) return { point: viewer.home.point, basis: "your_address" };
  return {
    point: CITY_CENTRES[restaurantCity as City] ?? viewer.home?.point ?? { lat: 0, lng: 0 },
    basis: "city_centre",
  };
}

export function isAcceptingOrders(restaurant: CatalogueRestaurant, options: SearchOptions = {}): boolean {
  if (!restaurant.isOpen) return false;
  if (options.enforceHoursAt) return isWithinHours(restaurant, options.enforceHoursAt.minuteOfDay);
  return true;
}

export function judgeDish(
  dish: CatalogueDish,
  restaurant: CatalogueRestaurant,
  viewer: Viewer,
  profile: DietaryProfile = viewer.profile ?? { diet: "nonveg", allergens: [] },
  priceCeiling: number | null = viewer.budget,
): JudgedDish {
  const drop = dropoffFor(viewer, restaurant.city);
  return {
    dish,
    restaurant,
    verdict: checkDish(dish, profile),
    etaMinutes: dish.prepMinutes + travelMinutes(haversineKm(restaurant, drop.point)),
    withinBudget: priceCeiling == null || dish.price <= priceCeiling,
  };
}

/* -------------------------------------------------------------------------- */
/* Search                                                                      */
/* -------------------------------------------------------------------------- */

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function searchCatalogue(
  catalogue: Catalogue,
  viewer: Viewer,
  params: SearchParams = {},
  options: SearchOptions = {},
): SearchResult {
  const index = indexOf(catalogue);
  const q = parseQuery(params.query, index);
  const notes: string[] = [];

  /* ---- effective filters: explicit parameter > read from text > profile default ---- */
  const profile: DietaryProfile = {
    diet: [params.diet, params.vegOnly ? ("veg" as const) : undefined, q.fromText.diet].reduce<Diet>(
      (acc, d) => (d ? stricterDiet(acc, d) : acc),
      viewer.profile?.diet ?? "nonveg",
    ),
    allergens: [
      ...new Set([...(viewer.profile?.allergens ?? []), ...(params.excludeAllergens ?? []), ...q.avoidFromText]),
    ],
  };

  let maxPrice: number | null = null;
  let maxPriceSource: EffectiveFilters["maxPriceSource"] = null;
  if (params.maxPrice != null) [maxPrice, maxPriceSource] = [params.maxPrice, "request"];
  else if (q.fromText.maxPrice != null) [maxPrice, maxPriceSource] = [q.fromText.maxPrice, "query_text"];
  else if (viewer.budget != null && !params.ignoreBudget)
    [maxPrice, maxPriceSource] = [viewer.budget, "profile_budget"];

  const maxEta = params.maxEtaMinutes ?? q.fromText.maxEtaMinutes ?? null;
  const minSpice = params.minSpice ?? q.fromText.minSpice ?? null;
  const maxSpice = params.maxSpice ?? q.fromText.maxSpice ?? null;
  const minRating = params.minRating ?? null;
  const sort: SearchSort = params.sort ?? q.fromText.sort ?? "relevance";
  const cuisineParam = params.cuisine?.trim()
    ? (catalogue.restaurants.find((r) => r.cuisine.toLowerCase() === params.cuisine!.trim().toLowerCase())?.cuisine ??
      CUISINE_PHRASES.find(([w]) => w.join(" ") === tokenize(params.cuisine!).join(" "))?.[1] ??
      params.cuisine.trim())
    : null;
  const cuisines = cuisineParam ? [cuisineParam] : q.cuisines;

  const cities: City[] = params.city ? [params.city] : viewer.home ? [viewer.home.city] : [...CITIES];
  const etaBasis =
    viewer.home && cities.length === 1 && cities[0] === viewer.home.city ? "your_address" : "city_centre";
  if (!params.city && !viewer.home)
    notes.push("No delivery address on file, so all cities are shown. ETAs are measured to each city's centre.");
  if (params.city && viewer.home && params.city !== viewer.home.city) {
    notes.push(
      `Showing ${params.city}. Your delivery address is in ${viewer.home.city}, so these restaurants cannot deliver to you.`,
    );
  }

  const filters: EffectiveFilters = {
    cities,
    etaBasis,
    diet: profile.diet,
    allergens: [...profile.allergens],
    cuisine: cuisines.length === 1 ? cuisines[0]! : cuisines.length > 1 ? cuisines.join(" or ") : null,
    maxPrice,
    maxPriceSource,
    minRating,
    maxEtaMinutes: maxEta,
    minSpice,
    maxSpice,
    sort,
  };

  /* ---- which restaurants are in play, and how well their name matches ---- */
  const inScope = (r: CatalogueRestaurant) => cities.includes(r.city as City);

  const nameScore = (r: CatalogueRestaurant): number => {
    if (q.mode !== "name") return 0;
    if (q.restaurantIds.includes(r.id)) return 100;
    const meta = index.restaurants.get(r.id)!;
    if (meta.normalized === q.normalized) return 100;
    const words = q.nameTerms.filter((t) => meta.words.has(t)).length;
    return words * 20 + (q.number != null && meta.number === q.number ? 50 : 0);
  };

  let nameCandidates: Map<string, number> | null = null;
  if (q.mode === "name") {
    const scored = catalogue.restaurants.filter(inScope).map((r) => [r.id, nameScore(r)] as const);
    const exact = scored.filter(([, s]) => s >= 100);
    const strong = scored.filter(([, s]) => s >= 40);
    // If the exact restaurant exists, but in another city, a loose word match here would only mislead.
    const exactElsewhere = catalogue.restaurants.some((r) => !inScope(r) && nameScoreAnywhere(r, q, index) >= 100);
    nameCandidates = new Map(
      exact.length > 0 ? exact : strong.length > 0 ? strong : exactElsewhere ? [] : scored.filter(([, s]) => s >= 20),
    );
  }

  /* ---- text predicate for a dish ---- */
  const matchesText = (d: CatalogueDish, r: CatalogueRestaurant): boolean => {
    if (q.dishIds.length > 0 && !q.dishIds.includes(d.id)) return false;
    const words = index.dishTokens.get(d.id)!;
    for (const term of q.dishTerms) {
      const dualCuisine = q.dualTerms.get(term);
      if (!words.has(term) && !(dualCuisine && r.cuisine === dualCuisine)) return false;
    }
    return true;
  };

  const restaurantMatches = (r: CatalogueRestaurant): boolean => {
    if (nameCandidates && !nameCandidates.has(r.id)) return false;
    if (cuisines.length > 0 && !cuisines.includes(r.cuisine)) return false;
    return true;
  };

  /* ---- the filters, as data, so emptiness can be explained ---- */
  type FilterKey = EmptyExplanation["relaxations"][number]["filter"];
  const active: Array<{ key: FilterKey; current: number | boolean; pass: (j: JudgedDish) => boolean }> = [];
  if (maxPrice != null) active.push({ key: "max_price", current: maxPrice, pass: (j) => j.dish.price <= maxPrice! });
  if (maxEta != null) active.push({ key: "max_eta_minutes", current: maxEta, pass: (j) => j.etaMinutes <= maxEta });
  if (minSpice != null)
    active.push({ key: "min_spice", current: minSpice, pass: (j) => j.dish.spiceLevel >= minSpice });
  if (maxSpice != null)
    active.push({ key: "max_spice", current: maxSpice, pass: (j) => j.dish.spiceLevel <= maxSpice });
  if (minRating != null)
    active.push({ key: "min_rating", current: minRating, pass: (j) => j.restaurant.rating >= minRating });
  const showClosed = params.includeClosed || q.mode === "name";
  if (!showClosed) active.push({ key: "closed", current: true, pass: (j) => isAcceptingOrders(j.restaurant, options) });

  // A short request made only of words we do not know ("pizza", "ice cream")
  // is a request for something Twiggy does not have. Answering it with every
  // restaurant in the city would be a lie by omission, so it matches nothing
  // and the caller gets alternatives instead. In a long sentence an unknown
  // word is more likely filler, so there it is only ignored (and reported).
  const hasHints = Object.keys(q.fromText).length > 0 || q.avoidFromText.length > 0;
  const unknownRequest =
    q.mode === "browse" &&
    q.ignoredTerms.length > 0 &&
    q.ignoredTerms.length <= 2 &&
    !hasHints &&
    cuisines.length === 0;

  /* ---- gather every dish that matches the words, judged for this viewer ---- */
  const textMatched: JudgedDish[] = [];
  for (const r of catalogue.restaurants) {
    if (unknownRequest) break;
    if (!inScope(r) || !restaurantMatches(r)) continue;
    for (const d of index.dishesByRestaurant.get(r.id) ?? []) {
      if (matchesText(d, r)) textMatched.push(judgeDish(d, r, viewer, profile, maxPrice));
    }
  }

  const safe = (j: JudgedDish) => params.includeUnsafe || j.verdict.allowed;
  const passing = textMatched.filter((j) => safe(j) && active.every((f) => f.pass(j)));

  /* ---- group into restaurants ---- */
  const byRestaurant = new Map<string, JudgedDish[]>();
  for (const j of passing) {
    const list = byRestaurant.get(j.restaurant.id);
    if (list) list.push(j);
    else byRestaurant.set(j.restaurant.id, [j]);
  }
  // A restaurant asked for by name is shown even when none of its dishes pass.
  if (nameCandidates) {
    for (const id of nameCandidates.keys()) {
      const r = index.restaurantById.get(id)!;
      if (!byRestaurant.has(id) && restaurantMatches(r)) byRestaurant.set(id, []);
    }
  }

  const dishOrder = (a: JudgedDish, b: JudgedDish): number => {
    if (a.verdict.allowed !== b.verdict.allowed) return a.verdict.allowed ? -1 : 1;
    if (sort === "price_low") return a.dish.price - b.dish.price || b.dish.rating - a.dish.rating;
    if (sort === "price_high") return b.dish.price - a.dish.price || b.dish.rating - a.dish.rating;
    if (sort === "eta") return a.etaMinutes - b.etaMinutes || b.dish.rating - a.dish.rating;
    if (minSpice != null && a.dish.spiceLevel !== b.dish.spiceLevel) return b.dish.spiceLevel - a.dish.spiceLevel;
    return b.dish.rating - a.dish.rating || a.dish.price - b.dish.price || a.dish.id.localeCompare(b.dish.id);
  };

  const perRestaurant = clamp(params.dishesPerRestaurant ?? 4, 0, 25);
  let hits: RestaurantHit[] = [...byRestaurant.entries()].map(([id, dishes]) => {
    const r = index.restaurantById.get(id)!;
    const drop = dropoffFor(viewer, r.city);
    const km = haversineKm(r, drop.point);
    const score = nameScore(r);
    dishes.sort(dishOrder);
    return {
      restaurant: r,
      distanceKm: Math.round(km * 10) / 10,
      travelMinutes: travelMinutes(km),
      acceptingOrders: isAcceptingOrders(r, options),
      deliverable: !viewer.home || viewer.home.city === r.city,
      match:
        q.mode === "name"
          ? score >= 100
            ? "exact_name"
            : "close_name"
          : q.dishTerms.length > 0 || q.dishIds.length > 0
            ? "dish"
            : cuisines.length > 0
              ? "cuisine"
              : "browse",
      nameScore: score,
      dishes: dishes.slice(0, perRestaurant),
      dishCount: dishes.length,
      fastestEtaMinutes: dishes.length ? Math.min(...dishes.map((d) => d.etaMinutes)) : null,
      cheapestPrice: dishes.length ? Math.min(...dishes.map((d) => d.dish.price)) : null,
    };
  });

  const big = Number.MAX_SAFE_INTEGER;
  hits.sort((a, b) => {
    if (a.nameScore !== b.nameScore) return b.nameScore - a.nameScore;
    if (a.acceptingOrders !== b.acceptingOrders) return a.acceptingOrders ? -1 : 1;
    if (a.dishCount > 0 !== b.dishCount > 0) return a.dishCount > 0 ? -1 : 1;
    switch (sort) {
      case "eta":
        return (a.fastestEtaMinutes ?? big) - (b.fastestEtaMinutes ?? big) || b.restaurant.rating - a.restaurant.rating;
      case "price_low":
        return (a.cheapestPrice ?? big) - (b.cheapestPrice ?? big) || b.restaurant.rating - a.restaurant.rating;
      case "price_high":
        return (b.cheapestPrice ?? 0) - (a.cheapestPrice ?? 0) || b.restaurant.rating - a.restaurant.rating;
      case "distance":
        return a.distanceKm - b.distanceKm;
      default:
        return (
          b.restaurant.rating - a.restaurant.rating ||
          (a.fastestEtaMinutes ?? big) - (b.fastestEtaMinutes ?? big) ||
          a.restaurant.id.localeCompare(b.restaurant.id)
        );
    }
  });

  const totalRestaurants = hits.length;
  const totalDishes = passing.length;
  hits = hits.slice(0, clamp(params.limit ?? 8, 1, 25));

  /* ---- notes an agent should not have to infer ---- */
  if (Object.keys(q.corrected).length > 0) {
    notes.push(
      `Read ${Object.entries(q.corrected)
        .map(([a, b]) => `"${a}" as "${b}"`)
        .join(", ")}.`,
    );
  }
  if (q.ignoredTerms.length > 0 && !unknownRequest) {
    notes.push(
      `Twiggy has no restaurant, cuisine or dish called ${q.ignoredTerms.map((t) => `"${t}"`).join(", ")}; ` +
        `the results ignore ${q.ignoredTerms.length === 1 ? "that word" : "those words"}. If the user asked for exactly that, say it is not available.`,
    );
  }
  if (q.avoidFromText.length > 0) {
    notes.push(`Avoiding ${q.avoidFromText.map((a) => ALLERGEN_WORD[a]).join(", ")}, as the request asked.`);
  }
  if (q.cannotCheck.length > 0) {
    notes.push(
      `Cannot check dishes for ${q.cannotCheck.map((t) => `"${t}"`).join(", ")}: Twiggy only labels dairy, gluten, soy, peanut, tree_nut, egg and shellfish. Tell the user.`,
    );
  }
  if (maxPriceSource === "profile_budget") {
    notes.push(
      `Only dishes up to ₹${maxPrice} are shown (the default budget). Pass ignore_budget to see pricier ones.`,
    );
  }
  if (q.mode === "name" && hits.length > 0 && hits[0]!.match === "close_name") {
    notes.push(
      `No restaurant here is named exactly "${params.query!.trim()}". Closest: ${hits
        .slice(0, 3)
        .map((h) => `${h.restaurant.name} (${h.restaurant.id})`)
        .join(", ")}. Confirm with the user which one they meant.`,
    );
  }
  for (const h of hits) {
    if (!h.acceptingOrders) notes.push(`${h.restaurant.name} (${h.restaurant.id}) is closed and cannot take orders.`);
  }

  /* ---- nothing matched: say why, and offer the nearest safe things ---- */
  let empty: EmptyExplanation | null = null;
  const alternatives: JudgedDish[] = [];
  const nothingOrderable = hits.every((h) => h.dishCount === 0 || !h.acceptingOrders);
  const namedButClosed = hits.length > 0 && hits.every((h) => !h.acceptingOrders);

  if (nothingOrderable) {
    const blocked = textMatched.filter((j) => !j.verdict.allowed);
    const allergenCounts: Partial<Record<Allergen, number>> = {};
    let dietCount = 0;
    for (const j of blocked) {
      for (const v of j.verdict.violations) {
        if (v.code === "DIET_VIOLATION") dietCount++;
        else for (const a of v.allergens) allergenCounts[a] = (allergenCounts[a] ?? 0) + 1;
      }
    }

    const relaxations = active
      .map((f) => ({
        filter: f.key,
        current: f.current,
        wouldMatch: textMatched.filter((j) => safe(j) && active.every((g) => g === f || g.pass(j))).length,
      }))
      .filter((r) => r.wouldMatch > 0);

    const availableIn = new Set<City>();
    const asksForSomething = q.dishTerms.length > 0 || cuisines.length > 0 || q.mode === "name";
    if (asksForSomething && textMatched.length === 0) {
      for (const r of catalogue.restaurants) {
        if (inScope(r)) continue;
        if (cuisines.length > 0 && !cuisines.includes(r.cuisine)) continue;
        if (q.mode === "name" && nameScoreAnywhere(r, q, index) < 40) continue;
        const dishes = index.dishesByRestaurant.get(r.id) ?? [];
        if (q.mode === "name" || dishes.some((d) => matchesText(d, r))) availableIn.add(r.city as City);
      }
    }

    empty = {
      matchedBeforeFilters: textMatched.length,
      blockedByProfile: { count: blocked.length, diet: dietCount, allergens: allergenCounts },
      relaxations,
      availableIn: CITIES.filter((c) => availableIn.has(c)),
    };

    // Alternatives: safe, open, deliverable, within the price ceiling; closest in spirit first.
    const wanted = new Set(q.dishTerms);
    // "Prawn curry" was blocked: other seafood the user can eat is a better suggestion than a random dish.
    const matchedCuisines = new Set(textMatched.map((j) => j.restaurant.cuisine));
    const pool: Array<{ j: JudgedDish; overlap: number; sameCuisine: boolean }> = [];
    for (const r of catalogue.restaurants) {
      if (!inScope(r) || !isAcceptingOrders(r, options)) continue;
      for (const d of index.dishesByRestaurant.get(r.id) ?? []) {
        const j = judgeDish(d, r, viewer, profile, maxPrice);
        if (!j.verdict.allowed || !j.withinBudget) continue;
        const words = index.dishTokens.get(d.id)!;
        pool.push({
          j,
          overlap: [...wanted].filter((w) => words.has(w)).length,
          sameCuisine:
            cuisines.includes(r.cuisine) ||
            [...q.dualTerms.values()].includes(r.cuisine) ||
            hits.some((h) => h.restaurant.cuisine === r.cuisine) ||
            matchedCuisines.has(r.cuisine),
        });
      }
    }
    const softScore = (p: (typeof pool)[number]) =>
      p.overlap * 10 +
      (p.sameCuisine ? 5 : 0) +
      (maxEta != null && p.j.etaMinutes <= maxEta ? 3 : 0) +
      (minSpice != null && p.j.dish.spiceLevel >= minSpice ? 3 : 0) +
      (maxSpice != null && p.j.dish.spiceLevel <= maxSpice ? 3 : 0);
    pool.sort(
      (a, b) => softScore(b) - softScore(a) || b.j.dish.rating - a.j.dish.rating || a.j.dish.price - b.j.dish.price,
    );
    // At most two per restaurant, so the suggestions show some range.
    const perPlace = new Map<string, number>();
    for (const p of pool) {
      const n = perPlace.get(p.j.restaurant.id) ?? 0;
      if (n >= 2) continue;
      perPlace.set(p.j.restaurant.id, n + 1);
      alternatives.push(p.j);
      if (alternatives.length >= 6) break;
    }

    if (!namedButClosed) notes.push(explainEmpty(empty, q, filters, params.query));
    if (alternatives.length > 0) {
      notes.push(
        "`alternatives` lists safe dishes that are available instead. Offer them; do not present them as what was asked for.",
      );
    }
  }

  const interpretation: QueryInterpretation = {
    mode: q.mode,
    dishTerms: q.dishTerms,
    cuisines,
    nameTerms: q.nameTerms,
    ignoredTerms: q.ignoredTerms,
    corrected: q.corrected,
    fromText: q.fromText,
    avoidFromText: q.avoidFromText,
    cannotCheck: q.cannotCheck,
  };
  return { interpretation, filters, restaurants: hits, totalRestaurants, totalDishes, empty, alternatives, notes };
}

function nameScoreAnywhere(r: CatalogueRestaurant, q: ParsedQuery, index: Index): number {
  const meta = index.restaurants.get(r.id)!;
  if (meta.normalized === q.normalized || q.restaurantIds.includes(r.id)) return 100;
  return (
    q.nameTerms.filter((t) => meta.words.has(t)).length * 20 + (q.number != null && meta.number === q.number ? 50 : 0)
  );
}

const ALLERGEN_WORD: Record<Allergen, string> = {
  dairy: "dairy",
  gluten: "gluten",
  soy: "soy",
  peanut: "peanuts",
  tree_nut: "tree nuts",
  egg: "egg",
  shellfish: "shellfish",
};

function explainEmpty(e: EmptyExplanation, q: ParsedQuery, f: EffectiveFilters, query: string | undefined): string {
  const where = f.cities.length === 1 ? f.cities[0]! : "any city";
  const asked = query?.trim() ? `"${query.trim()}"` : "that";

  if (e.matchedBeforeFilters === 0) {
    if (q.mode === "browse" && q.ignoredTerms.length > 0) {
      return `Nothing on Twiggy matches ${asked}: no restaurant, cuisine or dish by that name.`;
    }
    const elsewhere =
      e.availableIn.length > 0 ? ` It is available in ${e.availableIn.join(", ")}, which cannot deliver here.` : "";
    return `Nothing matching ${asked} is available in ${where}.${elsewhere}`;
  }

  if (e.blockedByProfile.count === e.matchedBeforeFilters) {
    const allergens = Object.entries(e.blockedByProfile.allergens) as Array<[Allergen, number]>;
    const all = allergens.filter(([, n]) => n === e.matchedBeforeFilters).map(([a]) => ALLERGEN_WORD[a]);
    if (all.length > 0) {
      return `All ${e.matchedBeforeFilters} dishes matching ${asked} in ${where} contain ${all.join(" and ")}, which must be avoided. None can be ordered safely.`;
    }
    return `All ${e.matchedBeforeFilters} dishes matching ${asked} in ${where} are ruled out by the diet (${f.diet}) or allergies (${f.allergens.join(", ") || "none"}).`;
  }

  if (e.relaxations.length > 0) {
    const label: Record<string, string> = {
      max_price: "the price limit",
      max_eta_minutes: "the delivery-time limit",
      min_spice: "the minimum spice level",
      max_spice: "the maximum spice level",
      min_rating: "the minimum rating",
      closed: "the open-now requirement (those restaurants are closed)",
    };
    const options = e.relaxations.map((r) => `${r.wouldMatch} without ${label[r.filter]}`).join("; ");
    return `No dish matching ${asked} in ${where} passes every filter. Would match: ${options}.`;
  }
  return `No dish matching ${asked} in ${where} passes the combination of filters. Loosen more than one of them.`;
}
