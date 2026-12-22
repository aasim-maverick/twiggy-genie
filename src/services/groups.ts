import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { config } from "@/config";
import type { Db, DbOrTx, Tx } from "@/db/client";
import {
  cartItems,
  dishes,
  groupItems,
  groupMembers,
  groupOrders,
  orderItems,
  orderPreviews,
  orders,
  restaurants,
  users,
  type DishRow,
  type GroupOrderRow,
  type GroupStatus,
  type OrderRow,
  type RestaurantRow,
  type UserRow,
} from "@/db/schema";
import {
  checkDish,
  describeReconfirmation,
  evaluateBudget,
  isAcceptingOrders,
  MAX_QUANTITY_PER_ITEM,
  normalizeDishId,
  normalizeRestaurantId,
  planTimeline,
  reconfirmationReasons,
  type BudgetCheck,
  type ReconfirmReason,
  type VegType,
} from "@/domain";
import { deliveryLeg, emptyCart, loadCartState } from "./cart";
import { findDishFresh, hoursPolicy } from "./catalogue";
import { AppError, badRequest, conflict, forbidden, notFound } from "./errors";
import { newId } from "./ids";
import { orderView, type OrderView } from "./orders";
import { dietaryProfileOf } from "./profile";
import { moneyNotices, rupees, viewerOf, type Notice } from "./views";

/**
 * Group orders: friends add to one shared cart from a link (bonus).
 *
 * Three rules shape everything here.
 *
 *  1. Every dish is checked against the person it is for. A member is an
 *     ordinary user with a diet and allergens, and a dish they add goes through
 *     the same `checkDish` as a personal cart. So a vegetarian host can carry a
 *     friend's chicken in the group order, but nobody can add a dish that they
 *     themselves must not eat. The check is repeated for every line at preview
 *     and at placement.
 *
 *  2. Only the host spends money, and only with a confirmation id. The host
 *     previews the whole group order, gets a confirmation id bound to exactly
 *     that set of lines, and places it. If anyone changes the group in between,
 *     the id no longer matches. Above 2,000 rupees or over the host's budget a
 *     second confirmation is needed, as for any order. A group confirmation id
 *     cannot place a personal cart and a personal one cannot place a group.
 *
 *  3. The share code is the invitation. It is long and random; whoever has the
 *     link and is signed in (a guest pass will do) can join. Members see each
 *     other's names and dishes, never each other's profile, allergens or
 *     address.
 *
 * This file deliberately does not reuse the personal cart tables or
 * `placeOrder`: the personal ordering path is what the organisers' tests
 * exercise, and it stays exactly as it was.
 */

export const MAX_GROUP_MEMBERS = 12;
export const MAX_GROUP_LINES = 40;
export const GROUP_TTL_HOURS = 24;

/** No 0/O or 1/I/L: a code that is read out or typed is not misread. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 10;

function newCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

export const normalizeGroupCode = (input: unknown): string =>
  String(input ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

export interface GroupLineView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  /** False when the member's diet or allergens changed after they added it. The order cannot be placed until it is removed. */
  safe_for_them: boolean;
}

export interface GroupMemberView {
  id: string;
  name: string;
  is_host: boolean;
  is_you: boolean;
  item_count: number;
  /** What this person's dishes come to: who owes what. */
  subtotal: number;
  items: GroupLineView[];
}

export interface GroupView {
  code: string;
  /** Path of the page to share, e.g. /g/ABCDEFGHJK. */
  share_path: string;
  /** `open`: people can add. `placed`: ordered. `closed`: cancelled by the host or expired. */
  status: GroupStatus;
  is_host: boolean;
  host: { id: string; name: string };
  restaurant: { id: string; name: string; cuisine: string; city: string; accepting_orders: boolean };
  /** Where it goes: the host's address. Only the area and city are shown to members. */
  delivery: { area: string | null; city: string; eta_minutes: number | null } | null;
  members: GroupMemberView[];
  item_count: number;
  total: number;
  currency: "INR";
  /** The host's budget and the 2,000 rule, applied to the whole order. */
  budget: BudgetCheck;
  needs_second_confirmation: boolean;
  notices: Notice[];
  /** The order, once placed, with its live status. */
  order: OrderView | null;
  /** Goes up on every change. */
  version: number;
  expires_at: string;
}

export interface GroupInviteView {
  code: string;
  status: GroupStatus;
  host_name: string;
  restaurant: { id: string; name: string; cuisine: string; city: string };
  member_count: number;
  /** Whether the caller, if signed in, has already joined. */
  joined: boolean;
}

export interface GroupPreviewView {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  group: GroupView;
  needs_second_confirmation: boolean;
  second_confirmation_reasons: ReconfirmReason[];
  next_step: string;
}

export interface GroupSummaryView {
  code: string;
  share_path: string;
  status: GroupStatus;
  is_host: boolean;
  host_name: string;
  restaurant_name: string;
  member_count: number;
  item_count: number;
  total: number;
  updated_at: string;
}

