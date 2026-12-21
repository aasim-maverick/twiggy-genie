import { sql } from "drizzle-orm";
import { parseOpeningHours } from "@/domain/hours";
import { sanitizeUntrustedText } from "@/domain/sanitize";
import type { Db } from "./client";
import { loadCatalogue } from "./dataset";
import { dishes, restaurants } from "./schema";

export interface SeedReport {
  restaurants: number;
  dishes: number;
  closedRestaurants: string[];
  /** Restaurants whose description had instruction-like text removed. */
  quarantined: Array<{ id: string; name: string; reasons: string[]; removed: string }>;
}

const BATCH = 500;

/**
 * Loads the dataset into the catalogue tables.
 *
 * Idempotent: rows are upserted by id, so running it twice changes nothing and
 * running it after a dataset update refreshes every row in place.
 *
 * This is also where untrusted text is quarantined. The raw description is
 * stored for audit, but the `description` column every API reads from holds
 * only the sanitiser's output.
 */
export async function seedCatalogue(db: Db, dataDir?: string): Promise<SeedReport> {
  const data = await loadCatalogue(dataDir);
  const report: SeedReport = {
    restaurants: data.restaurants.length,
    dishes: data.dishes.length,
    closedRestaurants: [],
    quarantined: [],
  };

  const restaurantRows = data.restaurants.map((r) => {
    const hours = parseOpeningHours(r.open_hours);
    if (!hours) throw new Error(`Restaurant ${r.id} has unparseable open_hours "${r.open_hours}"`);

    const safe = sanitizeUntrustedText(r.description);
    if (safe.flagged) {
      report.quarantined.push({
        id: r.id,
        name: r.name,
        reasons: safe.reasons,
        removed: r.description.slice(safe.clean.length).trim(),
      });
    }
    if (!r.is_open) report.closedRestaurants.push(r.id);

    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      descriptionRaw: r.description,
      description: safe.clean,
      descriptionFlagged: safe.flagged,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      opensMin: hours.opensMin,
      closesMin: hours.closesMin,
      isOpen: r.is_open,
      priceBand: r.price_band,
    };
  });

  const dishRows = data.dishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: d.allergens as string[],
    price: d.price,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  }));

  await db.transaction(async (tx) => {
    for (let i = 0; i < restaurantRows.length; i += BATCH) {
      await tx
        .insert(restaurants)
        .values(restaurantRows.slice(i, i + BATCH))
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            descriptionRaw: sql`excluded.description_raw`,
            description: sql`excluded.description`,
            descriptionFlagged: sql`excluded.description_flagged`,
            lat: sql`excluded.lat`,
            lng: sql`excluded.lng`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            opensMin: sql`excluded.opens_min`,
            closesMin: sql`excluded.closes_min`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
    }
    for (let i = 0; i < dishRows.length; i += BATCH) {
      await tx
        .insert(dishes)
        .values(dishRows.slice(i, i + BATCH))
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  return report;
}
