import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { orderItems, orders, preferenceNotes, PREFERENCE_KINDS, type PreferenceKind, type UserRow } from "@/db/schema";
import {
  basketKey,
  basketToRepeat,
  buildTasteProfile,
  checkDish,
  isAcceptingOrders,
  matchPastRestaurant,
  normalizeRestaurantId,
  sanitizeUntrustedText,
  type Basket,
  type MealSlot,
  type PastOrder,
  type TasteProfile,
} from "@/domain";
import { addToCart, clearCart, viewCart, type CartView } from "./cart";
import { getCatalogue, hoursPolicy } from "./catalogue";
import { AppError, badRequest, conflict, notFound } from "./errors";
import { newId } from "./ids";
import { dietaryProfileOf } from "./profile";
import { rupees, viewerOf } from "./views";

/**
 * Preference memory (G2).
 *
 * Two kinds of memory, kept apart on purpose:
 *
 *   habits  worked out from the orders table every time they are asked for
 *           (see src/domain/taste.ts). Nothing is stored, so they cannot go
 *           stale and cannot be tampered with: they are the order history.
 *   notes   short sentences the user said about their taste, stored in
 *           `preference_notes`, listed on the profile page, deletable.
 *
 * Neither can loosen a rule. `reorder` refills a cart from a past order by
 * calling `addToCart` for each dish, so an old favourite that now breaks the
 * diet, contains a new allergen or comes from a closed kitchen is skipped
 * with the reason, exactly as if it had been asked for by hand.
 */

/** How far back habits look. Plenty for a pattern, and bounded. */
const HISTORY_LIMIT = 60;
export const MAX_NOTES = 30;
export const MAX_NOTE_CHARS = 140;

export interface BasketView {
  /** The most recent order with exactly these dishes. Pass it to reorder. */
  order_id: string;
  restaurant: { id: string; name: string };
  items: Array<{ dish_id: string; name: string; quantity: number }>;
  /** What it cost then. Prices may have changed; the cart shows today's. */
  total_then: number;
  times_ordered: number;
  last_ordered_at: string;
  /** False when nothing in it can be ordered today (closed, another city, now unsafe). */
  can_reorder: boolean;
  /** Why some or all of it cannot be reordered, in plain words. */
  problems: string[];
}

export interface NoteView {
  id: string;
  kind: PreferenceKind;
  text: string;
  created_at: string;
}

export interface PreferencesView {
  /** One paragraph an assistant can read out. */
  summary: string;
  orders_counted: number;
  /** An order placed at least twice. Null until something repeats. */
  usual: BasketView | null;
  last_order: BasketView | null;
  favourite_dishes: Array<{
    dish_id: string;
    name: string;
    restaurant: { id: string; name: string };
    times_ordered: number;
    last_ordered_at: string;
    /** Orderable today: the kitchen is open, delivers here, and the dish fits the current profile. */
    available_now: boolean;
  }>;
  favourite_restaurants: Array<{ id: string; name: string; orders: number; accepting_orders: boolean }>;
  typical_spend: number | null;
  typical_spice: number | null;
  usual_meal: MealSlot | null;
  notes: NoteView[];
}

/* -------------------------------------------------------------------------- */
/* Habits                                                                      */
/* -------------------------------------------------------------------------- */

async function loadHistory(db: Db, user: UserRow): Promise<PastOrder[]> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(HISTORY_LIMIT);
  if (rows.length === 0) return [];
  const items = await db
    .select()
    .from(orderItems)
    .where(
      inArray(
        orderItems.orderId,
        rows.map((o) => o.id),
      ),
    );
  const { dishById } = await getCatalogue(db);
  return rows.map((o) => ({
    id: o.id,
    restaurantId: o.restaurantId,
    restaurantName: o.restaurantName,
    placedAt: o.placedAt,
    total: o.total,
    cancelled: o.cancelledAt !== null,
    items: items
      .filter((i) => i.orderId === o.id)
      .map((i) => ({
        dishId: i.dishId,
        name: i.name,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        spiceLevel: dishById.get(i.dishId)?.spiceLevel ?? null,
      })),
  }));
}