/* -------------------------------------------------------------------------- */
/* Loading                                                                     */
/* -------------------------------------------------------------------------- */

interface GroupState {
  group: GroupOrderRow;
  restaurant: RestaurantRow;
  host: UserRow;
  members: Array<{ user: UserRow; name: string }>;
  lines: Array<{ userId: string; dish: DishRow; quantity: number }>;
}

const groupNotFound = () =>
  notFound("GROUP_NOT_FOUND", "There is no group order with that code. Check the link you were sent.");

/** A group that has run past its time is closed, whatever the row says. */
const statusNow = (group: GroupOrderRow, now: Date): GroupStatus =>
  group.status === "open" && group.expiresAt.getTime() <= now.getTime() ? "closed" : group.status;

async function loadGroup(db: DbOrTx, code: unknown, lock = false): Promise<GroupState> {
  const clean = normalizeGroupCode(code);
  if (clean.length !== CODE_LENGTH) throw groupNotFound();
  const base = db.select().from(groupOrders).where(eq(groupOrders.code, clean));
  // Changes to one group are forced into a queue, like changes to one cart.
  const [group] = lock ? await base.for("update") : await base;
  if (!group) throw groupNotFound();

  const [[restaurant], memberRows, lineRows] = await Promise.all([
    db.select().from(restaurants).where(eq(restaurants.id, group.restaurantId)),
    db
      .select({ user: users, name: groupMembers.name, joinedAt: groupMembers.joinedAt })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(eq(groupMembers.groupId, group.id))
      .orderBy(groupMembers.joinedAt),
    db
      .select({ userId: groupItems.userId, dish: dishes, quantity: groupItems.quantity })
      .from(groupItems)
      .innerJoin(dishes, eq(dishes.id, groupItems.dishId))
      .where(eq(groupItems.groupId, group.id))
      .orderBy(groupItems.addedAt, groupItems.dishId),
  ]);
  const host = memberRows.find((m) => m.user.id === group.hostId)?.user;
  if (!restaurant || !host) throw groupNotFound();
  return { group, restaurant, host, members: memberRows, lines: lineRows };
}

const totalOf = (state: GroupState) => state.lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);

/**
 * A fingerprint of exactly what the host was shown: which member, which dish,
 * how many, at what price. The "group:" prefix means it can never equal the
 * fingerprint of a personal cart, so the two kinds of confirmation id cannot
 * be swapped for each other.
 */
function groupHash(state: GroupState): string {
  const lines = state.lines
    .map((l) => `${l.userId}:${l.dish.id}x${l.quantity}@${l.dish.price}`)
    .sort()
    .join(",");
  return createHash("sha256").update(`group:${state.group.id}|${state.restaurant.id}|${lines}`).digest("hex");
}

/** Lines whose owner may no longer eat them (their profile changed after they added the dish). */
function blockedLines(state: GroupState) {
  const byId = new Map(state.members.map((m) => [m.user.id, m]));
  return state.lines.flatMap((line) => {
    const owner = byId.get(line.userId);
    if (!owner) return [];
    const verdict = checkDish(line.dish, dietaryProfileOf(owner.user));
    return verdict.allowed ? [] : [{ line, owner, verdict }];
  });
}

async function buildView(db: DbOrTx, state: GroupState, viewer: UserRow, now: Date): Promise<GroupView> {
  const { group, restaurant, host } = state;
  const isHost = viewer.id === host.id;
  const blocked = new Set(blockedLines(state).map((b) => `${b.line.userId}:${b.line.dish.id}`));
  const total = totalOf(state);
  const budget = evaluateBudget(total, null, host.defaultBudget);
  const home = viewerOf(host).home;
  const accepting = isAcceptingOrders(restaurant, hoursPolicy(now));
  const status = statusNow(group, now);

  const members: GroupMemberView[] = state.members.map((m) => {
    const items = state.lines
      .filter((l) => l.userId === m.user.id)
      .map((l) => ({
        dish_id: l.dish.id,
        name: l.dish.name,
        quantity: l.quantity,
        unit_price: l.dish.price,
        line_total: l.dish.price * l.quantity,
        veg_type: l.dish.vegType,
        safe_for_them: !blocked.has(`${l.userId}:${l.dish.id}`),
      }));
    return {
      id: m.user.id,
      name: m.name,
      is_host: m.user.id === host.id,
      is_you: m.user.id === viewer.id,
      item_count: items.reduce((n, i) => n + i.quantity, 0),
      subtotal: items.reduce((n, i) => n + i.line_total, 0),
      items,
    };
  });

  const notices: Notice[] = [];
  if (status === "open") {
    if (!accepting)
      notices.push({ code: "RESTAURANT_CLOSED", message: `${restaurant.name} is closed and cannot take this order.` });
    if (!home)
      notices.push({ code: "ADDRESS_REQUIRED", message: "The host has no delivery address on their profile yet." });
    for (const b of blockedLines(state)) {
      notices.push({
        code: "BLOCKED_ITEM",
        message: `${b.owner.name}'s ${b.line.dish.name} no longer fits their profile and must be removed before ordering.`,
      });
    }
    // Money is the host's business: the budget is theirs.
    if (isHost) notices.push(...moneyNotices(total, budget));
  }

  let order: OrderView | null = null;
  if (group.orderId) {
    const [row] = await db.select().from(orders).where(eq(orders.id, group.orderId));
    if (row) {
      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, row.id));
      order = orderView(row, items, now);
      // The street address is the host's. Members see the area and the city.
      if (!isHost) order = { ...order, delivery_to: { ...order.delivery_to, line: null } };
    }
  }

  const prep = state.lines.length ? Math.max(...state.lines.map((l) => l.dish.prepMinutes)) : null;
  return {
    code: group.code,
    share_path: `/g/${group.code}`,
    status,
    is_host: isHost,
    host: { id: host.id, name: state.members.find((m) => m.user.id === host.id)?.name ?? "Host" },
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      cuisine: restaurant.cuisine,
      city: restaurant.city,
      accepting_orders: accepting,
    },
    delivery: home
      ? {
          area: host.area,
          city: home.city,
          eta_minutes: prep !== null ? prep + deliveryLeg(restaurant, home.point).travelMinutes : null,
        }
      : null,
    members,
    item_count: state.lines.reduce((n, l) => n + l.quantity, 0),
    total,
    currency: "INR",
    budget,
    needs_second_confirmation: reconfirmationReasons(total, budget).length > 0,
    notices,
    order,
    version: group.version,
    expires_at: group.expiresAt.toISOString(),
  };
}

