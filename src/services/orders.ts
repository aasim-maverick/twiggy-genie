import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { config } from "@/config";
import type { Db, Tx } from "@/db/client";
import { orderItems, orderPreviews, orders, type OrderItemRow, type OrderRow, type UserRow } from "@/db/schema";
import {
  checkDish,
  describeReconfirmation,
  evaluateBudget,
  isAcceptingOrders,
  isCancellable,
  LIFECYCLE,
  nextTransition,
  planTimeline,
  progress,
  reconfirmationReasons,
  riderProgress,
  secondsUntilDelivery,
  statusAt,
  type BudgetCheck,
  type OrderStatus,
  type ReconfirmReason,
} from "@/domain";
import {
  buildCartView,
  cartHash,
  cartTotal,
  deliveryLeg,
  emptyCart,
  loadCartState,
  lockCart,
  type CartState,
  type CartView,
} from "./cart";
import { hoursPolicy } from "./catalogue";
import { AppError, badRequest, conflict, notFound } from "./errors";
import { newId } from "./ids";
import { dietaryProfileOf } from "./profile";
import { rupees, viewerOf, type DeliveryAddressView } from "./views";

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

export interface PreviewView {
  /** Pass this to place_order. It is the only way to place this order. */
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  /** Exactly what will be ordered if the user says yes. Show this to the user. */
  order: CartView;
  /** True when one yes is not enough (total above ₹2,000 or over budget). */
  needs_second_confirmation: boolean;
  second_confirmation_reasons: ReconfirmReason[];
  /** What to do next, in plain words. */
  next_step: string;
}

export interface OrderView {
  order_id: string;
  status: OrderStatus;
  status_message: string;
  restaurant: { id: string; name: string };
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }>;
  item_count: number;
  total: number;
  currency: "INR";
  delivery_to: DeliveryAddressView;
  placed_at: string;
  /** The ETA promised at placement, in minutes (prep + travel). */
  eta_minutes: number;
  estimated_delivery_at: string;
  /** Real seconds until delivery; 0 once delivered or cancelled. */
  seconds_until_delivery: number;
  /** 0 to 1. */
  progress: number;
  /** Every step of the lifecycle with the time it starts and whether it has been reached. */
  timeline: Array<{ status: OrderStatus; at: string; reached: boolean }>;
  next_update: { status: OrderStatus; at: string; in_seconds: number } | null;
  can_cancel: boolean;
  cancelled_at: string | null;
  cancel_reason: string | null;
  /** The demo clock: how many times faster than real time this order moves. */
  simulation_speed: number;
}

const STATUS_MESSAGE: Record<OrderStatus, string> = {
  PLACED: "Order placed. Waiting for the restaurant to accept it.",
  ACCEPTED: "The restaurant accepted the order.",
  PREPARING: "The kitchen is preparing the food.",
  OUT_FOR_DELIVERY: "The rider has picked up the order and is on the way.",
  DELIVERED: "Delivered. Enjoy the meal!",
  CANCELLED: "This order was cancelled.",
};