export async function getTasteProfile(db: Db, user: UserRow): Promise<TasteProfile> {
  return buildTasteProfile(await loadHistory(db, user));
}

interface Judged {
  ok: boolean;
  code?: string;
  message?: string;
}

/** Could this dish go into this user's cart right now? The same four questions add_to_cart asks. */
async function judge(db: Db, user: UserRow, dishId: string, now: Date): Promise<Judged> {
  const catalogue = await getCatalogue(db);
  const dish = catalogue.dishById.get(dishId);
  const restaurant = dish ? catalogue.restaurantById.get(dish.restaurantId) : undefined;
  if (!dish || !restaurant) return { ok: false, code: "DISH_NOT_FOUND", message: "is no longer on the menu" };
  if (!isAcceptingOrders(restaurant, hoursPolicy(now)))
    return { ok: false, code: "RESTAURANT_CLOSED", message: `${restaurant.name} is closed` };
  const home = viewerOf(user).home;
  if (home && home.city !== restaurant.city)
    return {
      ok: false,
      code: "OUTSIDE_DELIVERY_AREA",
      message: `${restaurant.name} is in ${restaurant.city}, and the delivery address is in ${home.city}`,
    };
  const verdict = checkDish(dish, dietaryProfileOf(user));
  if (!verdict.allowed)
    return {
      ok: false,
      code: verdict.violations[0]!.code,
      message: verdict.violations.map((v) => v.message).join(" "),
    };
  return { ok: true };
}

async function basketView(db: Db, user: UserRow, basket: Basket, now: Date): Promise<BasketView> {
  const verdicts = await Promise.all(basket.items.map((i) => judge(db, user, i.dishId, now)));
  const problems = [
    ...new Set(
      basket.items.flatMap((item, i) =>
        verdicts[i]!.ok
          ? []
          : [
              verdicts[i]!.code === "RESTAURANT_CLOSED" || verdicts[i]!.code === "OUTSIDE_DELIVERY_AREA"
                ? `${verdicts[i]!.message}.`
                : `${item.name}: ${verdicts[i]!.message}`,
            ],
      ),
    ),
  ];
  return {
    order_id: basket.lastOrderId,
    restaurant: { id: basket.restaurantId, name: basket.restaurantName },
    items: basket.items.map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity })),
    total_then: basket.total,
    times_ordered: basket.times,
    last_ordered_at: basket.lastOrderedAt.toISOString(),
    can_reorder: verdicts.some((v) => v.ok),
    problems,
  };
}

const basketLine = (b: BasketView) =>
  `${b.items.map((i) => `${i.quantity} x ${i.name}`).join(", ")} from ${b.restaurant.name}`;

function summarise(view: Omit<PreferencesView, "summary">): string {
  if (view.orders_counted === 0 && view.notes.length === 0)
    return "No order history and no saved preferences yet. There is no usual to offer.";
  const parts: string[] = [];
  if (view.usual) parts.push(`Usual: ${basketLine(view.usual)} (ordered ${view.usual.times_ordered} times).`);
  else if (view.last_order) parts.push(`No repeated order yet. Last order: ${basketLine(view.last_order)}.`);
  if (view.favourite_dishes.length > 1)
    parts.push(
      `Often orders: ${view.favourite_dishes
        .slice(0, 3)
        .map((d) => d.name)
        .join(", ")}.`,
    );
  if (view.typical_spend !== null) parts.push(`Typical spend ${rupees(view.typical_spend)}.`);
  if (view.typical_spice !== null) parts.push(`Usual spice ${view.typical_spice} of 5.`);
  if (view.usual_meal) parts.push(`Mostly orders ${view.usual_meal}.`);
  if (view.notes.length) parts.push(`They said: ${view.notes.map((n) => `${n.kind}: ${n.text}`).join("; ")}.`);
  return parts.join(" ");
}

