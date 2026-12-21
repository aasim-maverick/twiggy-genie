import { relations } from "drizzle-orm";
import { boolean, doublePrecision, index, integer, pgEnum, pgTable, real, smallint, text } from "drizzle-orm/pg-core";
import { VEG_TYPES } from "@/domain/types";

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

export const restaurantsRelations = relations(restaurants, ({ many }) => ({
  dishes: many(dishes),
}));

export const dishesRelations = relations(dishes, ({ one }) => ({
  restaurant: one(restaurants, { fields: [dishes.restaurantId], references: [restaurants.id] }),
}));

export type RestaurantRow = typeof restaurants.$inferSelect;
export type DishRow = typeof dishes.$inferSelect;