const isMember = (state: GroupState, userId: string) => state.members.some((m) => m.user.id === userId);

function assertMember(state: GroupState, user: UserRow) {
  if (!isMember(state, user.id)) {
    throw forbidden("NOT_A_GROUP_MEMBER", "Join this group order first, with the link you were sent.");
  }
}

function assertOpen(state: GroupState, now: Date) {
  const status = statusNow(state.group, now);
  if (status === "placed")
    throw conflict("GROUP_ALREADY_PLACED", "This group order has already been placed. It can no longer be changed.", {
      order_id: state.group.orderId,
    });
  if (status === "closed") throw conflict("GROUP_CLOSED", "This group order is closed.");
}

const bump = (tx: Tx, groupId: string, now: Date) =>
  tx
    .update(groupOrders)
    .set({ version: sql`${groupOrders.version} + 1`, updatedAt: now })
    .where(eq(groupOrders.id, groupId));

const displayName = (user: UserRow) => (user.name ?? "").trim().slice(0, 40) || "Guest";

/* -------------------------------------------------------------------------- */
/* Starting, joining, looking                                                  */
/* -------------------------------------------------------------------------- */

export interface CreateGroupInput {
  /** The restaurant to order from. Leave out to use the restaurant of the host's own cart. */
  restaurant_id?: string | null;
  /** Move what is in the host's cart into the group, as the host's dishes. Default true. */
  from_cart?: boolean;
}

/**
 * Starts a group order at one restaurant and makes the caller its host.
 * A group is one restaurant, like a cart. The host must be able to receive an
 * order from it: they need an address, in the restaurant's city, and the
 * restaurant must be open.
 */
export async function createGroup(
  db: Db,
  host: UserRow,
  input: CreateGroupInput = {},
  now = new Date(),
): Promise<GroupView> {
  const code = await db.transaction(async (tx) => {
    const cart = await loadCartState(tx, host.id);
    const wanted = input.restaurant_id ? normalizeRestaurantId(input.restaurant_id) : (cart.restaurant?.id ?? null);
    if (input.restaurant_id && !wanted)
      throw notFound("RESTAURANT_NOT_FOUND", `"${input.restaurant_id}" is not a restaurant id. They look like R001.`);
    if (!wanted) {
      throw badRequest(
        "RESTAURANT_REQUIRED",
        "A group order is placed at one restaurant. Pass restaurant_id, or put a dish from it in the cart first.",
      );
    }
    const [restaurant] = await tx.select().from(restaurants).where(eq(restaurants.id, wanted));
    if (!restaurant) throw notFound("RESTAURANT_NOT_FOUND", `No restaurant with id ${wanted}.`);

    const home = viewerOf(host).home;
    if (!home)
      throw conflict("ADDRESS_REQUIRED", "Add a delivery address to your profile before starting a group order.");
    if (!isAcceptingOrders(restaurant, hoursPolicy(now)))
      throw conflict("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders.`, {
        restaurant_id: restaurant.id,
      });
    if (home.city !== restaurant.city)
      throw conflict(
        "OUTSIDE_DELIVERY_AREA",
        `${restaurant.name} is in ${restaurant.city}, but your delivery address is in ${home.city}.`,
      );

    const [group] = await tx
      .insert(groupOrders)
      .values({
        id: newId("grp"),
        code: newCode(),
        hostId: host.id,
        restaurantId: restaurant.id,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + GROUP_TTL_HOURS * 3_600_000),
      })
      .returning();
    await tx
      .insert(groupMembers)
      .values({ groupId: group!.id, userId: host.id, name: displayName(host), joinedAt: now });

    // The host's own cart, if it is from this restaurant, becomes their share of the group order.
    if (input.from_cart !== false && cart.restaurant?.id === restaurant.id && cart.lines.length > 0) {
      const profile = dietaryProfileOf(host);
      const mine = cart.lines.filter((l) => checkDish(l.dish, profile).allowed);
      if (mine.length > 0) {
        await tx.insert(groupItems).values(
          mine.map((l) => ({
            groupId: group!.id,
            userId: host.id,
            dishId: l.dish.id,
            quantity: l.quantity,
            addedAt: now,
          })),
        );
      }
      if (cart.cartId) {
        await tx.delete(cartItems).where(eq(cartItems.cartId, cart.cartId));
        await emptyCart(tx, cart.cartId, now);
      }
    }
    return group!.code;
  });
  return viewGroup(db, host, code, now);
}

