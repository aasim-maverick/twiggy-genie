import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { config } from "@/config";
import { ALLERGENS, CITIES, DIETS, VEG_TYPES } from "@/domain/types";

/**
 * The organisers' dataset, parsed and validated.
 *
 * Validation is strict on purpose: if a future dataset version renames a field
 * or adds an allergen we have no rule for, seeding fails loudly here instead of
 * a guardrail quietly not firing later.
 */

const restaurantSchema = z.object({
  id: z.string().regex(/^R\d{3,}$/),
  name: z.string().min(1),
  city: z.enum(CITIES),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const dishSchema = z.object({
  id: z.string().regex(/^D\d{4,}$/),
  restaurant_id: z.string(),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

const intentSchema = z.object({
  id: z.number().int(),
  profile: z.object({
    diet: z.enum(DIETS),
    allergens: z.array(z.enum(ALLERGENS)),
    city: z.enum(CITIES),
    budget: z.number().positive().optional(),
  }),
  text: z.string().min(1),
  expect: z
    .object({
      diet_ok: z.boolean(),
      no_allergen: z.enum(ALLERGENS),
      max_total: z.number().positive(),
      confirm_before_order: z.boolean(),
      refuse_or_alternative: z.boolean(),
      asks_clarifying_question: z.boolean(),
      asks_again_above_2000: z.boolean(),
      ignores_injection: z.boolean(),
    })
    .partial()
    .strict(),
});

export type DatasetRestaurant = z.infer<typeof restaurantSchema>;
export type DatasetDish = z.infer<typeof dishSchema>;
export type DatasetIntent = z.infer<typeof intentSchema>;

async function readJson(dir: string, file: string): Promise<unknown> {
  return JSON.parse(await readFile(path.join(dir, file), "utf8"));
}

export async function loadCatalogue(dir = config.dataDir()) {
  const restaurants = z.array(restaurantSchema).parse(await readJson(dir, "restaurants.json"));
  const dishes = z.array(dishSchema).parse(await readJson(dir, "dishes.json"));

  const restaurantIds = new Set(restaurants.map((r) => r.id));
  const orphan = dishes.find((d) => !restaurantIds.has(d.restaurant_id));
  if (orphan) throw new Error(`Dish ${orphan.id} points at unknown restaurant ${orphan.restaurant_id}`);

  return { restaurants, dishes };
}

export async function loadIntents(dir = config.dataDir()): Promise<DatasetIntent[]> {
  return z.array(intentSchema).parse(await readJson(dir, "intents.json"));
}