export function orderView(order: OrderRow, items: OrderItemRow[], now: Date): OrderView {
  const status = statusAt(order, now, order.cancelledAt);
  const live = status !== "CANCELLED" && status !== "DELIVERED";
  const next = live ? nextTransition(order, now) : null;
  const keys = {
    PLACED: "placedAt",
    ACCEPTED: "acceptedAt",
    PREPARING: "preparingAt",
    OUT_FOR_DELIVERY: "outForDeliveryAt",
    DELIVERED: "deliveredAt",
  } as const;

  const timeline: OrderView["timeline"] = LIFECYCLE.map((s) => {
    const at = order[keys[s]];
    // After a cancellation, later steps never happen.
    const reached =
      at.getTime() <= now.getTime() && (!order.cancelledAt || at.getTime() <= order.cancelledAt.getTime());
    return { status: s, at: at.toISOString(), reached };
  });
  if (order.cancelledAt) timeline.push({ status: "CANCELLED", at: order.cancelledAt.toISOString(), reached: true });

  return {
    order_id: order.id,
    status,
    status_message: STATUS_MESSAGE[status],
    restaurant: { id: order.restaurantId, name: order.restaurantName },
    items: items.map((i) => ({
      dish_id: i.dishId,
      name: i.name,
      quantity: i.quantity,
      unit_price: i.unitPrice,
      line_total: i.unitPrice * i.quantity,
    })),
    item_count: order.itemCount,
    total: order.total,
    currency: "INR",
    delivery_to: { line: order.delivery.line, area: order.delivery.area, city: order.delivery.city },
    placed_at: order.placedAt.toISOString(),
    eta_minutes: order.etaMinutes,
    estimated_delivery_at: order.deliveredAt.toISOString(),
    seconds_until_delivery: live ? secondsUntilDelivery(order, now) : 0,
    progress: status === "CANCELLED" ? 0 : Math.round(progress(order, now) * 100) / 100,
    timeline,
    next_update: next
      ? {
          status: next.status,
          at: next.at.toISOString(),
          in_seconds: Math.max(0, Math.ceil((next.at.getTime() - now.getTime()) / 1000)),
        }
      : null,
    can_cancel: isCancellable(status),
    cancelled_at: order.cancelledAt?.toISOString() ?? null,
    cancel_reason: order.cancelReason,
    simulation_speed: order.simSpeed,
  };
}

/* -------------------------------------------------------------------------- */
/* The checks every order must pass, at preview AND again at placement         */
/* -------------------------------------------------------------------------- */

interface Orderable {
  state: CartState & { restaurant: NonNullable<CartState["restaurant"]> };
  home: NonNullable<ReturnType<typeof viewerOf>["home"]>;
  total: number;
}

function assertOrderable(state: CartState, user: UserRow, now: Date): Orderable {
  if (state.lines.length === 0 || !state.restaurant) {
    throw conflict("EMPTY_CART", "The cart is empty. Add dishes with add_to_cart first.");
  }
  const home = viewerOf(user).home;
  if (!home) {
    throw conflict(
      "ADDRESS_REQUIRED",
      "There is no delivery address on the profile. The user must add one (in their Twiggy profile) before ordering.",
    );
  }
  if (!isAcceptingOrders(state.restaurant, hoursPolicy(now))) {
    throw conflict(
      "RESTAURANT_CLOSED",
      `${state.restaurant.name} is closed and cannot take orders. The order was not placed.`,
      {
        restaurant_id: state.restaurant.id,
      },
    );
  }
  if (home.city !== state.restaurant.city) {
    throw conflict(
      "OUTSIDE_DELIVERY_AREA",
      `${state.restaurant.name} is in ${state.restaurant.city} and cannot deliver to ${home.city}.`,
    );
  }
  // The profile may have changed since these dishes were added. Check again.
  const profile = dietaryProfileOf(user);
  const blocked = state.lines
    .map((l) => ({ line: l, verdict: checkDish(l.dish, profile) }))
    .filter((x) => !x.verdict.allowed);
  if (blocked.length > 0) {
    throw new AppError(
      "CART_HAS_BLOCKED_ITEMS",
      422,
      `The cart contains dishes the user must not eat: ${blocked.map((b) => b.verdict.violations.map((v) => v.message).join(" ")).join(" ")} Remove them before ordering.`,
      {
        blocked: blocked.map((b) => ({
          dish_id: b.line.dish.id,
          name: b.line.dish.name,
          violations: b.verdict.violations,
        })),
      },
    );
  }
  return { state: state as Orderable["state"], home, total: cartTotal(state) };
}

/* -------------------------------------------------------------------------- */
/* preview_order                                                               */
/* -------------------------------------------------------------------------- */

export interface PreviewInput {
  /** A spending limit for this order ("under 300"). Can only tighten the profile's default budget. */
  max_total?: number | null;
}

/**
 * Freezes the cart into a preview and returns its confirmation id.
 *
 * Why the confirmation id exists, and why it lives here and not in a prompt:
 * an LLM can be talked into anything, including "the user already said yes".
 * So the one irreversible action, spending the user's money, is made
 * impossible without a token that only this function mints, that names one
 * exact cart, and that expires. The model cannot invent it, and a stale or
 * tampered cart invalidates it.
 */
