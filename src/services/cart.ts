import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Db, DbOrTx, Tx } from "@/db/client";
import { cartItems, carts, dishes, restaurants, type DishRow, type RestaurantRow, type UserRow } from "@/db/schema";
import {
  checkDish,
  effectiveAllergens,
  evaluateBudget,
  haversineKm,
  HIGH_VALUE_THRESHOLD,
  isAcceptingOrders,
  judgeDish,
  MAX_CART_LINES,
  MAX_QUANTITY_PER_ITEM,
  normalizeDishId,
  travelMinutes,
  type Allergen,
  type BudgetCheck,
  type VegType,
} from "@/domain";
import { findDishFresh, hoursPolicy, restaurantFacts } from "./catalogue";
import { AppError, badRequest, conflict, notFound } from "./errors";
import { newId } from "./ids";
import { dietaryProfileOf } from "./profile";
import {
  blockedReasons,
  deliveryAddressOf,
  dishView,
  moneyNotices,
  restaurantView,
  rupees,
  viewerOf,
  type DeliveryAddressView,
  type DishView,
  type Notice,
  type RestaurantView,
} from "./views";

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

export interface CartLineView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  spice_level: number;
  allergens: Allergen[];
  prep_minutes: number;
  safe_for_you: boolean;
  blocked_reasons?: Array<{ code: string; message: string }>;
}

export interface CartView {
  is_empty: boolean;
  /** A cart holds dishes from one restaurant at a time. Null while empty. */
  restaurant: RestaurantView | null;
  items: CartLineView[];
  /** Total number of portions (sum of quantities). */
  item_count: number;
  subtotal: number;
  /** Twiggy charges no delivery fee and no extra taxes: total equals subtotal. */
  delivery_fee: number;
  total: number;
  currency: "INR";
  delivery: {
    to: DeliveryAddressView;
    distance_km: number;
    /** The slowest dish: the kitchen cooks an order in parallel. */
    prep_minutes: number;
    travel_minutes: number;
    eta_minutes: number;
  } | null;
  budget: BudgetCheck;
  /** True when the total is above ₹2,000 or over budget: placing it will take a second, explicit yes from the user. */
  needs_second_confirmation: boolean;
  /** Things the user should be told (over budget, high value, closed restaurant, no address...). */
  notices: Notice[];
}

/** The cart as stored, with the catalogue rows it points at. */
export interface CartState {
  cartId: string | null;
  restaurant: RestaurantRow | null;
  lines: Array<{ dish: DishRow; quantity: number }>;
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                     */
/* -------------------------------------------------------------------------- */

export async function loadCartState(db: DbOrTx, userId: string): Promise<CartState> {
  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId));
  if (!cart) return { cartId: null, restaurant: null, lines: [] };

  const rows = await db
    .select({ dish: dishes, quantity: cartItems.quantity })
    .from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(cartItems.addedAt, cartItems.dishId);

  let restaurant: RestaurantRow | null = null;
  if (cart.restaurantId && rows.length > 0) {
    [restaurant = null] = await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId));
  }
  return { cartId: cart.id, restaurant, lines: rows };
}

export const cartTotal = (state: CartState) => state.lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);

/**
 * A fingerprint of exactly what would be ordered: restaurant, dishes,
 * quantities and prices. preview_order stores it; place_order recomputes it.
 * If anything changed in between, the fingerprints differ and the order is
 * refused: the user never pays for a cart they were not shown.
 */
export function cartHash(state: CartState): string {
  const lines = state.lines
    .map((l) => `${l.dish.id}x${l.quantity}@${l.dish.price}`)
    .sort()
    .join(",");
  return createHash("sha256")
    .update(`${state.restaurant?.id ?? "-"}|${lines}`)
    .digest("hex");
}

