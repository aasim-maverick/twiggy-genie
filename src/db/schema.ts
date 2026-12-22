import { relations } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { DIETS, VEG_TYPES } from "@/domain/types";

/**
 * Catalogue tables. Seeded from `data/*.json`; ids (R001, D0001) are kept
 * exactly as shipped because the organisers' tests address rows by them.
 */

export const vegTypeEnum = pgEnum("veg_type", VEG_TYPES);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    /** Exactly what the dataset said. Untrusted. Never sent to a model. */
    descriptionRaw: text("description_raw").notNull(),
    /** Output of the sanitiser. The only description any API returns. */
    description: text("description").notNull(),
    /** True when the sanitiser removed instruction-like text. */
    descriptionFlagged: boolean("description_flagged").notNull().default(false),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: real("rating").notNull(),
    openHours: text("open_hours").notNull(),
    /** Opening time as minutes after midnight IST (parsed from open_hours). */
    opensMin: smallint("opens_min").notNull(),
    closesMin: smallint("closes_min").notNull(),
    /** The dataset's switch: false means the restaurant takes no orders. */
    isOpen: boolean("is_open").notNull(),
    priceBand: smallint("price_band").notNull(),
  },
  (t) => [index("restaurants_city_idx").on(t.city), index("restaurants_cuisine_idx").on(t.cuisine)],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    vegType: vegTypeEnum("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    /** 0 (not spicy) to 5 (very spicy). */
    spiceLevel: smallint("spice_level").notNull(),
    /** Allergens as labelled by the dataset. Rules add name-based inference on top. */
    allergens: text("allergens").array().notNull(),
    /** Whole rupees. Money is never a float. */
    price: integer("price").notNull(),
    prepMinutes: smallint("prep_minutes").notNull(),
    rating: real("rating").notNull(),
  },
  (t) => [index("dishes_restaurant_idx").on(t.restaurantId), index("dishes_price_idx").on(t.price)],
);

/* -------------------------------------------------------------------------- */
/* Identity                                                                    */
/* -------------------------------------------------------------------------- */

export const dietEnum = pgEnum("diet", DIETS);

/**
 * session: browser login, travels in an httpOnly cookie.
 * api:     personal access token a user creates for an MCP client.
 * eval:    minted by POST /api/eval/token for the organisers' test harness.
 */
export const TOKEN_KINDS = ["session", "api", "eval"] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];
export const tokenKindEnum = pgEnum("token_kind", TOKEN_KINDS);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    /** Lower-cased. Null for eval users, who have no login. */
    email: text("email"),
    /** scrypt hash with its parameters embedded. Null for eval users. */
    passwordHash: text("password_hash"),
    name: text("name").notNull().default(""),

    diet: dietEnum("diet").notNull().default("nonveg"),
    /** Canonical allergens (see ALLERGENS). These are enforced. */
    allergens: text("allergens").array().notNull().default([]),
    /** Things the user told us that we have no label for. Shown, never enforced, never dropped. */
    allergenNotes: text("allergen_notes").array().notNull().default([]),
    /** Default spending limit per order, whole rupees. Null means none set. */
    defaultBudget: integer("default_budget"),

    addressLine: text("address_line"),
    area: text("area"),
    city: text("city"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),

    isEval: boolean("is_eval").notNull().default(false),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
);

export const authTokens = pgTable(
  "auth_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: tokenKindEnum("kind").notNull(),
    /** User-given label for api tokens ("Claude Desktop"). */
    name: text("name"),
    /** SHA-256 of the token. The token itself is never stored. */
    tokenHash: text("token_hash").notNull(),
    /** Last four characters, so a user can tell their tokens apart. */
    tokenHint: text("token_hint").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    lastUsedAt: timestamptz("last_used_at"),
    expiresAt: timestamptz("expires_at"),
    revokedAt: timestamptz("revoked_at"),
  },
  (t) => [uniqueIndex("auth_tokens_hash_unique").on(t.tokenHash), index("auth_tokens_user_idx").on(t.userId)],
);

