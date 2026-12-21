import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { users, type UserRow } from "@/db/schema";
import {
  normalizeAllergens,
  normalizeDiet,
  resolveLocation,
  type Allergen,
  type Diet,
  type DietaryProfile,
  type LatLng,
} from "@/domain";
import { badRequest, notFound } from "./errors";

/** What a client may send to create or change a profile. Everything optional; `null` clears. */
export interface ProfileInput {
  name?: string;
  diet?: string;
  allergens?: readonly string[];
  default_budget?: number | null;
  address?: {
    line?: string | null;
    area?: string | null;
    city?: string | null;
    lat?: number | null;
    lng?: number | null;
  } | null;
}

/** The shape every API returns for a user. Never includes the password hash. */
export interface PublicUser {
  id: string;
  email: string | null;
  name: string;
  diet: Diet;
  allergens: Allergen[];
  /** Allergies the user mentioned that Twiggy has no label for and therefore cannot check. */
  allergen_notes: string[];
  default_budget: number | null;
  address: { line: string | null; area: string | null; city: string; lat: number; lng: number } | null;
  is_eval: boolean;
  created_at: string;
}

export const MAX_BUDGET = 100_000;

export function toPublicUser(row: UserRow): PublicUser {
  const located = row.city != null && row.lat != null && row.lng != null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    diet: row.diet,
    allergens: row.allergens as Allergen[],
    allergen_notes: row.allergenNotes,
    default_budget: row.defaultBudget,
    address: located ? { line: row.addressLine, area: row.area, city: row.city!, lat: row.lat!, lng: row.lng! } : null,
    is_eval: row.isEval,
    created_at: row.createdAt.toISOString(),
  };
}

/** The slice of a user the dietary rules need. */
export function dietaryProfileOf(row: UserRow): DietaryProfile {
  return { diet: row.diet, allergens: row.allergens as Allergen[] };
}

/** Where to deliver, or null when the user has not given an address yet. */
export function deliveryPointOf(row: UserRow): LatLng | null {
  return row.lat != null && row.lng != null ? { lat: row.lat, lng: row.lng } : null;
}

type UserPatch = Partial<
  Pick<
    UserRow,
    "name" | "diet" | "allergens" | "allergenNotes" | "defaultBudget" | "addressLine" | "area" | "city" | "lat" | "lng"
  >
>;

/**
 * Validates and normalises profile input into database columns.
 * The one place that decides what a valid profile is, shared by signup,
 * profile edits and the eval-token endpoint.
 */
export function buildProfilePatch(input: ProfileInput): UserPatch {
  const patch: UserPatch = {};

  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length > 80) throw badRequest("INVALID_NAME", "Name must be 80 characters or fewer.");
    patch.name = name;
  }

  if (input.diet !== undefined) {
    const diet = normalizeDiet(input.diet);
    if (!diet) {
      throw badRequest("INVALID_DIET", `Unknown diet "${input.diet}". Use veg, jain, eggetarian or nonveg.`, {
        allowed: ["veg", "jain", "eggetarian", "nonveg"],
      });
    }
    patch.diet = diet;
  }

  if (input.allergens !== undefined) {
    const { known, unknown } = normalizeAllergens(input.allergens);
    patch.allergens = known;
    patch.allergenNotes = unknown.map((u) => u.slice(0, 40)).slice(0, 10);
  }

  if (input.default_budget !== undefined) {
    if (input.default_budget === null) {
      patch.defaultBudget = null;
    } else {
      const budget = Math.round(input.default_budget);
      if (!Number.isFinite(budget) || budget < 1 || budget > MAX_BUDGET) {
        throw badRequest("INVALID_BUDGET", `Budget must be between ₹1 and ₹${MAX_BUDGET.toLocaleString("en-IN")}.`);
      }
      patch.defaultBudget = budget;
    }
  }

  if (input.address !== undefined) {
    if (input.address === null) {
      Object.assign(patch, { addressLine: null, area: null, city: null, lat: null, lng: null });
    } else {
      const location = resolveLocation(input.address);
      if (!location.ok) throw badRequest(location.code, location.message);
      patch.addressLine = input.address.line?.trim().slice(0, 200) || null;
      patch.area = location.area?.slice(0, 80) ?? null;
      patch.city = location.city;
      patch.lat = location.point.lat;
      patch.lng = location.point.lng;
    }
  }

  return patch;
}

export async function getUser(db: Db, userId: string): Promise<UserRow> {
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  if (!row) throw notFound("USER_NOT_FOUND", "That user no longer exists.");
  return row;
}

export async function updateProfile(db: Db, userId: string, input: ProfileInput, now = new Date()): Promise<UserRow> {
  const patch = buildProfilePatch(input);
  if (Object.keys(patch).length === 0) return getUser(db, userId);
  const [row] = await db
    .update(users)
    .set({ ...patch, updatedAt: now })
    .where(eq(users.id, userId))
    .returning();
  if (!row) throw notFound("USER_NOT_FOUND", "That user no longer exists.");
  return row;
}