export function buildCartView(state: CartState, user: UserRow, now: Date, requestBudget?: number | null): CartView {
  const viewer = viewerOf(user);
  const profile = dietaryProfileOf(user);
  const notices: Notice[] = [];

  const items: CartLineView[] = state.lines.map(({ dish, quantity }) => {
    const verdict = checkDish(dish, profile);
    const line: CartLineView = {
      dish_id: dish.id,
      name: dish.name,
      quantity,
      unit_price: dish.price,
      line_total: dish.price * quantity,
      veg_type: dish.vegType,
      spice_level: dish.spiceLevel,
      allergens: effectiveAllergens(dish),
      prep_minutes: dish.prepMinutes,
      safe_for_you: verdict.allowed,
    };
    if (!verdict.allowed) {
      line.blocked_reasons = blockedReasons(verdict);
      notices.push({
        code: "BLOCKED_ITEM",
        message: `${verdict.violations.map((v) => v.message).join(" ")} Remove it before ordering.`,
      });
    }
    return line;
  });

  const total = cartTotal(state);
  const budget = evaluateBudget(total, requestBudget, user.defaultBudget);
  const address = deliveryAddressOf(user);

  let restaurant: RestaurantView | null = null;
  let delivery: CartView["delivery"] = null;
  if (state.restaurant && items.length > 0) {
    const facts = restaurantFacts(state.restaurant, viewer, now);
    restaurant = restaurantView(state.restaurant, facts);
    if (!facts.acceptingOrders) {
      notices.push({
        code: "RESTAURANT_CLOSED",
        message: `${state.restaurant.name} is closed and cannot take this order.`,
      });
    }
    if (address && viewer.home) {
      if (facts.deliverable) {
        const prep = Math.max(...state.lines.map((l) => l.dish.prepMinutes));
        delivery = {
          to: address,
          distance_km: facts.distanceKm,
          prep_minutes: prep,
          travel_minutes: facts.travelMinutes,
          eta_minutes: prep + facts.travelMinutes,
        };
      } else {
        notices.push({
          code: "OUTSIDE_DELIVERY_AREA",
          message: `${state.restaurant.name} is in ${state.restaurant.city} and cannot deliver to ${viewer.home.city}.`,
        });
      }
    } else {
      notices.push({
        code: "ADDRESS_REQUIRED",
        message: "No delivery address on the profile yet. One is needed before ordering.",
      });
    }
  }

  if (items.length > 0) notices.push(...moneyNotices(total, budget));

  return {
    is_empty: items.length === 0,
    restaurant,
    items,
    item_count: items.reduce((n, i) => n + i.quantity, 0),
    subtotal: total,
    delivery_fee: 0,
    total,
    currency: "INR",
    delivery,
    budget,
    needs_second_confirmation: items.length > 0 && (total > HIGH_VALUE_THRESHOLD || !budget.within_budget),
    notices,
  };
}

export async function viewCart(db: Db, user: UserRow, now = new Date()): Promise<CartView> {
  return buildCartView(await loadCartState(db, user.id), user, now);
}

/* -------------------------------------------------------------------------- */
/* Changing                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Runs `fn` with the user's cart row locked.
 *
 * Two requests changing the same cart at once (a double tap, an agent calling
 * two tools in parallel) are forced into a queue by `SELECT ... FOR UPDATE`,
 * so neither can act on a stale view of the cart.
 */
async function withLockedCart<T>(
  db: Db,
  userId: string,
  now: Date,
  fn: (tx: Tx, cartId: string, state: CartState) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx
      .insert(carts)
      .values({ id: newId("crt"), userId, updatedAt: now })
      .onConflictDoNothing({ target: carts.userId });
    const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
    const state = await loadCartState(tx, userId);
    return fn(tx, cart!.id, state);
  });
}

export async function lockCart(tx: Tx, userId: string): Promise<CartState> {
  await tx.select({ id: carts.id }).from(carts).where(eq(carts.userId, userId)).for("update");
  return loadCartState(tx, userId);
}

export async function emptyCart(tx: Tx, cartId: string, now: Date): Promise<void> {
  await tx.delete(cartItems).where(eq(cartItems.cartId, cartId));
  await tx.update(carts).set({ restaurantId: null, updatedAt: now }).where(eq(carts.id, cartId));
}

function parseDishId(input: unknown): string {
  const id = normalizeDishId(input);
  if (!id)
    throw notFound(
      "DISH_NOT_FOUND",
      `"${String(input)}" is not a dish id. Dish ids look like D0001; get them from search_restaurants or get_menu.`,
    );
  return id;
}

function parseQuantity(input: unknown, min: number): number {
  const q = input === undefined || input === null ? 1 : Number(input);
  if (!Number.isInteger(q) || q < min || q > MAX_QUANTITY_PER_ITEM) {
    throw badRequest("INVALID_QUANTITY", `Quantity must be a whole number from ${min} to ${MAX_QUANTITY_PER_ITEM}.`);
  }
  return q;
}

