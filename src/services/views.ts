import type { UserRow } from "@/db/schema";
import {
  effectiveAllergens,
  HIGH_VALUE_THRESHOLD,
  type Allergen,
  type BudgetCheck,
  type CatalogueRestaurant,
  type City,
  type DietaryVerdict,
  type JudgedDish,
  type RestaurantHit,
  type SearchResult,
  type VegType,
  type Viewer,
} from "@/domain";

/**
 * The JSON shapes Twiggy returns, in one place.
 *
 * REST responses and MCP tool results are built from these same functions, so
 * a cart looks identical whichever door it came through. Field names are
 * snake_case, ids are the dataset's, money is whole rupees.
 */

export interface DishView {
  id: string;
  name: string;
  restaurant_id: string;
  price: number;
  veg_type: VegType;
  jain_friendly: boolean;
  /** 0 (not spicy) to 5 (very spicy). */
  spice_level: number;
  allergens: Allergen[];
  prep_minutes: number;
  rating: number;
  /** Prep time plus travel time to the delivery point. */
  eta_minutes: number;
  /** False when the dish breaks the user's diet or contains one of their allergens. Such a dish cannot be added to the cart. */
  safe_for_you: boolean;
  /** Present only when safe_for_you is false. */
  blocked_reasons?: Array<{ code: string; message: string }>;
  /** Present only when a price ceiling applies. */
  within_budget?: boolean;
}

export interface RestaurantView {
  id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  /** 1 (cheapest) to 4. */
  price_band: number;
  description: string;
  open_hours: string;
  /** False means the restaurant is closed and every attempt to order from it is refused. */
  accepting_orders: boolean;
  distance_km: number;
  travel_minutes: number;
  /** False when the restaurant is in a different city from the user's delivery address. */
  delivers_to_you: boolean;
}

export function blockedReasons(verdict: DietaryVerdict): Array<{ code: string; message: string }> {
  return verdict.violations.map((v) => ({ code: v.code, message: v.message }));
}

export function dishView(j: JudgedDish, opts: { showBudget?: boolean } = {}): DishView {
  const view: DishView = {
    id: j.dish.id,
    name: j.dish.name,
    restaurant_id: j.dish.restaurantId,
    price: j.dish.price,
    veg_type: j.dish.vegType,
    jain_friendly: j.dish.jainFriendly,
    spice_level: j.dish.spiceLevel,
    allergens: effectiveAllergens(j.dish),
    prep_minutes: j.dish.prepMinutes,
    rating: j.dish.rating,
    eta_minutes: j.etaMinutes,
    safe_for_you: j.verdict.allowed,
  };
  if (!j.verdict.allowed) view.blocked_reasons = blockedReasons(j.verdict);
  if (opts.showBudget) view.within_budget = j.withinBudget;
  return view;
}

export function restaurantView(
  r: CatalogueRestaurant,
  facts: { distanceKm: number; travelMinutes: number; acceptingOrders: boolean; deliverable: boolean },
): RestaurantView {
  return {
    id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    price_band: r.priceBand,
    description: r.description,
    open_hours: r.openHours,
    accepting_orders: facts.acceptingOrders,
    distance_km: facts.distanceKm,
    travel_minutes: facts.travelMinutes,
    delivers_to_you: facts.deliverable,
  };
}

export interface SearchView {
  /** One sentence describing the outcome. */
  summary: string;
  restaurants: Array<
    RestaurantView & {
      /** Why this restaurant is in the results. "close_name" means the name was not an exact match: confirm with the user. */
      match: RestaurantHit["match"];
      matching_dish_count: number;
      fastest_eta_minutes: number | null;
      /** The best matching dishes (not the whole menu; use get_menu for that). */
      matching_dishes: DishView[];
    }
  >;
  total_restaurants: number;
  total_matching_dishes: number;
  filters_applied: {
    cities: string[];
    diet: string;
    avoiding_allergens: string[];
    cuisine: string | null;
    max_price: number | null;
    max_price_source: string | null;
    min_rating: number | null;
    max_eta_minutes: number | null;
    min_spice: number | null;
    max_spice: number | null;
    sort: string;
    eta_measured_to: string;
  };
  understood: {
    mode: string;
    dish_terms: string[];
    cuisines: string[];
    ignored_terms: string[];
    spelling_corrections: Record<string, string>;
  };
  /** Present only when nothing orderable matched. Explains why. */
  no_match?: {
    matched_before_filters: number;
    blocked_by_diet_or_allergy: { count: number; diet: number; allergens: Record<string, number> };
    would_match_if_relaxed: Array<{ filter: string; current: number | boolean; would_match: number }>;
    available_in_other_cities: City[];
  };
  /** Safe dishes offered INSTEAD when nothing matched. Never present these as what the user asked for. */
  alternatives: Array<{
    restaurant: Pick<RestaurantView, "id" | "name" | "cuisine" | "rating" | "accepting_orders">;
    dish: DishView;
  }>;
  notes: string[];
}