/** What someone holding the link may know before joining: who invites them, and to which restaurant. Nothing else. */
export async function getInvite(
  db: Db,
  code: unknown,
  viewer: UserRow | null,
  now = new Date(),
): Promise<GroupInviteView> {
  const state = await loadGroup(db, code);
  return {
    code: state.group.code,
    status: statusNow(state.group, now),
    host_name: state.members.find((m) => m.user.id === state.host.id)?.name ?? "Someone",
    restaurant: {
      id: state.restaurant.id,
      name: state.restaurant.name,
      cuisine: state.restaurant.cuisine,
      city: state.restaurant.city,
    },
    member_count: state.members.length,
    joined: viewer ? isMember(state, viewer.id) : false,
  };
}

export async function joinGroup(db: Db, user: UserRow, code: unknown, now = new Date()): Promise<GroupView> {
  await db.transaction(async (tx) => {
    const state = await loadGroup(tx, code, true);
    if (isMember(state, user.id)) return; // joining twice is not an error
    assertOpen(state, now);
    if (state.members.length >= MAX_GROUP_MEMBERS)
      throw conflict(
        "GROUP_FULL",
        `This group order already has ${MAX_GROUP_MEMBERS} people, which is the most it can hold.`,
      );
    await tx
      .insert(groupMembers)
      .values({ groupId: state.group.id, userId: user.id, name: displayName(user), joinedAt: now });
    await bump(tx, state.group.id, now);
  });
  return viewGroup(db, user, code, now);
}

export async function viewGroup(db: Db, user: UserRow, code: unknown, now = new Date()): Promise<GroupView> {
  const state = await loadGroup(db, code);
  assertMember(state, user);
  return buildView(db, state, user, now);
}