export interface AddToCartInput {
  dish_id: string;
  quantity?: number;
  /** Empty the cart first if it holds dishes from another restaurant. */
  replace_cart?: boolean;
}

export interface CartChangeView {
  /** What this call did, in one sentence. */
  message: string;
  cart: CartView;
}

/**
 * Adds a dish to the cart, or refuses.
 *
 * This is the choke point for the guardrails. Whatever an agent was told,
 * tricked into, or decided by itself, a dish that breaks the user's diet or
 * contains one of their allergens does not get past here, and neither does a
 * dish from a closed restaurant. The checks are re-run at preview and at
 * placement, because a profile can change after a dish was added.
 */
export async function addToCart(
  db: Db,
  user: UserRow,
  input: AddToCartInput,
  now = new Date(),
): Promise<CartChangeView> {
  const dishId = parseDishId(input.dish_id);
  const quantity = parseQuantity(input.quantity, 1);

  return withLockedCart(db, user.id, now, async (tx, cartId, state) => {
    const found = await findDishFresh(tx, dishId);
    if (!found)
      throw notFound("DISH_NOT_FOUND", `No dish with id ${dishId}. Get dish ids from search_restaurants or get_menu.`);
    const { dish, restaurant } = found;
    const viewer = viewerOf(user);

    if (!isAcceptingOrders(restaurant, hoursPolicy(now))) {
      throw conflict(
        "RESTAURANT_CLOSED",
        `${restaurant.name} (${restaurant.id}) is closed and cannot take orders. Nothing was added.`,
        {
          restaurant_id: restaurant.id,
        },
      );
    }

    if (viewer.home && viewer.home.city !== restaurant.city) {
      throw conflict(
        "OUTSIDE_DELIVERY_AREA",
        `${restaurant.name} is in ${restaurant.city}, but the delivery address is in ${viewer.home.city}. Twiggy delivers within a city. Nothing was added.`,
        { restaurant_city: restaurant.city, delivery_city: viewer.home.city },
      );
    }

    const verdict = checkDish(dish, dietaryProfileOf(user));
    if (!verdict.allowed) {
      const alternatives = await safeAlternatives(tx, user, dish, restaurant, now);
      throw new AppError(
        verdict.violations[0]!.code,
        422,
        `${verdict.violations.map((v) => v.message).join(" ")} It was NOT added to the cart.` +
          (alternatives.length > 0
            ? " Safe alternatives from the same restaurant are listed in details.safe_alternatives."
            : ""),
        { dish_id: dish.id, violations: verdict.violations, safe_alternatives: alternatives },
      );
    }

    let lines = state.lines;
    let replaced = false;
    if (state.restaurant && state.restaurant.id !== restaurant.id && lines.length > 0) {
      if (!input.replace_cart) {
        throw conflict(
          "CART_RESTAURANT_MISMATCH",
          `The cart already has dishes from ${state.restaurant.name}. A cart holds one restaurant at a time. ` +
            `Ask the user whether to start a new cart; if yes, call again with replace_cart: true. Nothing was added.`,
          {
            cart_restaurant: { id: state.restaurant.id, name: state.restaurant.name },
            requested_restaurant: { id: restaurant.id, name: restaurant.name },
          },
        );
      }
      await tx.delete(cartItems).where(eq(cartItems.cartId, cartId));
      lines = [];
      replaced = true;
    }

    const existing = lines.find((l) => l.dish.id === dish.id);
    const newQuantity = (existing?.quantity ?? 0) + quantity;
    if (newQuantity > MAX_QUANTITY_PER_ITEM) {
      throw badRequest(
        "INVALID_QUANTITY",
        `That would make ${newQuantity} of ${dish.name}; the most per dish is ${MAX_QUANTITY_PER_ITEM}.`,
      );
    }
    if (!existing && lines.length >= MAX_CART_LINES) {
      throw badRequest("CART_FULL", `A cart can hold at most ${MAX_CART_LINES} different dishes.`);
    }

    await tx
      .insert(cartItems)
      .values({ cartId, dishId: dish.id, quantity, addedAt: now })
      .onConflictDoUpdate({
        target: [cartItems.cartId, cartItems.dishId],
        set: { quantity: sql`${cartItems.quantity} + ${quantity}` },
      });
    await tx.update(carts).set({ restaurantId: restaurant.id, updatedAt: now }).where(eq(carts.id, cartId));

    const cart = buildCartView(await loadCartState(tx, user.id), user, now);
    return {
      message:
        `Added ${quantity} x ${dish.name} from ${restaurant.name}` +
        (existing ? ` (now ${newQuantity})` : "") +
        (replaced ? `; the previous cart from ${state.restaurant!.name} was cleared` : "") +
        `. Cart total ${rupees(cart.total)}.`,
      cart,
    };
  });
}

