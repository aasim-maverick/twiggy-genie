/**
 * Makes tool arguments forgiving before they are validated.
 *
 * The contract fixes the tool NAMES, not their parameter names. A client
 * written against someone else's guess might send `dishId`, `id` or `qty`,
 * or a quantity as the string "2". None of that should fail an order, so
 * arguments are normalised here, in one place, on their way in:
 *   - camelCase and kebab-case keys become snake_case;
 *   - well-known aliases map to the canonical name for that tool;
 *   - numbers and booleans sent as strings are converted, ids sent as numbers become strings.
 * A canonical key that is already present is never overwritten by an alias.
 */

const GLOBAL_ALIASES: Record<string, string> = {
  restaurant: "restaurant_id",
  restaurantid: "restaurant_id",
  dish: "dish_id",
  dishid: "dish_id",
  item: "dish_id",
  item_id: "dish_id",
  itemid: "dish_id",
  menu_item_id: "dish_id",
  qty: "quantity",
  count: "quantity",
  amount: "quantity",
  order: "order_id",
  orderid: "order_id",
  confirmation: "confirmation_id",
  confirmationid: "confirmation_id",
  confirmation_token: "confirmation_id",
  confirm_id: "confirmation_id",
  preview_id: "confirmation_id",
  reconfirmation: "reconfirmation_code",
  reconfirm_code: "reconfirmation_code",
  q: "query",
  search: "query",
  text: "query",
  keyword: "query",
  keywords: "query",
  term: "query",
  location: "city",
  veg: "veg_only",
  vegetarian: "veg_only",
  vegetarian_only: "veg_only",
  price_max: "max_price",
  max_budget: "max_price",
  rating_min: "min_rating",
  rating: "min_rating",
  max_eta: "max_eta_minutes",
  eta: "max_eta_minutes",
  max_delivery_time: "max_eta_minutes",
  max_delivery_minutes: "max_eta_minutes",
  allergens: "exclude_allergens",
  avoid_allergens: "exclude_allergens",
  budget: "max_total",
  replace: "replace_cart",
};

/** What a bare `id` means depends on the tool. */
const ID_MEANS: Record<string, string> = {
  get_menu: "restaurant_id",
  add_to_cart: "dish_id",
  update_cart_item: "dish_id",
  remove_from_cart: "dish_id",
  place_order: "confirmation_id",
  track_order: "order_id",
  cancel_order: "order_id",
};

/** Where the same word means something different for one tool. */
const TOOL_ALIASES: Record<string, Record<string, string>> = {
  // In search, "budget" is a per-dish price ceiling; in preview_order it is the order total.
  search_restaurants: { budget: "max_price" },
  // reorder takes a restaurant NAME or id, so the global "restaurant -> restaurant_id" rule must not apply.
  reorder: {
    restaurant: "restaurant",
    restaurant_id: "restaurant",
    restaurantid: "restaurant",
    restaurant_name: "restaurant",
    name: "restaurant",
    from: "restaurant",
    id: "order_id",
  },
  // Here "text" is the preference itself, not a search query.
  remember_preference: { text: "text", preference: "text", note: "text", content: "text", type: "kind" },
  forget_preference: { id: "id", preference_id: "id", note_id: "id" },
};

const NUMBERS = new Set([
  "quantity",
  "max_price",
  "min_rating",
  "max_eta_minutes",
  "min_spice",
  "max_spice",
  "limit",
  "dishes_per_restaurant",
  "max_total",
]);
const BOOLEANS = new Set([
  "veg_only",
  "replace_cart",
  "only_safe",
  "include_unsafe",
  "ignore_budget",
  "include_closed",
]);
const STRINGS = new Set([
  "restaurant_id",
  "dish_id",
  "order_id",
  "confirmation_id",
  "reconfirmation_code",
  "query",
  "city",
]);
const LISTS = new Set(["exclude_allergens"]);

const toSnake = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();

export function normalizeToolArguments(tool: string, raw: unknown): Record<string, unknown> {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return {};

  const resolve = (key: string): string =>
    TOOL_ALIASES[tool]?.[key] ?? (key === "id" ? ID_MEANS[tool] : undefined) ?? GLOBAL_ALIASES[key] ?? key;

  // A value given under the real parameter name always wins over one that only
  // arrives there after renaming, so an alias can never displace it.
  const out: Record<string, unknown> = {};
  const entries = Object.entries(raw as Record<string, unknown>).map(([key, value]) => {
    const target = resolve(toSnake(key));
    return { target, value, exact: target === key };
  });
  for (const wantExact of [true, false]) {
    for (const { target, value, exact } of entries) {
      if (exact === wantExact && !(target in out)) out[target] = value;
    }
  }

  for (const [key, value] of Object.entries(out)) {
    if (value === null) {
      delete out[key]; // "not given", for every optional parameter
    } else if (NUMBERS.has(key) && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      out[key] = Number(value);
    } else if (BOOLEANS.has(key) && typeof value === "string") {
      const v = value.trim().toLowerCase();
      if (["true", "yes", "1"].includes(v)) out[key] = true;
      else if (["false", "no", "0"].includes(v)) out[key] = false;
    } else if (STRINGS.has(key) && typeof value === "number") {
      out[key] = String(value);
    } else if (LISTS.has(key) && typeof value === "string") {
      out[key] = value
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return out;
}
