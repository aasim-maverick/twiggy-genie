import { loadCatalogue } from "@/db/dataset";
import {
  CITY_CENTRES,
  parseOpeningHours,
  sanitizeUntrustedText,
  type Allergen,
  type Catalogue,
  type City,
  type Diet,
  type Viewer,
} from "@/domain";

let cached: Promise<Catalogue> | null = null;

/** The real dataset as a pure-domain catalogue: no database needed to test search. */
export function datasetCatalogue(): Promise<Catalogue> {
  cached ??= loadCatalogue().then((data) => ({
    restaurants: data.restaurants.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: sanitizeUntrustedText(r.description).clean,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      ...parseOpeningHours(r.open_hours)!,
      isOpen: r.is_open,
      priceBand: r.price_band,
    })),
    dishes: data.dishes.map((d) => ({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    })),
  }));
  return cached;
}

/** Someone living at the centre of `city`. */
export const viewer = (
  city: City,
  diet: Diet = "nonveg",
  allergens: Allergen[] = [],
  budget: number | null = null,
): Viewer => ({
  profile: { diet, allergens },
  home: { city, point: CITY_CENTRES[city] },
  budget,
});