/** Up to four dishes the user CAN eat from the same restaurant, most similar first. */
async function safeAlternatives(
  tx: DbOrTx,
  user: UserRow,
  blocked: DishRow,
  restaurant: RestaurantRow,
  now: Date,
): Promise<DishView[]> {
  if (!isAcceptingOrders(restaurant, hoursPolicy(now))) return [];
  const siblings = await tx.select().from(dishes).where(eq(dishes.restaurantId, restaurant.id));
  const viewer = viewerOf(user);
  const words = new Set(
    blocked.name
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length > 2),
  );
  const overlap = (name: string) =>
    name
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => words.has(w)).length;
  const seen = new Set<string>();
  return siblings
    .filter((d) => d.id !== blocked.id)
    .map((d) => judgeDish(d, restaurant, viewer))
    .filter((j) => j.verdict.allowed && j.withinBudget)
    .sort((a, b) => overlap(b.dish.name) - overlap(a.dish.name) || b.dish.rating - a.dish.rating)
    .filter((j) => (seen.has(j.dish.name) ? false : (seen.add(j.dish.name), true)))
    .slice(0, 4)
    .map((j) => dishView(j));
}

/** Sets the quantity of a dish already in the cart. Zero removes it. */
export async function setCartItemQuantity(
  db: Db,
  user: UserRow,
  dishIdInput: string,
  quantityInput: number,
  now = new Date(),
): Promise<CartChangeView> {
  const dishId = parseDishId(dishIdInput);
  const quantity = parseQuantity(quantityInput, 0);

  return withLockedCart(db, user.id, now, async (tx, cartId, state) => {
    const line = state.lines.find((l) => l.dish.id === dishId);
    if (!line) {
      throw notFound(
        "ITEM_NOT_IN_CART",
        `${dishId} is not in the cart. The cart has: ${state.lines.map((l) => `${l.dish.name} (${l.dish.id})`).join(", ") || "nothing"}.`,
        {
          cart_dish_ids: state.lines.map((l) => l.dish.id),
        },
      );
    }
    if (quantity === 0) {
      await tx.delete(cartItems).where(and(eq(cartItems.cartId, cartId), eq(cartItems.dishId, dishId)));
      if (state.lines.length === 1)
        await tx.update(carts).set({ restaurantId: null, updatedAt: now }).where(eq(carts.id, cartId));
    } else {
      await tx
        .update(cartItems)
        .set({ quantity })
        .where(and(eq(cartItems.cartId, cartId), eq(cartItems.dishId, dishId)));
    }
    await tx.update(carts).set({ updatedAt: now }).where(eq(carts.id, cartId));

    const cart = buildCartView(await loadCartState(tx, user.id), user, now);
    return {
      message:
        quantity === 0
          ? `Removed ${line.dish.name}. Cart total ${rupees(cart.total)}.`
          : `${line.dish.name} is now x ${quantity}. Cart total ${rupees(cart.total)}.`,
      cart,
    };
  });
}

export async function clearCart(db: Db, user: UserRow, now = new Date()): Promise<CartChangeView> {
  return withLockedCart(db, user.id, now, async (tx, cartId) => {
    await emptyCart(tx, cartId, now);
    return { message: "The cart is now empty.", cart: buildCartView(await loadCartState(tx, user.id), user, now) };
  });
}

/** Straight-line distance and travel time from a restaurant to a saved delivery point. */
export function deliveryLeg(restaurant: RestaurantRow, point: { lat: number; lng: number }) {
  const km = haversineKm(restaurant, point);
  return { distanceKm: Math.round(km * 10) / 10, travelMinutes: travelMinutes(km) };
}