/** The groups a user hosts or has joined, newest first. */
export async function listGroups(db: Db, user: UserRow, now = new Date()): Promise<GroupSummaryView[]> {
  const mine = await db
    .select({ group: groupOrders })
    .from(groupMembers)
    .innerJoin(groupOrders, eq(groupOrders.id, groupMembers.groupId))
    .where(eq(groupMembers.userId, user.id))
    .orderBy(desc(groupOrders.updatedAt))
    .limit(10);
  const out: GroupSummaryView[] = [];
  for (const { group } of mine) {
    const state = await loadGroup(db, group.code);
    out.push({
      code: group.code,
      share_path: `/g/${group.code}`,
      status: statusNow(group, now),
      is_host: group.hostId === user.id,
      host_name: state.members.find((m) => m.user.id === group.hostId)?.name ?? "Host",
      restaurant_name: state.restaurant.name,
      member_count: state.members.length,
      item_count: state.lines.reduce((n, l) => n + l.quantity, 0),
      total: totalOf(state),
      updated_at: group.updatedAt.toISOString(),
    });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Adding and changing dishes                                                  */
/* -------------------------------------------------------------------------- */

export interface GroupItemInput {
  dish_id: string;
  quantity?: number;
}

function parseQuantity(input: unknown, min: number): number {
  const q = input === undefined || input === null ? 1 : Number(input);
  if (!Number.isInteger(q) || q < min || q > MAX_QUANTITY_PER_ITEM)
    throw badRequest("INVALID_QUANTITY", `Quantity must be a whole number from ${min} to ${MAX_QUANTITY_PER_ITEM}.`);
  return q;
}

/**
 * Adds a dish to the group order, for the member who is asking.
 *
 * The same choke point as `addToCart`, with the same refusals: the dish is
 * checked against THIS member's diet and allergens, the restaurant must be
 * open, and the dish must come from the group's restaurant.
 */
export async function addGroupItem(
  db: Db,
  user: UserRow,
  code: unknown,
  input: GroupItemInput,
  now = new Date(),
): Promise<GroupView> {
  const dishId = normalizeDishId(input.dish_id);
  if (!dishId)
    throw notFound("DISH_NOT_FOUND", `"${String(input.dish_id)}" is not a dish id. Dish ids look like D0001.`);
  const quantity = parseQuantity(input.quantity, 1);

  await db.transaction(async (tx) => {
    const state = await loadGroup(tx, code, true);
    assertMember(state, user);
    assertOpen(state, now);

    const found = await findDishFresh(tx, dishId);
    if (!found) throw notFound("DISH_NOT_FOUND", `No dish with id ${dishId}.`);
    if (found.restaurant.id !== state.restaurant.id) {
      throw conflict(
        "DISH_NOT_FROM_GROUP_RESTAURANT",
        `${found.dish.name} is from ${found.restaurant.name}. This group order is from ${state.restaurant.name}, and a group order holds one restaurant.`,
        { group_restaurant: { id: state.restaurant.id, name: state.restaurant.name } },
      );
    }
    if (!isAcceptingOrders(state.restaurant, hoursPolicy(now))) {
      throw conflict(
        "RESTAURANT_CLOSED",
        `${state.restaurant.name} is closed and cannot take orders. Nothing was added.`,
        {
          restaurant_id: state.restaurant.id,
        },
      );
    }
    const verdict = checkDish(found.dish, dietaryProfileOf(user));
    if (!verdict.allowed) {
      throw new AppError(
        verdict.violations[0]!.code,
        422,
        `${verdict.violations.map((v) => v.message).join(" ")} It was NOT added to the group order.`,
        { dish_id: found.dish.id, violations: verdict.violations },
      );
    }

    const existing = state.lines.find((l) => l.userId === user.id && l.dish.id === dishId);
    const next = (existing?.quantity ?? 0) + quantity;
    if (next > MAX_QUANTITY_PER_ITEM)
      throw badRequest(
        "INVALID_QUANTITY",
        `That would make ${next} of ${found.dish.name}; the most per dish is ${MAX_QUANTITY_PER_ITEM}.`,
      );
    if (!existing && state.lines.length >= MAX_GROUP_LINES)
      throw badRequest("GROUP_FULL", `A group order can hold at most ${MAX_GROUP_LINES} different lines.`);

    await tx
      .insert(groupItems)
      .values({ groupId: state.group.id, userId: user.id, dishId, quantity, addedAt: now })
      .onConflictDoUpdate({
        target: [groupItems.groupId, groupItems.userId, groupItems.dishId],
        set: { quantity: sql`${groupItems.quantity} + ${quantity}` },
      });
    await bump(tx, state.group.id, now);
  });
  return viewGroup(db, user, code, now);
}

/**
 * Sets how many of a dish a member has; 0 removes it. People change their own
 * dishes. The host may also remove someone else's (quantity 0 with `member_id`),
 * which is how a line that has become unsafe for its owner gets cleared.
 */
export async function setGroupItem(
  db: Db,
  user: UserRow,
  code: unknown,
  input: { dish_id: string; quantity: number; member_id?: string | null },
  now = new Date(),
): Promise<GroupView> {
  const dishId = normalizeDishId(input.dish_id);
  if (!dishId) throw notFound("DISH_NOT_FOUND", `"${String(input.dish_id)}" is not a dish id.`);
  const quantity = parseQuantity(input.quantity, 0);

  await db.transaction(async (tx) => {
    const state = await loadGroup(tx, code, true);
    assertMember(state, user);
    assertOpen(state, now);
    const ownerId = input.member_id?.trim() || user.id;
    if (ownerId !== user.id) {
      if (user.id !== state.host.id)
        throw forbidden("NOT_YOUR_ITEM", "You can only change your own dishes in a group order.");
      if (quantity !== 0)
        throw forbidden("NOT_YOUR_ITEM", "The host can remove someone else's dish, but not change how many they get.");
    }
    const line = state.lines.find((l) => l.userId === ownerId && l.dish.id === dishId);
    if (!line) throw notFound("ITEM_NOT_IN_GROUP", "That dish is not in the group order for that person.");

    const where = and(
      eq(groupItems.groupId, state.group.id),
      eq(groupItems.userId, ownerId),
      eq(groupItems.dishId, dishId),
    );
    if (quantity === 0) await tx.delete(groupItems).where(where);
    else await tx.update(groupItems).set({ quantity }).where(where);
    await bump(tx, state.group.id, now);
  });
  return viewGroup(db, user, code, now);
}

/** The host calls the whole thing off. Nothing is ordered. */
export async function closeGroup(db: Db, user: UserRow, code: unknown, now = new Date()): Promise<GroupView> {
  await db.transaction(async (tx) => {
    const state = await loadGroup(tx, code, true);
    if (user.id !== state.host.id) throw forbidden("HOST_ONLY", "Only the host can close a group order.");
    assertOpen(state, now);
    await tx
      .update(groupOrders)
      .set({ status: "closed", version: sql`${groupOrders.version} + 1`, updatedAt: now })
      .where(eq(groupOrders.id, state.group.id));
  });
  return viewGroup(db, user, code, now);
}

/* -------------------------------------------------------------------------- */
/* Preview and place: the host, with a confirmation id                         */
/* -------------------------------------------------------------------------- */

function assertHost(state: GroupState, user: UserRow) {
  if (user.id !== state.host.id) {
    throw forbidden(
      "HOST_ONLY",
      "Only the host can preview and place a group order: it is paid for and delivered through their account.",
    );
  }
}

/** Everything a group order must satisfy, checked at preview AND again at placement. */
function assertOrderable(state: GroupState, now: Date) {
  if (state.lines.length === 0)
    throw conflict("EMPTY_GROUP_ORDER", "Nobody has added anything to this group order yet.");
  const home = viewerOf(state.host).home;
  if (!home) throw conflict("ADDRESS_REQUIRED", "The host has no delivery address on their profile.");
  if (!isAcceptingOrders(state.restaurant, hoursPolicy(now)))
    throw conflict(
      "RESTAURANT_CLOSED",
      `${state.restaurant.name} is closed and cannot take orders. The order was not placed.`,
      {
        restaurant_id: state.restaurant.id,
      },
    );
  if (home.city !== state.restaurant.city)
    throw conflict(
      "OUTSIDE_DELIVERY_AREA",
      `${state.restaurant.name} is in ${state.restaurant.city} and cannot deliver to ${home.city}.`,
    );
  // Profiles can change after a dish was added. Every line is judged again, against its owner.
  const blocked = blockedLines(state);
  if (blocked.length > 0) {
    throw new AppError(
      "GROUP_HAS_BLOCKED_ITEMS",
      422,
      `The group order contains dishes their owners must not eat: ${blocked
        .map((b) => `${b.owner.name}: ${b.verdict.violations.map((v) => v.message).join(" ")}`)
        .join(" ")} Remove them before ordering.`,
      {
        blocked: blocked.map((b) => ({
          member_id: b.owner.user.id,
          member: b.owner.name,
          dish_id: b.line.dish.id,
          name: b.line.dish.name,
          violations: b.verdict.violations,
        })),
      },
    );
  }
  return { home, total: totalOf(state) };
}

export async function previewGroup(
  db: Db,
  user: UserRow,
  code: unknown,
  input: { max_total?: number | null } = {},
  now = new Date(),
): Promise<GroupPreviewView> {
  const requestBudget =
    input.max_total != null && Number.isFinite(input.max_total) && input.max_total > 0
      ? Math.round(input.max_total)
      : null;

  const preview = await db.transaction(async (tx) => {
    const state = await loadGroup(tx, code, true);
    assertHost(state, user);
    assertOpen(state, now);
    const { total } = assertOrderable(state, now);
    const budget = evaluateBudget(total, requestBudget, state.host.defaultBudget);
    const reasons = reconfirmationReasons(total, budget);
    const ttl = config.confirmationTtlSeconds();
    const expiresAt = new Date(now.getTime() + ttl * 1000);

    // Only the newest preview of this group is valid.
    await tx
      .update(orderPreviews)
      .set({ expiresAt: now })
      .where(
        and(
          eq(orderPreviews.groupId, state.group.id),
          isNull(orderPreviews.consumedAt),
          gt(orderPreviews.expiresAt, now),
        ),
      );
    const id = `cnf_${randomBytes(18).toString("base64url")}`;
    await tx.insert(orderPreviews).values({
      id,
      userId: user.id,
      restaurantId: state.restaurant.id,
      cartHash: groupHash(state),
      total,
      reconfirmReasons: reasons,
      requestBudget,
      createdAt: now,
      expiresAt,
      groupId: state.group.id,
    });
    return { id, expiresAt, ttl, total, budget, reasons };
  });

  return {
    confirmation_id: preview.id,
    expires_at: preview.expiresAt.toISOString(),
    expires_in_seconds: preview.ttl,
    group: await viewGroup(db, user, code, now),
    needs_second_confirmation: preview.reasons.length > 0,
    second_confirmation_reasons: preview.reasons,
    next_step:
      `Show the whole group order to the host (who ordered what, total ${rupees(preview.total)}) and ask them to confirm. ` +
      "It is valid for a few minutes and only while nobody changes the group order." +
      (preview.reasons.length > 0 ? ` ${describeReconfirmation(preview.total, preview.budget, preview.reasons)}` : ""),
  };
}

type PlaceOutcome =
  | { kind: "placed"; order: OrderRow }
  | { kind: "reconfirm"; code: string; total: number; budget: BudgetCheck; reasons: ReconfirmReason[] };

/**
 * Places the group order the host previewed, or refuses, with the same
 * refusals as a personal order: no confirmation id, an unknown one, a used
 * one, an expired one, a group that changed since the preview, and the second
 * confirmation above 2,000 rupees or over the host's budget.
 */
export async function placeGroup(
  db: Db,
  user: UserRow,
  code: unknown,
  input: { confirmation_id?: string | null; reconfirmation_code?: string | null },
  now = new Date(),
): Promise<{ order: OrderView; group: GroupView }> {
  const confirmationId = typeof input.confirmation_id === "string" ? input.confirmation_id.trim() : "";
  if (!confirmationId) {
    throw badRequest("CONFIRMATION_REQUIRED", "Placing a group order needs the confirmation_id from its preview.");
  }

  const outcome = await db.transaction(async (tx): Promise<PlaceOutcome> => {
    const state = await loadGroup(tx, code, true);
    assertHost(state, user);
    assertOpen(state, now);

    const [preview] = await tx
      .select()
      .from(orderPreviews)
      .where(and(eq(orderPreviews.id, confirmationId), eq(orderPreviews.userId, user.id)))
      .for("update");
    // A personal cart's confirmation id, or another group's, is simply not valid here.
    if (!preview || preview.groupId !== state.group.id) {
      throw badRequest(
        "INVALID_CONFIRMATION",
        "That confirmation_id is not valid for this group order. Preview it again.",
      );
    }
    if (preview.consumedAt)
      throw conflict("CONFIRMATION_ALREADY_USED", "That confirmation_id has already been used to place an order.");
    if (preview.expiresAt.getTime() <= now.getTime())
      throw conflict(
        "CONFIRMATION_EXPIRED",
        "That confirmation_id has expired or was replaced by a newer preview. Preview the group order again.",
      );
    if (groupHash(state) !== preview.cartHash) {
      throw conflict(
        "CART_CHANGED",
        "Someone changed the group order after it was previewed, so the confirmation no longer matches. Preview it again and check the new total.",
      );
    }
    const { home, total } = assertOrderable(state, now);

    const budget = evaluateBudget(total, preview.requestBudget, state.host.defaultBudget);
    const reasons = reconfirmationReasons(total, budget);
    if (reasons.length > 0) {
      const supplied = typeof input.reconfirmation_code === "string" ? input.reconfirmation_code.trim() : "";
      if (!preview.reconfirmCode || supplied !== preview.reconfirmCode) {
        const reconfirm = preview.reconfirmCode ?? `rc_${randomBytes(9).toString("base64url")}`;
        if (!preview.reconfirmCode)
          await tx.update(orderPreviews).set({ reconfirmCode: reconfirm }).where(eq(orderPreviews.id, preview.id));
        return { kind: "reconfirm", code: reconfirm, total, budget, reasons };
      }
    }

    const leg = deliveryLeg(state.restaurant, home.point);
    const prep = Math.max(...state.lines.map((l) => l.dish.prepMinutes));
    const speed = config.simSpeed();

    // Who ordered what, frozen with the order.
    const split = state.members
      .map((m) => {
        const items = state.lines
          .filter((l) => l.userId === m.user.id)
          .map((l) => ({ dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price: l.dish.price }));
        return {
          user_id: m.user.id,
          name: m.name,
          subtotal: items.reduce((n, i) => n + i.unit_price * i.quantity, 0),
          items,
        };
      })
      .filter((m) => m.items.length > 0);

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
        ...planTimeline(now, prep, leg.travelMinutes, speed),
        groupId: state.group.id,
        split,
      })
      .returning();

    // The kitchen gets one line per dish: two people's dosas are four dosas.
    const merged = new Map<string, { dish: DishRow; quantity: number }>();
    for (const l of state.lines) {
      merged.set(l.dish.id, { dish: l.dish, quantity: (merged.get(l.dish.id)?.quantity ?? 0) + l.quantity });
    }
    await tx.insert(orderItems).values(
      [...merged.values()].map(({ dish, quantity }) => ({
        orderId: order!.id,
        dishId: dish.id,
        name: dish.name,
        unitPrice: dish.price,
        quantity,
        vegType: dish.vegType,
        allergens: dish.allergens,
      })),
    );
    await tx.update(orderPreviews).set({ consumedAt: now }).where(eq(orderPreviews.id, preview.id));
    await tx
      .update(groupOrders)
      .set({ status: "placed", orderId: order!.id, version: sql`${groupOrders.version} + 1`, updatedAt: now })
      .where(eq(groupOrders.id, state.group.id));
    return { kind: "placed", order: order! };
  });

  if (outcome.kind === "reconfirm") {
    // Thrown after the transaction committed, so the code it stored survives.
    throw conflict(
      "RECONFIRMATION_REQUIRED",
      `NOT PLACED YET. ${describeReconfirmation(outcome.total, outcome.budget, outcome.reasons)} ` +
        "Confirm a second time to place it.",
      { reconfirmation_code: outcome.code, reasons: outcome.reasons, total: outcome.total, budget: outcome.budget },
    );
  }
  const group = await viewGroup(db, user, code, now);
  return { order: group.order!, group };
}