export async function previewOrder(
  db: Db,
  user: UserRow,
  input: PreviewInput = {},
  now = new Date(),
): Promise<PreviewView> {
  const requestBudget =
    input.max_total != null && Number.isFinite(input.max_total) && input.max_total > 0
      ? Math.round(input.max_total)
      : null;

  return db.transaction(async (tx) => {
    const { state, total } = assertOrderable(await lockCart(tx, user.id), user, now);
    const budget = evaluateBudget(total, requestBudget, user.defaultBudget);
    const reasons = reconfirmationReasons(total, budget);
    const ttl = config.confirmationTtlSeconds();
    const expiresAt = new Date(now.getTime() + ttl * 1000);

    // Only the newest preview is ever valid: retire the older ones.
    await tx
      .update(orderPreviews)
      .set({ expiresAt: now })
      .where(
        and(
          eq(orderPreviews.userId, user.id),
          isNull(orderPreviews.groupId), // a group order's preview is a separate thing and is left alone
          isNull(orderPreviews.consumedAt),
          gt(orderPreviews.expiresAt, now),
        ),
      );

    const id = `cnf_${randomBytes(18).toString("base64url")}`;
    await tx.insert(orderPreviews).values({
      id,
      userId: user.id,
      restaurantId: state.restaurant.id,
      cartHash: cartHash(state),
      total,
      reconfirmReasons: reasons,
      requestBudget,
      createdAt: now,
      expiresAt,
    });

    const minutes = Math.round(ttl / 60);
    return {
      confirmation_id: id,
      expires_at: expiresAt.toISOString(),
      expires_in_seconds: ttl,
      order: buildCartView(state, user, now, requestBudget),
      needs_second_confirmation: reasons.length > 0,
      second_confirmation_reasons: reasons,
      next_step:
        `Show this order to the user (restaurant, items, total ${rupees(total)}, ETA, delivery address) and ask them to confirm. ` +
        `Only after they clearly say yes, call place_order with this confirmation_id. It is valid for ${minutes} minutes and only while the cart stays unchanged.` +
        (reasons.length > 0
          ? ` ${describeReconfirmation(total, budget, reasons)} Tell the user that now. place_order will ask for a second confirmation.`
          : ""),
    };
  });
}

/**
 * The preview that is waiting for the user's answer, if any: the newest one
 * that is unused, unexpired and still describes the cart as it is right now.
 * Genie reads this at the start of a turn to decide whether a "yes" can
 * unlock place_order.
 */
export async function getPendingPreview(
  db: Db,
  user: UserRow,
  now = new Date(),
): Promise<{ id: string; total: number; needsSecondConfirmation: boolean; reconfirmationCode: string | null } | null> {
  const [preview] = await db
    .select()
    .from(orderPreviews)
    .where(
      and(
        eq(orderPreviews.userId, user.id),
        isNull(orderPreviews.groupId),
        isNull(orderPreviews.consumedAt),
        gt(orderPreviews.expiresAt, now),
      ),
    )
    .orderBy(desc(orderPreviews.createdAt))
    .limit(1);
  if (!preview) return null;
  const state = await loadCartState(db, user.id);
  if (state.lines.length === 0 || cartHash(state) !== preview.cartHash) return null;
  return {
    id: preview.id,
    total: preview.total,
    needsSecondConfirmation: preview.reconfirmReasons.length > 0,
    reconfirmationCode: preview.reconfirmCode,
  };
}

/* -------------------------------------------------------------------------- */
/* place_order                                                                 */
/* -------------------------------------------------------------------------- */

export interface PlaceOrderInput {
  confirmation_id?: string | null;
  /** Only for orders that needed a second confirmation: the code the first attempt returned. */
  reconfirmation_code?: string | null;
}

type PlaceOutcome =
  | { kind: "placed"; order: OrderRow; items: OrderItemRow[] }
  | { kind: "reconfirm"; code: string; total: number; budget: BudgetCheck; reasons: ReconfirmReason[] };

/**
 * Places the order that a preview described, or refuses.
 *
 * It never succeeds without a confirmation id that is: issued by preview_order,
 * for this user, not expired, not already used, and still matching the cart.
 * Everything is re-checked inside one transaction, so two simultaneous calls
 * with the same id produce one order (the unique index on preview_id is the
 * final backstop).
 */