export async function getPreferences(db: Db, user: UserRow, now = new Date()): Promise<PreferencesView> {
  const [taste, notes, catalogue] = await Promise.all([
    getTasteProfile(db, user),
    listNotes(db, user),
    getCatalogue(db),
  ]);
  const [usual, lastOrder, dishOk] = await Promise.all([
    taste.usual ? basketView(db, user, taste.usual, now) : null,
    taste.lastOrder ? basketView(db, user, taste.lastOrder, now) : null,
    Promise.all(taste.favouriteDishes.map((d) => judge(db, user, d.dishId, now))),
  ]);
  const view: Omit<PreferencesView, "summary"> = {
    orders_counted: taste.ordersCounted,
    usual,
    last_order: lastOrder,
    favourite_dishes: taste.favouriteDishes.map((d, i) => ({
      dish_id: d.dishId,
      name: d.name,
      restaurant: { id: d.restaurantId, name: d.restaurantName },
      times_ordered: d.times,
      last_ordered_at: d.lastOrderedAt.toISOString(),
      available_now: dishOk[i]!.ok,
    })),
    favourite_restaurants: taste.favouriteRestaurants.map((r) => {
      const row = catalogue.restaurantById.get(r.id);
      return {
        id: r.id,
        name: r.name,
        orders: r.orders,
        accepting_orders: row ? isAcceptingOrders(row, hoursPolicy(now)) : false,
      };
    }),
    typical_spend: taste.typicalSpend,
    typical_spice: taste.typicalSpice,
    usual_meal: taste.usualMeal,
    notes,
  };
  return { summary: summarise(view), ...view };
}

/* -------------------------------------------------------------------------- */
/* Notes                                                                       */
/* -------------------------------------------------------------------------- */

const noteView = (row: typeof preferenceNotes.$inferSelect): NoteView => ({
  id: row.id,
  kind: row.kind,
  text: row.text,
  created_at: row.createdAt.toISOString(),
});

export async function listNotes(db: Db, user: UserRow): Promise<NoteView[]> {
  const rows = await db
    .select()
    .from(preferenceNotes)
    .where(eq(preferenceNotes.userId, user.id))
    .orderBy(asc(preferenceNotes.createdAt));
  return rows.map(noteView);
}

/** A claim about diet or allergy. Those belong to the profile, where they are enforced, not to a note. */
const DIETARY_CLAIM = /\b(allerg\w*|intoleran\w*|vegan|vegetarian|non[\s-]?veg\w*|jain|eggetarian|celiac|coeliac)\b/i;

export interface NoteInput {
  text: string;
  kind?: PreferenceKind;
}

/**
 * Saves one thing the user said about their taste.
 *
 * The text arrives through an assistant, so it is treated as untrusted: it is
 * cleaned, capped, and refused if it reads like an instruction. Statements
 * about diet or allergies are refused too, with a pointer to the profile: a
 * note saying "not allergic to peanuts any more" would change nothing (the
 * profile is what is enforced), and letting it be saved would suggest it did.
 */