/* -------------------------------------------------------------------------- */
/* Live                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * A short string that changes whenever a member should be shown something
 * new: the group's version, and the status of its order once placed. The live
 * stream compares it every tick and sends a fresh view only when it differs,
 * so an idle group costs two small queries a tick and no rebuilding.
 */
export async function groupSignature(db: Db, code: unknown, now = new Date()): Promise<string> {
  const clean = normalizeGroupCode(code);
  const [group] = await db
    .select({
      version: groupOrders.version,
      status: groupOrders.status,
      orderId: groupOrders.orderId,
      expiresAt: groupOrders.expiresAt,
    })
    .from(groupOrders)
    .where(eq(groupOrders.code, clean));
  if (!group) throw groupNotFound();
  let orderStatus = "";
  if (group.orderId) {
    const [order] = await db
      .select()
      .from(orders)
      .where(inArray(orders.id, [group.orderId]));
    if (order) orderStatus = orderView(order, [], now).status;
  }
  const expired = group.status === "open" && group.expiresAt.getTime() <= now.getTime();
  return `${group.version}:${expired ? "closed" : group.status}:${orderStatus}`;
}

export type GroupEvent = { event: "snapshot" | "update"; data: GroupView } | { event: "ping"; data: { at: string } };

/**
 * What a member's browser should be told about a group order, as it happens:
 * the whole view at once, and again whenever anyone changes anything or the
 * placed order moves on. Same shape as the order tracking stream (see
 * tracking.ts): the connection ends itself after `windowMs` and the browser
 * reconnects to a fresh snapshot.
 */
