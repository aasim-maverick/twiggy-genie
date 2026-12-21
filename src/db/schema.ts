import { relations } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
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
