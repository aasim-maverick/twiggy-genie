import { CITIES, type City, type LatLng } from "./types";

/**
 * City centres. The dataset scatters each city's restaurants within roughly
 * 8 km of these points, so a user who has given us only a city (which is all
 * an eval profile contains) is placed here: the fairest single guess.
 */
export const CITY_CENTRES: Record<City, LatLng> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, City> = {
  bangalore: "Bengaluru",
  bengalooru: "Bengaluru",
  blr: "Bengaluru",
  bombay: "Mumbai",
  bom: "Mumbai",
  "new delhi": "Delhi",
  "delhi ncr": "Delhi",
  ncr: "Delhi",
  dilli: "Delhi",
  hyd: "Hyderabad",
  madras: "Chennai",
  poona: "Pune",
};

/** Maps free text ("bangalore", " MUMBAI ") to one of our six cities, or `null`. */
export function resolveCity(input: unknown): City | null {
  if (typeof input !== "string") return null;
  const key = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (key === "") return null;
  const exact = CITIES.find((c) => c.toLowerCase() === key);
  return exact ?? CITY_ALIASES[key] ?? null;
}

const EARTH_RADIUS_KM = 6371;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance between two points, in kilometres. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/** The city whose centre is nearest to a point. Used to tell which city an address is in. */
export function nearestCity(point: LatLng): { city: City; km: number } {
  let best: { city: City; km: number } | null = null;
  for (const city of CITIES) {
    const km = haversineKm(point, CITY_CENTRES[city]);
    if (!best || km < best.km) best = { city, km };
  }
  return best!;
}