export async function* followGroup(
  db: Db,
  user: UserRow,
  code: unknown,
  options: {
    clock: () => Date;
    sleep: (ms: number) => Promise<unknown>;
    aborted: () => boolean;
    windowMs: number;
    tickMs: number;
    pingMs?: number;
  },
): AsyncGenerator<GroupEvent> {
  const { clock, sleep, aborted, windowMs, tickMs } = options;
  const pingMs = options.pingMs ?? 15_000;
  const started = clock().getTime();
  let lastSent = started;
  let signature = await groupSignature(db, code, clock());
  yield { event: "snapshot", data: await viewGroup(db, user, code, clock()) };

  while (!aborted()) {
    const left = windowMs - (clock().getTime() - started);
    if (left <= 0) return;
    await sleep(Math.max(20, Math.min(tickMs, left)));
    if (aborted()) return;
    const now = clock();
    const next = await groupSignature(db, code, now);
    if (next !== signature) {
      signature = next;
      lastSent = now.getTime();
      yield { event: "update", data: await viewGroup(db, user, code, now) };
    } else if (now.getTime() - lastSent >= pingMs) {
      lastSent = now.getTime();
      yield { event: "ping", data: { at: now.toISOString() } };
    }
  }
}

/* -------------------------------------------------------------------------- */
/* For assistants: start one, look at one                                      */
/* -------------------------------------------------------------------------- */

