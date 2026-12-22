import { eq } from "drizzle-orm";
import { config } from "@/config";
import type { Db, DbOrTx } from "@/db/client";
import { dishes, restaurants, type DishRow, type RestaurantRow, type UserRow } from "@/db/schema";
import {
  dropoffFor,
  haversineKm,
  isAcceptingOrders,
  istMinuteOfDay,
  judgeDish,
  normalizeAllergens,
  normalizeDiet,
  normalizeRestaurantId,
  resolveCity,
  searchCatalogue,
  SORTS,
  travelMinutes,
  type Allergen,
  type Catalogue,
  type Diet,
  type SearchOptions,
  type SearchSort,
  type Viewer,
} from "@/domain";
import { badRequest, notFound } from "./errors";
import {
  dishView,
  restaurantView,
  searchView,
  viewerOf,
  type DishView,
  type RestaurantView,
  type SearchView,
} from "./views";

/* -------------------------------------------------------------------------- */
/* Reading the catalogue                                                       */
/* -------------------------------------------------------------------------- */

interface Loaded extends Catalogue {
  restaurants: RestaurantRow[];
  dishes: DishRow[];
  restaurantById: Map<string, RestaurantRow>;
  dishById: Map<string, DishRow>;
  dishesByRestaurant: Map<string, DishRow[]>;
  loadedAt: number;
}

/**
 * The catalogue (120 restaurants, 3,000 dishes) never changes while the app
 * runs, and search has to score every dish in a city. So it is read once and
 * kept in memory for a minute at a time: search and menus then cost no
 * database round trip.
 *
 * Reads only. Everything that changes state (cart, orders) re-reads the rows
 * it depends on from the database inside its own transaction.
 */
const cache = new WeakMap<object, Promise<Loaded>>();

export async function getCatalogue(db: Db): Promise<Loaded> {
  const cached = cache.get(db);
  if (cached) {
    const loaded = await cached;
    if (Date.now() - loaded.loadedAt < config.catalogueCacheSeconds() * 1000) return loaded;
  }
  const fresh = (async (): Promise<Loaded> => {
    const [rs, ds] = await Promise.all([db.select().from(restaurants), db.select().from(dishes)]);
    const dishesByRestaurant = new Map<string, DishRow[]>(rs.map((r) => [r.id, []]));
    for (const d of ds) dishesByRestaurant.get(d.restaurantId)?.push(d);
    return {
      restaurants: rs,
      dishes: ds,
      restaurantById: new Map(rs.map((r) => [r.id, r])),
      dishById: new Map(ds.map((d) => [d.id, d])),
      dishesByRestaurant,
      loadedAt: Date.now(),
    };
  })();
  cache.set(db, fresh);
  fresh.catch(() => cache.delete(db));
  return fresh;
}

export const invalidateCatalogueCache = (db: Db) => void cache.delete(db);

/** Whether opening hours are enforced, and against which minute of the IST day. */
export function hoursPolicy(now: Date): SearchOptions {
  return { enforceHoursAt: config.enforceOpenHours() ? { minuteOfDay: istMinuteOfDay(now) } : null };
}

