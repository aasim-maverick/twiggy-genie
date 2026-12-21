import { haversineKm } from "./geo";
import type { LatLng } from "./types";

/**
 * Delivery ETA = kitchen prep time + distance-based travel time (brief, M2).
 *
 * Travel model, kept deliberately simple so anyone can check it by hand:
 *   road km  = straight-line km x 1.3   (streets are never straight)
 *   minutes  = road km / 24 km/h        (a delivery bike in Indian city traffic)
 *   rounded up, never less than 3 minutes (handover at both ends).
 */
export const ROAD_DETOUR_FACTOR = 1.3;
export const RIDER_SPEED_KMH = 24;
export const MIN_TRAVEL_MINUTES = 3;

export function travelMinutes(distanceKm: number): number {
  const minutes = ((distanceKm * ROAD_DETOUR_FACTOR) / RIDER_SPEED_KMH) * 60;
  return Math.max(MIN_TRAVEL_MINUTES, Math.ceil(minutes));
}

export interface DeliveryEstimate {
  /** Straight-line distance, one decimal place. */
  distanceKm: number;
  travelMinutes: number;
  prepMinutes: number;
  /** prepMinutes + travelMinutes */
  etaMinutes: number;
}

/**
 * ETA for one dish or a whole order.
 *
 * For several dishes pass every prep time: a kitchen cooks an order in
 * parallel, so the order is ready when its slowest dish is, not after the sum.
 */
export function estimateDelivery(
  restaurant: LatLng,
  dropoff: LatLng,
  prepMinutes: number | readonly number[],
): DeliveryEstimate {
  const km = haversineKm(restaurant, dropoff);
  const travel = travelMinutes(km);
  const prep = typeof prepMinutes === "number" ? prepMinutes : Math.max(0, ...prepMinutes);
  return {
    distanceKm: Math.round(km * 10) / 10,
    travelMinutes: travel,
    prepMinutes: prep,
    etaMinutes: prep + travel,
  };
}
