/**
 * Preference memory, the part that needs no storage.
 *
 * "Your usual from Meghana's?" is not something a model should try to
 * remember. It is a fact about the orders table: which basket this user has
 * placed most often, at which restaurant, and when. This file works that out
 * from a list of past orders. It is pure (no database, no clock of its own),
 * so the same history always gives the same answer and every rule is tested.
 *
 * Nothing here is ever a reason to skip a guardrail. A favourite dish that the
 * user has since become allergic to is still refused at the cart.
 */

export interface PastOrderItem {
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  /** 0 to 5, when the dish is still in the catalogue. */
  spiceLevel?: number | null;
}

export interface PastOrder {
  id: string;
  restaurantId: string;
  restaurantName: string;
  placedAt: Date;
  total: number;
  /** Cancelled orders are not evidence of taste: the user did not eat them. */
  cancelled: boolean;
  items: PastOrderItem[];
}

/** One distinct order someone has placed: a restaurant and an exact set of dishes and quantities. */
export interface Basket {
  /** Restaurant id plus the sorted dish quantities. Two orders with the same key are "the same order again". */
  key: string;
  restaurantId: string;
  restaurantName: string;
  items: PastOrderItem[];
  /** What it cost the last time. */
  total: number;
  /** How many times exactly this was ordered. */
  times: number;
  lastOrderId: string;
  lastOrderedAt: Date;
}

export interface FavouriteDish {
  dishId: string;
  name: string;
  restaurantId: string;
  restaurantName: string;
  /** Orders that contained it. */
  times: number;
  portions: number;
  lastOrderedAt: Date;
}

export interface FavouriteRestaurant {
  id: string;
  name: string;
  orders: number;
  lastOrderedAt: Date;
}

export type MealSlot = "breakfast" | "lunch" | "evening snack" | "dinner" | "late night";

export interface TasteProfile {
  /** Orders that count (not cancelled). */
  ordersCounted: number;
  /** A basket ordered at least twice, the most often and then the most recently. Null until something repeats. */
  usual: Basket | null;
  /** The most recent order, whatever it was. */
  lastOrder: Basket | null;
  /** Every distinct basket, best first (most often, then most recent). */
  baskets: Basket[];
  favouriteDishes: FavouriteDish[];
  favouriteRestaurants: FavouriteRestaurant[];
  /** Median order total, in rupees. Null with fewer than two orders. */
  typicalSpend: number | null;
  /** Portion-weighted mean spice level, rounded. Null without enough data. */
  typicalSpice: number | null;
  /** When they usually order, if a pattern shows. */
  usualMeal: MealSlot | null;
}

export const basketKey = (restaurantId: string, items: Array<{ dishId: string; quantity: number }>) =>
  `${restaurantId}|${items
    .map((i) => `${i.dishId}x${i.quantity}`)
    .sort()
    .join(",")}`;

/** The meal a moment falls in, by Indian Standard Time (UTC+5:30, no daylight saving). */
export function mealSlotAt(at: Date): MealSlot {
  const minutes = (((at.getUTCHours() * 60 + at.getUTCMinutes() + 330) % 1440) + 1440) % 1440;
  const hour = minutes / 60;
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "evening snack";
  if (hour >= 19 && hour < 23.5) return "dinner";
  return "late night";
}