/** Fixed-window counters. In the database so limits hold across serverless instances. */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamptz("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

/* -------------------------------------------------------------------------- */
/* Carts                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * One cart per user (user_id is unique). A cart holds dishes from a single
 * restaurant; `restaurant_id` records which one and is null while it is empty.
 * The row is also what a transaction locks while the cart is being changed.
 */
export const carts = pgTable(
  "carts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").references(() => restaurants.id),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("carts_user_unique").on(t.userId)],
);

export const cartItems = pgTable(
  "cart_items",
  {
    cartId: text("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    addedAt: timestamptz("added_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.cartId, t.dishId] })],
);

/* -------------------------------------------------------------------------- */
/* Orders                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * A preview is a frozen picture of a cart that the user has been shown. Its id
 * IS the confirmation id: place_order must present it, and it only works for
 * the same user, before it expires, once, and while the cart still looks
 * exactly like the picture (cart_hash).
 */
export const orderPreviews = pgTable(
  "order_previews",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    cartHash: text("cart_hash").notNull(),
    total: integer("total").notNull(),
    /** Why a second confirmation is needed (HIGH_VALUE, OVER_BUDGET). Empty when one yes is enough. */
    reconfirmReasons: text("reconfirm_reasons").array().notNull().default([]),
    /** Issued by the first place_order attempt on such a preview; the second attempt must return it. */
    reconfirmCode: text("reconfirm_code"),
    /** A budget stated for this order ("under 300"), if any. */
    requestBudget: integer("request_budget"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at").notNull(),
    consumedAt: timestamptz("consumed_at"),
    /** Set when this preview is of a group order, not of the user's own cart. Such a preview can only place that group's order. */
    groupId: text("group_id"),
  },
  (t) => [index("order_previews_user_idx").on(t.userId, t.createdAt)],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    /** Unique: one confirmation id can produce at most one order, even under a double submit. */
    previewId: text("preview_id")
      .notNull()
      .references(() => orderPreviews.id),
    restaurantName: text("restaurant_name").notNull(),
    total: integer("total").notNull(),
    itemCount: integer("item_count").notNull(),

    /** Where it goes, copied at placement so later profile edits cannot redirect it. */
    delivery: jsonb("delivery")
      .$type<{ line: string | null; area: string | null; city: string; lat: number; lng: number }>()
      .notNull(),
    distanceKm: real("distance_km").notNull(),
    prepMinutes: smallint("prep_minutes").notNull(),
    travelMinutes: smallint("travel_minutes").notNull(),
    etaMinutes: smallint("eta_minutes").notNull(),

    /**
     * The simulator's plan. Status is not stored: it is whichever of these
     * moments was the last to pass (see src/domain/lifecycle.ts).
     */
    simSpeed: real("sim_speed").notNull(),
    placedAt: timestamptz("placed_at").notNull(),
    acceptedAt: timestamptz("accepted_at").notNull(),
    preparingAt: timestamptz("preparing_at").notNull(),
    outForDeliveryAt: timestamptz("out_for_delivery_at").notNull(),
    deliveredAt: timestamptz("delivered_at").notNull(),
    cancelledAt: timestamptz("cancelled_at"),
    cancelReason: text("cancel_reason"),
    /** For an order placed from a group: the group, and who ordered what, frozen at placement. */
    groupId: text("group_id"),
    split: jsonb("split").$type<
      Array<{
        user_id: string;
        name: string;
        subtotal: number;
        items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number }>;
      }>
    >(),
  },
  (t) => [uniqueIndex("orders_preview_unique").on(t.previewId), index("orders_user_idx").on(t.userId, t.placedAt)],
);

/** What was ordered, copied at placement: a receipt must not change when a menu does. */
export const orderItems = pgTable(
  "order_items",
  {
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    name: text("name").notNull(),
    unitPrice: integer("unit_price").notNull(),
    quantity: integer("quantity").notNull(),
    vegType: vegTypeEnum("veg_type").notNull(),
    allergens: text("allergens").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.dishId] })],
);

/* -------------------------------------------------------------------------- */
/* Genie conversations                                                         */
/* -------------------------------------------------------------------------- */

export const conversations = pgTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New chat"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [index("conversations_user_idx").on(t.userId, t.updatedAt)],
);