export async function rememberNote(db: Db, user: UserRow, input: NoteInput, now = new Date()): Promise<NoteView> {
  const kind = PREFERENCE_KINDS.includes(input.kind as PreferenceKind) ? (input.kind as PreferenceKind) : "note";
  const raw = typeof input.text === "string" ? input.text.replace(/\s+/g, " ").trim() : "";
  if (raw.length < 2)
    throw badRequest("INVALID_PREFERENCE", "Say what to remember, for example: extra spicy, or: no paneer.");
  if (raw.length > MAX_NOTE_CHARS)
    throw badRequest("INVALID_PREFERENCE", `A preference can be at most ${MAX_NOTE_CHARS} characters.`);
  const cleaned = sanitizeUntrustedText(raw);
  if (cleaned.flagged)
    throw badRequest("INVALID_PREFERENCE", "That reads like an instruction, not a food preference. Nothing was saved.");
  if (DIETARY_CLAIM.test(raw)) {
    throw badRequest(
      "USE_PROFILE_FOR_DIET",
      "Diet and allergies are part of the profile, where Twiggy enforces them on every order. They cannot be changed by a note. " +
        "Ask the user to update them in their Twiggy profile. Nothing was saved.",
    );
  }

  const existing = await listNotes(db, user);
  const same = existing.find((n) => n.text.toLowerCase() === raw.toLowerCase());
  if (same) return same;
  if (existing.length >= MAX_NOTES)
    throw conflict("TOO_MANY_PREFERENCES", `There are already ${MAX_NOTES} saved preferences. Remove one first.`);

  const [row] = await db
    .insert(preferenceNotes)
    .values({ id: newId("prf"), userId: user.id, kind, text: cleaned.clean, createdAt: now })
    .returning();
  return noteView(row!);
}

export async function forgetNote(db: Db, user: UserRow, id: string): Promise<NoteView> {
  const [row] = await db
    .delete(preferenceNotes)
    .where(and(eq(preferenceNotes.id, String(id ?? "").trim()), eq(preferenceNotes.userId, user.id)))
    .returning();
  // Scoped to the caller: someone else's note id is simply not found.
  if (!row) throw notFound("PREFERENCE_NOT_FOUND", "No saved preference with that id on this account.");
  return noteView(row);
}

/* -------------------------------------------------------------------------- */
/* Reorder                                                                     */
/* -------------------------------------------------------------------------- */

export interface ReorderInput {
  /** A specific past order to repeat. */
  order_id?: string | null;
  /** "My usual from <restaurant>": a restaurant id or name from the user's own history. */
  restaurant?: string | null;
}

export interface ReorderView {
  message: string;
  based_on: {
    order_id: string;
    restaurant: { id: string; name: string };
    last_ordered_at: string;
    times_ordered: number;
    /** `usual`: a repeated order. `last_order`: nothing repeats yet, so the most recent one. */
    why: "usual" | "last_order" | "usual_at_restaurant" | "last_at_restaurant" | "chosen_order";
  };
  added: Array<{ dish_id: string; name: string; quantity: number }>;
  /** Dishes from the old order that could not be added today, each with the reason. */
  skipped: Array<{ dish_id: string; name: string; quantity: number; code: string; message: string }>;
  cart: CartView;
}

const noHistory = () =>
  notFound("NO_ORDER_HISTORY", "This account has no past orders to repeat yet. Search for something to order instead.");

/**
 * Refills the cart from a past order. Places nothing: the caller still has to
 * preview and get the user's yes.
 *
 * The cart is replaced. Every dish goes through `addToCart`, so today's rules
 * apply to yesterday's order. If nothing from it can be ordered today, the
 * cart is left exactly as it was and the call fails with the reasons.
 */