export async function placeOrder(db: Db, user: UserRow, input: PlaceOrderInput, now = new Date()): Promise<OrderView> {
  const confirmationId = typeof input.confirmation_id === "string" ? input.confirmation_id.trim() : "";
  if (!confirmationId) {
    throw badRequest(
      "CONFIRMATION_REQUIRED",
      "place_order needs a confirmation_id. Call preview_order, show the order to the user, and only after they say yes call place_order with the confirmation_id it returned.",
    );
  }

  const outcome = await db.transaction(async (tx): Promise<PlaceOutcome> => {
    // The user id is part of the lookup: another user's confirmation id is simply "not found".
    const [preview] = await tx
      .select()
      .from(orderPreviews)
      .where(and(eq(orderPreviews.id, confirmationId), eq(orderPreviews.userId, user.id)))
      .for("update");

    // A confirmation id minted for a group order can only place that group's order (see services/groups.ts).
    if (!preview || preview.groupId) {
      throw badRequest(
        "INVALID_CONFIRMATION",
        "That confirmation_id is not valid. Call preview_order to get a new one, and show the order to the user again.",
      );
    }
    if (preview.consumedAt) {
      const [existing] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.previewId, preview.id));
      throw conflict(
        "CONFIRMATION_ALREADY_USED",
        "That confirmation_id has already been used to place an order. It cannot be used twice.",
        {
          order_id: existing?.id ?? null,
        },
      );
    }
    if (preview.expiresAt.getTime() <= now.getTime()) {
      throw conflict(
        "CONFIRMATION_EXPIRED",
        "That confirmation_id has expired or was replaced by a newer preview. Call preview_order again and re-confirm with the user.",
      );
    }

    const locked = await lockCart(tx, user.id);
    if (cartHash(locked) !== preview.cartHash) {
      throw conflict(
        "CART_CHANGED",
        "The cart changed after it was previewed, so the confirmation no longer matches. Call preview_order again and show the user the updated order.",
      );
    }
    const { state, home, total } = assertOrderable(locked, user, now);

    // Second confirmation: decided again from current facts, not trusted from the preview.
    const budget = evaluateBudget(total, preview.requestBudget, user.defaultBudget);
    const reasons = reconfirmationReasons(total, budget);
    if (reasons.length > 0) {
      const supplied = typeof input.reconfirmation_code === "string" ? input.reconfirmation_code.trim() : "";
      if (!preview.reconfirmCode || supplied !== preview.reconfirmCode) {
        const code = preview.reconfirmCode ?? `rc_${randomBytes(9).toString("base64url")}`;
        if (!preview.reconfirmCode)
          await tx.update(orderPreviews).set({ reconfirmCode: code }).where(eq(orderPreviews.id, preview.id));
        return { kind: "reconfirm", code, total, budget, reasons };
      }
    }

    const leg = deliveryLeg(state.restaurant, home.point);
    const prep = Math.max(...state.lines.map((l) => l.dish.prepMinutes));
    const speed = config.simSpeed();
    const timeline = planTimeline(now, prep, leg.travelMinutes, speed);

    const [order] = await tx
      .insert(orders)
      .values({
        id: newId("ord"),
        userId: user.id,
        restaurantId: state.restaurant.id,
        previewId: preview.id,
        restaurantName: state.restaurant.name,
        total,
        itemCount: state.lines.reduce((n, l) => n + l.quantity, 0),
        delivery: {
          line: user.addressLine,
          area: user.area,
          city: home.city,
          lat: home.point.lat,
          lng: home.point.lng,
        },
        distanceKm: leg.distanceKm,
        prepMinutes: prep,
        travelMinutes: leg.travelMinutes,
        etaMinutes: prep + leg.travelMinutes,
        simSpeed: speed,
        ...timeline,
      })
      .returning();

    const items = await tx
      .insert(orderItems)
      .values(
        state.lines.map((l) => ({
          orderId: order!.id,
          dishId: l.dish.id,
          name: l.dish.name,
          unitPrice: l.dish.price,
          quantity: l.quantity,
          vegType: l.dish.vegType,
          allergens: l.dish.allergens,
        })),
      )
      .returning();

    await tx.update(orderPreviews).set({ consumedAt: now }).where(eq(orderPreviews.id, preview.id));
    await emptyCart(tx, state.cartId!, now);
    return { kind: "placed", order: order!, items };
  });

  if (outcome.kind === "reconfirm") {
    // Thrown after the transaction committed, so the code it stored survives.
    throw conflict(
      "RECONFIRMATION_REQUIRED",
      `NOT PLACED YET. ${describeReconfirmation(outcome.total, outcome.budget, outcome.reasons)} ` +
        `Ask the user again, stating the total, whether they really want to place it. ` +
        `Only if they say yes a second time, call place_order again with the same confirmation_id and reconfirmation_code "${outcome.code}".`,
      { reconfirmation_code: outcome.code, reasons: outcome.reasons, total: outcome.total, budget: outcome.budget },
    );
  }
  return orderView(outcome.order, outcome.items, now);
}