export interface GroupLinkView {
  message: string;
  /** The link to send to friends. A full address when the server knows its own, otherwise a path. */
  share_url: string;
  group: GroupView;
}

const linkFor = (origin: string | null | undefined, group: GroupView) =>
  `${(origin ?? "").replace(/\/+$/, "")}${group.share_path}`;

/** Starts a group order and words the result for an assistant to pass on. */
export async function startGroupLink(
  db: Db,
  host: UserRow,
  input: CreateGroupInput,
  origin: string | null | undefined,
  now = new Date(),
): Promise<GroupLinkView> {
  const group = await createGroup(db, host, input, now);
  const share_url = linkFor(origin, group);
  return {
    message:
      `Group order started at ${group.restaurant.name}. Give the user this link to send to their friends: ${share_url} ` +
      (group.item_count > 0
        ? `Their cart (${group.item_count} items, ${rupees(group.total)}) is now their share of it. `
        : "") +
      "Each friend joins with their own diet and allergies and adds their own dishes on that page. " +
      "The user, as host, checks the bill and places the order there: a group order cannot be placed through these tools.",
    share_url,
    group,
  };
}

/** The group order a user most recently hosted or joined, or one by code. */
export async function latestGroupLink(
  db: Db,
  user: UserRow,
  code: string | null | undefined,
  origin: string | null | undefined,
  now = new Date(),
): Promise<GroupLinkView> {
  let target = code?.trim() ? normalizeGroupCode(code) : null;
  if (!target) {
    const mine = await listGroups(db, user, now);
    target = (mine.find((g) => g.status === "open") ?? mine[0])?.code ?? null;
  }
  if (!target) {
    throw notFound("NO_GROUP_ORDER", "This account has no group order. Start one with start_group_order.");
  }
  const group = await viewGroup(db, user, target, now);
  const share_url = linkFor(origin, group);
  const people = group.members
    .map(
      (m) =>
        `${m.name}${m.is_host ? " (host)" : ""}: ${m.items.map((i) => `${i.quantity} x ${i.name}`).join(", ") || "nothing yet"}`,
    )
    .join("; ");
  return {
    message:
      `Group order at ${group.restaurant.name}, ${group.status}. ${people}. Total ${rupees(group.total)}. Link: ${share_url}` +
      (group.order ? ` Order ${group.order.order_id} is ${group.order.status}.` : ""),
    share_url,
    group,
  };
}