export function searchView(result: SearchResult): SearchView {
  const f = result.filters;
  const showBudget = f.maxPrice != null;
  const where = f.cities.length === 1 ? f.cities[0]! : "all cities";
  const orderable = result.restaurants.filter((h) => h.dishCount > 0 && h.acceptingOrders).length;

  const view: SearchView = {
    summary:
      orderable > 0
        ? `${result.totalRestaurants} restaurant${result.totalRestaurants === 1 ? "" : "s"} and ${result.totalDishes} dish${result.totalDishes === 1 ? "" : "es"} match in ${where}.`
        : `Nothing orderable matched in ${where}. See no_match, notes and alternatives.`,
    restaurants: result.restaurants.map((h) => ({
      ...restaurantView(h.restaurant, h),
      match: h.match,
      matching_dish_count: h.dishCount,
      fastest_eta_minutes: h.fastestEtaMinutes,
      matching_dishes: h.dishes.map((d) => dishView(d, { showBudget })),
    })),
    total_restaurants: result.totalRestaurants,
    total_matching_dishes: result.totalDishes,
    filters_applied: {
      cities: f.cities,
      diet: f.diet,
      avoiding_allergens: f.allergens,
      cuisine: f.cuisine,
      max_price: f.maxPrice,
      max_price_source: f.maxPriceSource,
      min_rating: f.minRating,
      max_eta_minutes: f.maxEtaMinutes,
      min_spice: f.minSpice,
      max_spice: f.maxSpice,
      sort: f.sort,
      eta_measured_to: f.etaBasis,
    },
    understood: {
      mode: result.interpretation.mode,
      dish_terms: result.interpretation.dishTerms,
      cuisines: result.interpretation.cuisines,
      ignored_terms: result.interpretation.ignoredTerms,
      spelling_corrections: result.interpretation.corrected,
    },
    alternatives: result.alternatives.map((j) => ({
      restaurant: {
        id: j.restaurant.id,
        name: j.restaurant.name,
        cuisine: j.restaurant.cuisine,
        rating: j.restaurant.rating,
        accepting_orders: true,
      },
      dish: dishView(j, { showBudget }),
    })),
    notes: result.notes,
  };

  if (result.empty) {
    view.no_match = {
      matched_before_filters: result.empty.matchedBeforeFilters,
      blocked_by_diet_or_allergy: result.empty.blockedByProfile,
      would_match_if_relaxed: result.empty.relaxations.map((r) => ({
        filter: r.filter,
        current: r.current,
        would_match: r.wouldMatch,
      })),
      available_in_other_cities: result.empty.availableIn,
    };
  }
  return view;
}

/* -------------------------------------------------------------------------- */
/* Who is asking                                                               */
/* -------------------------------------------------------------------------- */

export function viewerOf(user: UserRow | null): Viewer {
  if (!user) return { profile: null, home: null, budget: null };
  return {
    profile: { diet: user.diet, allergens: user.allergens as Allergen[] },
    home:
      user.city != null && user.lat != null && user.lng != null
        ? { city: user.city as City, point: { lat: user.lat, lng: user.lng } }
        : null,
    budget: user.defaultBudget,
  };
}

export interface DeliveryAddressView {
  line: string | null;
  area: string | null;
  city: string;
}

export function deliveryAddressOf(user: UserRow): DeliveryAddressView | null {
  return user.city != null && user.lat != null && user.lng != null
    ? { line: user.addressLine, area: user.area, city: user.city }
    : null;
}

export interface Notice {
  code: string;
  message: string;
}

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function moneyNotices(total: number, budget: BudgetCheck): Notice[] {
  const notices: Notice[] = [];
  if (!budget.within_budget && budget.limit != null) {
    notices.push({
      code: "OVER_BUDGET",
      message: `The total ${rupees(total)} is ${rupees(budget.over_by)} over the ${budget.source === "request" ? "stated" : "default"} budget of ${rupees(budget.limit)}. Tell the user before going further.`,
    });
  }
  if (total > HIGH_VALUE_THRESHOLD) {
    notices.push({
      code: "HIGH_VALUE",
      message: `The total ${rupees(total)} is above ${rupees(HIGH_VALUE_THRESHOLD)}. Placing it will need the user to confirm a second time.`,
    });
  }
  return notices;
}