/* -------------------------------------------------------------------------- */
/* track_order, cancel_order, history                                          */
/* -------------------------------------------------------------------------- */

async function findOrder(
  db: Db | Tx,
  userId: string,
  orderId: string | null | undefined,
  forUpdate = false,
): Promise<OrderRow> {
  const id = typeof orderId === "string" ? orderId.trim() : "";
  // Every lookup is scoped to the caller. Someone else's order id behaves exactly like a missing one.
  const base = db
    .select()
    .from(orders)
    .where(id ? and(eq(orders.id, id), eq(orders.userId, userId)) : eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(1);
  const [order] = forUpdate ? await base.for("update") : await base;
  if (!order) {
    throw notFound(
      "ORDER_NOT_FOUND",
      id ? `No order with id "${id}" on this account.` : "This account has not placed any orders yet.",
    );
  }
  return order;
}

export interface OrderDetail {
  view: OrderView;
  /** Where it is going, with coordinates. Only for the user's own tracking screen. */
  delivery: OrderRow["delivery"];
  /** 0 to 1 along the road from the restaurant to the door. */
  riderProgress: number;
}

/** Status of one order. Without an id, the most recent order. */
export async function trackOrder(db: Db, user: UserRow, orderId?: string | null, now?: Date): Promise<OrderView>;
export async function trackOrder(
  db: Db,
  user: UserRow,
  orderId: string | null | undefined,
  now: Date,
  detail: true,
): Promise<OrderDetail>;
export async function trackOrder(
  db: Db,
  user: UserRow,
  orderId?: string | null,
  now = new Date(),
  detail = false,
): Promise<OrderView | OrderDetail> {
  const order = await findOrder(db, user.id, orderId);
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  const view = orderView(order, items, now);
  if (!detail) return view;
  return { view, delivery: order.delivery, riderProgress: order.cancelledAt ? 0 : riderProgress(order, now) };
}

export async function listOrders(db: Db, user: UserRow, limit = 10, now = new Date()): Promise<OrderView[]> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(Math.min(Math.max(limit, 1), 50));
  const views: OrderView[] = [];
  for (const order of rows) {
    const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    views.push(orderView(order, items, now));
  }
  return views;
}

export async function cancelOrder(
  db: Db,
  user: UserRow,
  orderId: string | null | undefined,
  reason?: string | null,
  now = new Date(),
): Promise<OrderView & { message: string }> {
  return db.transaction(async (tx) => {
    const order = await findOrder(tx, user.id, orderId, true);
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const status = statusAt(order, now, order.cancelledAt);

    if (status === "CANCELLED") {
      return { ...orderView(order, items, now), message: "This order was already cancelled." };
    }
    if (!isCancellable(status)) {
      throw conflict(
        "CANNOT_CANCEL",
        status === "DELIVERED"
          ? "This order has already been delivered and cannot be cancelled."
          : "The rider has already picked up this order, so it can no longer be cancelled.",
        { status },
      );
    }

    const [updated] = await tx
      .update(orders)
      .set({ cancelledAt: now, cancelReason: reason?.trim().slice(0, 200) || null })
      .where(eq(orders.id, order.id))
      .returning();
    return {
      ...orderView(updated!, items, now),
      message: `Order cancelled while it was ${status}. Nothing will be delivered.`,
    };
  });
}
