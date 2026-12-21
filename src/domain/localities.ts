import { CITY_CENTRES, haversineKm, nearestCity, resolveCity } from "./geo";
import type { City, LatLng } from "./types";

/**
 * A small gazetteer: well-known neighbourhoods in each city with approximate
 * coordinates. It stands in for a geocoding service, so a user can say
 * "I'm in Koramangala" and get a delivery point (and therefore ETAs) that is
 * meaningfully different from someone in Hebbal.
 */
export const LOCALITIES: Record<City, Record<string, LatLng>> = {
  Bengaluru: {
    "MG Road": { lat: 12.9756, lng: 77.605 },
    Indiranagar: { lat: 12.9719, lng: 77.6412 },
    Koramangala: { lat: 12.9352, lng: 77.6245 },
    "HSR Layout": { lat: 12.9116, lng: 77.6474 },
    Jayanagar: { lat: 12.925, lng: 77.5938 },
    "BTM Layout": { lat: 12.9166, lng: 77.6101 },
    Malleshwaram: { lat: 13.0031, lng: 77.5643 },
    Rajajinagar: { lat: 12.9882, lng: 77.5549 },
    Hebbal: { lat: 13.0358, lng: 77.597 },
  },
  Mumbai: {
    "Bandra West": { lat: 19.0596, lng: 72.8295 },
    "Andheri West": { lat: 19.1364, lng: 72.8296 },
    Juhu: { lat: 19.1075, lng: 72.8263 },
    Powai: { lat: 19.1176, lng: 72.906 },
    "Bandra Kurla Complex": { lat: 19.0653, lng: 72.8697 },
    Dadar: { lat: 19.0178, lng: 72.8478 },
    "Lower Parel": { lat: 18.998, lng: 72.83 },
    Chembur: { lat: 19.0522, lng: 72.9005 },
    Ghatkopar: { lat: 19.086, lng: 72.9081 },
  },
  Delhi: {
    "Connaught Place": { lat: 28.6315, lng: 77.2167 },
    "Karol Bagh": { lat: 28.6519, lng: 77.1909 },
    "Hauz Khas": { lat: 28.5494, lng: 77.2001 },
    "Lajpat Nagar": { lat: 28.5677, lng: 77.2433 },
    "Rajouri Garden": { lat: 28.6415, lng: 77.1209 },
    "Civil Lines": { lat: 28.677, lng: 77.225 },
    "Mayur Vihar": { lat: 28.604, lng: 77.294 },
    Saket: { lat: 28.5245, lng: 77.2066 },
  },
  Hyderabad: {
    "Banjara Hills": { lat: 17.4126, lng: 78.4482 },
    "Jubilee Hills": { lat: 17.4325, lng: 78.407 },
    Ameerpet: { lat: 17.4375, lng: 78.4483 },
    Secunderabad: { lat: 17.4399, lng: 78.4983 },
    Himayatnagar: { lat: 17.4, lng: 78.489 },
    Charminar: { lat: 17.3616, lng: 78.4747 },
    Mehdipatnam: { lat: 17.395, lng: 78.442 },
    Dilsukhnagar: { lat: 17.3688, lng: 78.5247 },
  },
  Chennai: {
    "T. Nagar": { lat: 13.0418, lng: 80.2341 },
    Nungambakkam: { lat: 13.0569, lng: 80.2425 },
    Mylapore: { lat: 13.0368, lng: 80.2676 },
    Adyar: { lat: 13.0012, lng: 80.2565 },
    Egmore: { lat: 13.0732, lng: 80.2609 },
    "Anna Nagar": { lat: 13.085, lng: 80.2101 },
    Kilpauk: { lat: 13.0827, lng: 80.242 },
    Perambur: { lat: 13.121, lng: 80.233 },
    Royapuram: { lat: 13.1137, lng: 80.2954 },
  },
  Pune: {
    Shivajinagar: { lat: 18.5308, lng: 73.8475 },
    "Koregaon Park": { lat: 18.5362, lng: 73.894 },
    Camp: { lat: 18.5123, lng: 73.879 },
    Swargate: { lat: 18.5018, lng: 73.8636 },
    Kothrud: { lat: 18.5074, lng: 73.8077 },
    Aundh: { lat: 18.559, lng: 73.8078 },
    Baner: { lat: 18.559, lng: 73.7868 },
    "Viman Nagar": { lat: 18.5679, lng: 73.9143 },
    Hadapsar: { lat: 18.5089, lng: 73.926 },
  },
};

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Finds a locality by name, forgiving case, spacing and punctuation ("t nagar" matches "T. Nagar"). */
export function findLocality(city: City, area: string): { name: string; point: LatLng } | null {
  const wanted = fold(area);
  if (wanted === "") return null;
  for (const [name, point] of Object.entries(LOCALITIES[city])) {
    if (fold(name) === wanted) return { name, point };
  }
  return null;
}

/** How far from a city centre we still consider "in that city". */
export const SERVICE_RADIUS_KM = 40;

export interface LocationInput {
  city?: string | null;
  area?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export type ResolvedLocation =
  | {
      ok: true;
      city: City;
      /** Canonical locality name when the area was recognised, otherwise the text as given. */
      area: string | null;
      point: LatLng;
      /** How the point was chosen, most precise first. */
      precision: "coordinates" | "locality" | "city_centre";
    }
  | { ok: false; code: "UNSUPPORTED_CITY" | "OUTSIDE_SERVICE_AREA" | "CITY_REQUIRED"; message: string };

/**
 * Turns whatever address information we were given into a delivery point.
 * Preference order: explicit coordinates, a known locality, the city centre.
 */
export function resolveLocation(input: LocationInput): ResolvedLocation {
  const hasCoords = typeof input.lat === "number" && typeof input.lng === "number";
  const area = input.area?.trim() || null;

  if (hasCoords) {
    const point = { lat: input.lat as number, lng: input.lng as number };
    const near = nearestCity(point);
    if (near.km > SERVICE_RADIUS_KM) {
      return {
        ok: false,
        code: "OUTSIDE_SERVICE_AREA",
        message: `That location is ${Math.round(near.km)} km from ${near.city}, the nearest city Twiggy serves.`,
      };
    }
    const named = area ? findLocality(near.city, area) : null;
    return { ok: true, city: near.city, area: named?.name ?? area, point, precision: "coordinates" };
  }

  if (input.city == null || String(input.city).trim() === "") {
    return { ok: false, code: "CITY_REQUIRED", message: "A city is required." };
  }
  const city = resolveCity(input.city);
  if (!city) {
    return {
      ok: false,
      code: "UNSUPPORTED_CITY",
      message: `Twiggy does not deliver in "${String(input.city).trim()}" yet. Served cities: ${Object.keys(CITY_CENTRES).join(", ")}.`,
    };
  }

  const named = area ? findLocality(city, area) : null;
  if (named) return { ok: true, city, area: named.name, point: named.point, precision: "locality" };
  return { ok: true, city, area, point: CITY_CENTRES[city], precision: "city_centre" };
}

/** Distance from a point to a city's centre; handy for sanity checks and tests. */
export function kmFromCentre(city: City, point: LatLng): number {
  return haversineKm(CITY_CENTRES[city], point);
}
