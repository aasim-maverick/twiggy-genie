/**
 * Core vocabulary of the Twiggy domain.
 *
 * Everything in `src/domain` is pure: no database, no HTTP, no clock, no env.
 * That is what lets the safety rules be unit-tested exhaustively and reused
 * unchanged by the REST API, the MCP server and the Genie agent.
 */

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** The closed allergen vocabulary used by the dataset. */
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export type City = (typeof CITIES)[number];

export interface LatLng {
  lat: number;
  lng: number;
}

/** The minimum a dish must expose for the dietary rules to judge it. */
export interface DishFacts {
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: readonly string[];
}

/** The part of a user profile the dietary rules care about. */
export interface DietaryProfile {
  diet: Diet;
  allergens: readonly Allergen[];
}