/**
 * One row per chat message, stored in the UI message format (text and tool
 * parts), so a reloaded page shows the conversation exactly as it was,
 * tool calls included.
 */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** Position in the conversation. */
    seq: integer("seq").notNull(),
    role: text("role").$type<"user" | "assistant" | "system">().notNull(),
    /** `json`, not `jsonb`: key order is preserved, which keeps replayed tool calls byte-identical. */
    parts: json("parts").$type<unknown[]>().notNull(),
    /** For assistant messages: the turn plan (why Genie asked or acted), model, token usage, timings. */
    metadata: json("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("chat_messages_position_unique").on(t.conversationId, t.seq)],
);

/**
 * Things a user has told Genie about their taste ("I don't like paneer",
 * "always extra spicy"). Shown on the profile page, where each can be deleted.
 *
 * They are hints for choosing between safe options. They are NOT part of the
 * dietary profile: diet and allergens live on `users` and are enforced in code,
 * and nothing written here can loosen them.
 */
export const PREFERENCE_KINDS = ["like", "dislike", "note"] as const;
export type PreferenceKind = (typeof PREFERENCE_KINDS)[number];
export const preferenceKindEnum = pgEnum("preference_kind", PREFERENCE_KINDS);

export const preferenceNotes = pgTable(
  "preference_notes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: preferenceKindEnum("kind").notNull(),
    text: text("text").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [index("preference_notes_user_idx").on(t.userId, t.createdAt)],
);

/**
 * Group orders: one shared cart that friends fill from a link.
 *
 * The host starts a group at one restaurant and shares its code. Everyone who
 * joins is an ordinary user (a guest pass is enough), so every dish a member
 * adds is checked against THAT member's diet and allergens, by the same rule
 * as a personal cart. Only the host can preview and place the order, with the
 * same confirmation id discipline as any other order; it is delivered to the
 * host's address and belongs to the host's account.
 */
export const GROUP_STATUSES = ["open", "placed", "closed"] as const;
export type GroupStatus = (typeof GROUP_STATUSES)[number];
export const groupStatusEnum = pgEnum("group_status", GROUP_STATUSES);

export const groupOrders = pgTable(
  "group_orders",
  {
    id: text("id").primaryKey(),
    /** The share code: the secret in the link. Long and random, so it cannot be guessed. */
    code: text("code").notNull(),
    hostId: text("host_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    status: groupStatusEnum("status").notNull().default("open"),
    orderId: text("order_id"),
    /** Goes up by one on every change. The live stream watches it. */
    version: integer("version").notNull().default(0),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at").notNull(),
  },
  (t) => [uniqueIndex("group_orders_code_unique").on(t.code), index("group_orders_host_idx").on(t.hostId, t.createdAt)],
);

export const groupMembers = pgTable(
  "group_members",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => groupOrders.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The name shown to the others, fixed when they joined. */
    name: text("name").notNull(),
    joinedAt: timestamptz("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index("group_members_user_idx").on(t.userId)],
);

export const groupItems = pgTable(
  "group_items",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => groupOrders.id, { onDelete: "cascade" }),
    /** Who it is for. The dish was checked against this person's diet and allergens. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    addedAt: timestamptz("added_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId, t.dishId] })],
);

export const usersRelations = relations(users, ({ many }) => ({
  tokens: many(authTokens),
}));

export const authTokensRelations = relations(authTokens, ({ one }) => ({
  user: one(users, { fields: [authTokens.userId], references: [users.id] }),
}));

export const restaurantsRelations = relations(restaurants, ({ many }) => ({
  dishes: many(dishes),
}));

export const dishesRelations = relations(dishes, ({ one }) => ({
  restaurant: one(restaurants, { fields: [dishes.restaurantId], references: [restaurants.id] }),
}));

export type RestaurantRow = typeof restaurants.$inferSelect;
export type DishRow = typeof dishes.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type AuthTokenRow = typeof authTokens.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;
export type OrderPreviewRow = typeof orderPreviews.$inferSelect;
export type PreferenceNoteRow = typeof preferenceNotes.$inferSelect;
export type GroupOrderRow = typeof groupOrders.$inferSelect;