/** A dish with its restaurant, straight from the database (not the cache). For write paths. */
export async function findDishFresh(
  db: DbOrTx,
  dishId: string,
): Promise<{ dish: DishRow; restaurant: RestaurantRow } | null> {
  const [row] = await db
    .select({ dish: dishes, restaurant: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(dishes.id, dishId));
  return row ?? null;
}

export function restaurantFacts(restaurant: RestaurantRow, viewer: Viewer, now: Date) {
  const drop = dropoffFor(viewer, restaurant.city);
  const km = haversineKm(restaurant, drop.point);
  return {
    distanceKm: Math.round(km * 10) / 10,
    travelMinutes: travelMinutes(km),
    acceptingOrders: isAcceptingOrders(restaurant, hoursPolicy(now)),
    deliverable: !viewer.home || viewer.home.city === restaurant.city,
  };
}

/* -------------------------------------------------------------------------- */
/* Search                                                                      */
/* -------------------------------------------------------------------------- */

/** Search input as it arrives from REST or MCP: loose types, snake_case. */
export interface SearchInput {
  query?: string;
  city?: string;
  cuisine?: string;
  diet?: string;
  veg_only?: boolean;
  exclude_allergens?: readonly string[];
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  include_unsafe?: boolean;
  ignore_budget?: boolean;
  include_closed?: boolean;
  sort?: string;
  limit?: number;
  dishes_per_restaurant?: number;
}

export async function searchRestaurants(
  db: Db,
  user: UserRow | null,
  input: SearchInput,
  now = new Date(),
): Promise<SearchView> {
  let city;
  if (input.city?.trim()) {
    city = resolveCity(input.city);
    if (!city) {
      throw badRequest(
        "UNSUPPORTED_CITY",
        `Twiggy does not deliver in "${input.city.trim()}". Served cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.`,
      );
    }
  }
  let diet: Diet | undefined;
  if (input.diet?.trim()) {
    diet = normalizeDiet(input.diet) ?? undefined;
    if (!diet) throw badRequest("INVALID_DIET", `Unknown diet "${input.diet}". Use veg, jain, eggetarian or nonveg.`);
  }
  const extra = normalizeAllergens(input.exclude_allergens);
  const sort = input.sort && (SORTS as readonly string[]).includes(input.sort) ? (input.sort as SearchSort) : undefined;

  const catalogue = await getCatalogue(db);
  const result = searchCatalogue(
    catalogue,
    viewerOf(user),
    {
      query: input.query,
      city: city ?? undefined,
      cuisine: input.cuisine,
      diet,
      vegOnly: input.veg_only,
      excludeAllergens: extra.known as Allergen[],
      maxPrice: input.max_price,
      minRating: input.min_rating,
      maxEtaMinutes: input.max_eta_minutes,
      minSpice: input.min_spice,
      maxSpice: input.max_spice,
      includeUnsafe: input.include_unsafe,
      ignoreBudget: input.ignore_budget,
      includeClosed: input.include_closed,
      sort,
      limit: input.limit,
      dishesPerRestaurant: input.dishes_per_restaurant,
    },
    hoursPolicy(now),
  );

  const view = searchView(result);
  if (extra.unknown.length > 0) {
    view.notes.push(
      `Cannot check for: ${extra.unknown.join(", ")}. Twiggy only has labels for dairy, gluten, soy, peanut, tree_nut, egg and shellfish.`,
    );
  }
  if (user && user.allergenNotes.length > 0) {
    view.notes.push(
      `The user also mentioned allergies Twiggy has no labels for (${user.allergenNotes.join(", ")}). These cannot be verified; say so.`,
    );
  }
  return view;
}

/* -------------------------------------------------------------------------- */
/* Menu                                                                        */
/* -------------------------------------------------------------------------- */

export interface MenuView {
  restaurant: RestaurantView;
  /** Every dish, safe ones first. Dishes with safe_for_you false cannot be added to the cart. */
  dishes: DishView[];
  counts: { total: number; safe_for_you: number; blocked: number; shown: number };
  notes: string[];
}

export interface MenuInput {
  /** Hide dishes the user cannot eat instead of flagging them. */
  only_safe?: boolean;
  max_price?: number;
  veg_only?: boolean;
}

export async function getMenu(
  db: Db,
  user: UserRow | null,
  restaurantIdInput: string,
  input: MenuInput = {},
  now = new Date(),
): Promise<MenuView> {
  const restaurantId = normalizeRestaurantId(restaurantIdInput);
  const catalogue = await getCatalogue(db);
  const restaurant = restaurantId ? catalogue.restaurantById.get(restaurantId) : undefined;
  if (!restaurant) {
    throw notFound(
      "RESTAURANT_NOT_FOUND",
      `No restaurant with id "${String(restaurantIdInput).trim()}". Restaurant ids look like R001. Use search_restaurants to find one.`,
    );
  }

  const viewer = viewerOf(user);
  const facts = restaurantFacts(restaurant, viewer, now);
  const profile = viewer.profile ?? { diet: "nonveg" as const, allergens: [] };
  const effective = input.veg_only && profile.diet === "nonveg" ? { ...profile, diet: "veg" as const } : profile;
  const priceCeiling = input.max_price ?? viewer.budget;

  const all = (catalogue.dishesByRestaurant.get(restaurant.id) ?? []).map((d) =>
    judgeDish(d, restaurant, viewer, effective, priceCeiling),
  );
  const safeCount = all.filter((j) => j.verdict.allowed).length;

  const shown = all
    .filter((j) => (input.only_safe ? j.verdict.allowed : true))
    .filter((j) => (input.max_price != null ? j.dish.price <= input.max_price : true))
    .sort(
      (a, b) =>
        Number(b.verdict.allowed) - Number(a.verdict.allowed) ||
        b.dish.rating - a.dish.rating ||
        a.dish.id.localeCompare(b.dish.id),
    );

  const notes: string[] = [];
  if (!facts.acceptingOrders) notes.push(`${restaurant.name} is closed and cannot take orders right now.`);
  if (!facts.deliverable && viewer.home) {
    notes.push(
      `${restaurant.name} is in ${restaurant.city}; the delivery address is in ${viewer.home.city}. It cannot deliver there.`,
    );
  }
  if (all.length - safeCount > 0) {
    notes.push(
      `${all.length - safeCount} of ${all.length} dishes break the user's diet or contain their allergens. They are flagged safe_for_you: false and will be refused by add_to_cart.`,
    );
  }

  return {
    restaurant: restaurantView(restaurant, facts),
    dishes: shown.map((j) => dishView(j, { showBudget: priceCeiling != null })),
    counts: { total: all.length, safe_for_you: safeCount, blocked: all.length - safeCount, shown: shown.length },
    notes,
  };
}