const byOftenThenRecent = <T extends { lastOrderedAt: Date }>(count: (x: T) => number) => {
  return (a: T, b: T) => count(b) - count(a) || b.lastOrderedAt.getTime() - a.lastOrderedAt.getTime();
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export function buildTasteProfile(history: PastOrder[]): TasteProfile {
  // Oldest first, so "last" values are simply the ones written last.
  const orders = history.filter((o) => !o.cancelled).sort((a, b) => a.placedAt.getTime() - b.placedAt.getTime());

  const baskets = new Map<string, Basket>();
  const dishes = new Map<string, FavouriteDish>();
  const restaurants = new Map<string, FavouriteRestaurant>();
  const meals = new Map<MealSlot, number>();
  let spiceSum = 0;
  let spicePortions = 0;

  for (const order of orders) {
    const key = basketKey(order.restaurantId, order.items);
    baskets.set(key, {
      key,
      restaurantId: order.restaurantId,
      restaurantName: order.restaurantName,
      items: order.items,
      total: order.total,
      times: (baskets.get(key)?.times ?? 0) + 1,
      lastOrderId: order.id,
      lastOrderedAt: order.placedAt,
    });

    const r = restaurants.get(order.restaurantId);
    restaurants.set(order.restaurantId, {
      id: order.restaurantId,
      name: order.restaurantName,
      orders: (r?.orders ?? 0) + 1,
      lastOrderedAt: order.placedAt,
    });

    for (const item of order.items) {
      const d = dishes.get(item.dishId);
      dishes.set(item.dishId, {
        dishId: item.dishId,
        name: item.name,
        restaurantId: order.restaurantId,
        restaurantName: order.restaurantName,
        times: (d?.times ?? 0) + 1,
        portions: (d?.portions ?? 0) + item.quantity,
        lastOrderedAt: order.placedAt,
      });
      if (typeof item.spiceLevel === "number") {
        spiceSum += item.spiceLevel * item.quantity;
        spicePortions += item.quantity;
      }
    }

    const slot = mealSlotAt(order.placedAt);
    meals.set(slot, (meals.get(slot) ?? 0) + 1);
  }

  const ranked = [...baskets.values()].sort(byOftenThenRecent((b) => b.times));
  const last = orders.at(-1);
  const topMeal = [...meals.entries()].sort((a, b) => b[1] - a[1])[0];

  return {
    ordersCounted: orders.length,
    usual: ranked.find((b) => b.times >= 2) ?? null,
    lastOrder: last ? (baskets.get(basketKey(last.restaurantId, last.items)) ?? null) : null,
    baskets: ranked,
    favouriteDishes: [...dishes.values()].sort(byOftenThenRecent((d) => d.times)).slice(0, 5),
    favouriteRestaurants: [...restaurants.values()].sort(byOftenThenRecent((r) => r.orders)).slice(0, 3),
    typicalSpend: orders.length >= 2 ? median(orders.map((o) => o.total)) : null,
    typicalSpice: spicePortions >= 3 ? Math.round(spiceSum / spicePortions) : null,
    // A pattern needs at least three orders, and more than half of them in the same slot.
    usualMeal: topMeal && orders.length >= 3 && topMeal[1] * 2 > orders.length ? topMeal[0] : null,
  };
}

/**
 * The basket to refill when the user says "the usual": overall, or at one
 * restaurant ("my usual from Chaat Hub"). Overall it is the repeated favourite
 * if there is one, otherwise simply the last order. `why` says which, so the
 * reply can be honest: "your usual" is a claim, "your last order" is a fact.
 */
export function basketToRepeat(
  profile: TasteProfile,
  restaurantId?: string | null,
): { basket: Basket; why: "usual" | "last_order" | "usual_at_restaurant" | "last_at_restaurant" } | null {
  if (restaurantId) {
    const basket = profile.baskets.find((b) => b.restaurantId === restaurantId);
    if (!basket) return null;
    return { basket, why: basket.times >= 2 ? "usual_at_restaurant" : "last_at_restaurant" };
  }
  if (profile.usual) return { basket: profile.usual, why: "usual" };
  if (profile.lastOrder) return { basket: profile.lastOrder, why: "last_order" };
  return null;
}

const NAME_NOISE = new Set(["the", "from", "at", "restaurant", "s", "my", "usual", "order", "place"]);

/**
 * Which restaurant in the user's own history a spoken name means. "Meghana's",
 * "chaat hub" and "R001" all work. Only restaurants they have ordered from are
 * candidates: "the usual from X" cannot mean a place they have never used.
 */
export function matchPastRestaurant(profile: TasteProfile, spoken: string): { id: string; name: string } | null {
  const text = spoken.toLowerCase().trim();
  if (!text) return null;
  const candidates = new Map(profile.baskets.map((b) => [b.restaurantId, b.restaurantName]));
  for (const [id, name] of candidates) {
    if (id.toLowerCase() === text || name.toLowerCase() === text) return { id, name };
  }
  const words = text
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !NAME_NOISE.has(w));
  if (words.length === 0) return null;
  let best: { id: string; name: string; score: number } | null = null;
  for (const [id, name] of candidates) {
    const nameWords = name.toLowerCase().split(/\s+/);
    const score = words.filter((w) => nameWords.includes(w)).length;
    // Every spoken word must be part of the name: "chaat hub" matches "Chaat Hub 1", "chaat palace" does not.
    if (score === words.length && (!best || score > best.score)) best = { id, name, score };
  }
  return best ? { id: best.id, name: best.name } : null;
}