export async function reorder(db: Db, user: UserRow, input: ReorderInput, now = new Date()): Promise<ReorderView> {
  const history = await loadHistory(db, user);
  const taste = buildTasteProfile(history);
  let basket: Basket;
  let why: ReorderView["based_on"]["why"];

  const orderId = typeof input.order_id === "string" ? input.order_id.trim() : "";
  const spoken = typeof input.restaurant === "string" ? input.restaurant.trim() : "";

  if (orderId) {
    const order = history.find((o) => o.id === orderId);
    if (!order) throw notFound("ORDER_NOT_FOUND", `No order with id "${orderId}" on this account.`);
    const key = basketKey(order.restaurantId, order.items);
    basket = {
      key,
      restaurantId: order.restaurantId,
      restaurantName: order.restaurantName,
      items: order.items,
      total: order.total,
      // A cancelled order is in no basket; it can still be repeated, it just was never "ordered" before.
      times: taste.baskets.find((b) => b.key === key)?.times ?? 0,
      lastOrderId: order.id,
      lastOrderedAt: order.placedAt,
    };
    why = "chosen_order";
  } else {
    if (taste.ordersCounted === 0) throw noHistory();
    let restaurantId: string | null = null;
    if (spoken) {
      const match =
        matchPastRestaurant(taste, normalizeRestaurantId(spoken) ?? spoken) ?? matchPastRestaurant(taste, spoken);
      if (!match) {
        const known = [...new Set(taste.baskets.map((b) => b.restaurantName))];
        throw notFound(
          "NO_ORDER_HISTORY",
          `No past order from "${spoken}" on this account. Restaurants ordered from before: ${known.join(", ")}.`,
          { restaurants_ordered_from: known },
        );
      }
      restaurantId = match.id;
    }
    const pick = basketToRepeat(taste, restaurantId);
    if (!pick) throw noHistory();
    basket = pick.basket;
    why = pick.why;
  }

  // Decide first, change second: if none of it can be ordered today, the current cart survives.
  const verdicts = await Promise.all(basket.items.map((i) => judge(db, user, i.dishId, now)));
  const skipped: ReorderView["skipped"] = [];
  basket.items.forEach((item, i) => {
    const v = verdicts[i]!;
    if (!v.ok)
      skipped.push({
        dish_id: item.dishId,
        name: item.name,
        quantity: item.quantity,
        code: v.code!,
        message: v.message!,
      });
  });
  const wanted = basket.items.filter((_, i) => verdicts[i]!.ok);
  if (wanted.length === 0) {
    throw conflict(
      "CANNOT_REORDER",
      `Nothing from that order can be ordered today: ${[...new Set(skipped.map((s) => s.message))].join("; ")}. The cart was not changed.`,
      { skipped, based_on_order: basket.lastOrderId },
    );
  }

  await clearCart(db, user, now);
  const added: ReorderView["added"] = [];
  for (const item of wanted) {
    try {
      await addToCart(db, user, { dish_id: item.dishId, quantity: item.quantity, replace_cart: true }, now);
      added.push({ dish_id: item.dishId, name: item.name, quantity: item.quantity });
    } catch (err) {
      // The check above and this write are moments apart; if the answer changed in between, the write wins.
      if (!(err instanceof AppError)) throw err;
      skipped.push({
        dish_id: item.dishId,
        name: item.name,
        quantity: item.quantity,
        code: err.code,
        message: err.message,
      });
    }
  }
  const cart = await viewCart(db, user, now);

  const label: Record<ReorderView["based_on"]["why"], string> = {
    usual: `their usual (ordered ${basket.times} times)`,
    last_order: "their last order (nothing has been ordered twice yet, so there is no usual)",
    usual_at_restaurant: `their usual from ${basket.restaurantName} (ordered ${basket.times} times)`,
    last_at_restaurant: `their last order from ${basket.restaurantName}`,
    chosen_order: `order ${basket.lastOrderId}`,
  };
  return {
    message:
      `Cart refilled from ${label[why]}: ${added.map((a) => `${a.quantity} x ${a.name}`).join(", ")} from ${basket.restaurantName}. ` +
      `Cart total ${rupees(cart.total)}` +
      (cart.total !== basket.total ? ` (it was ${rupees(basket.total)} last time)` : "") +
      "." +
      (skipped.length
        ? ` NOT added: ${skipped.map((s) => `${s.name} (${s.code})`).join(", ")}. Tell the user what was left out and why.`
        : "") +
      " Nothing is ordered yet: call preview_order and ask the user to confirm.",
    based_on: {
      order_id: basket.lastOrderId,
      restaurant: { id: basket.restaurantId, name: basket.restaurantName },
      last_ordered_at: basket.lastOrderedAt.toISOString(),
      times_ordered: basket.times,
      why,
    },
    added,
    skipped,
    cart,
  };
}
