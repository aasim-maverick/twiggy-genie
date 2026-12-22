import type { Db } from "@/db/client";
import type { UserRow } from "@/db/schema";
import { haversineKm } from "@/domain";
import { getCatalogue } from "./catalogue";
import { trackOrder, type OrderView } from "./orders";

/**
 * Live order tracking (G3): the order, where the rider is, and a stream of
 * events that tells a client the moment anything changes.
 *
 * There is still no worker moving orders along. Status and rider position are
 * both read off the clock (src/domain/lifecycle.ts). "Pushing" therefore means
 * one thing: the server holds the connection open and sleeps until the next
 * planned change, so the client hears about it when it happens instead of
 * asking every few seconds whether it has.
 */

export interface TrackingView {
  order: OrderView;
  route: {
    from: { name: string; lat: number; lng: number };
    to: { label: string; lat: number; lng: number };
    distance_km: number;
    /** Null until the rider has picked the order up, and after a cancellation. */
    rider: { progress: number; lat: number; lng: number; km_left: number } | null;
  };
}

export type TrackingEvent =
  | { event: "snapshot" | "status"; data: TrackingView }
  | {
      event: "rider";
      data: {
        order_id: string;
        progress: number;
        lat: number;
        lng: number;
        km_left: number;
        seconds_until_delivery: number;
      };
    }
  | { event: "end"; data: { order_id: string; status: OrderView["status"] } }
  | { event: "ping"; data: { at: string } };

const FINAL = new Set(["DELIVERED", "CANCELLED"]);
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

export async function getTracking(
  db: Db,
  user: UserRow,
  orderId: string | null | undefined,
  now = new Date(),
): Promise<TrackingView> {
  const [detail, catalogue] = await Promise.all([trackOrder(db, user, orderId, now, true), getCatalogue(db)]);
  const { view: order, delivery, riderProgress } = detail;
  const restaurant = catalogue.restaurantById.get(order.restaurant.id);
  // A restaurant that has left the catalogue still has orders; draw its pin at the door rather than fail.
  const from = {
    name: order.restaurant.name,
    lat: restaurant?.lat ?? delivery.lat,
    lng: restaurant?.lng ?? delivery.lng,
  };
  const to = {
    label: [delivery.area, delivery.city].filter(Boolean).join(", "),
    lat: delivery.lat,
    lng: delivery.lng,
  };
  const distance = haversineKm(from, to);
  const onTheRoad = order.status === "OUT_FOR_DELIVERY" || order.status === "DELIVERED";
  return {
    order,
    route: {
      from,
      to,
      distance_km: round(distance, 2),
      rider: onTheRoad
        ? {
            progress: round(riderProgress, 3),
            lat: round(from.lat + (to.lat - from.lat) * riderProgress, 5),
            lng: round(from.lng + (to.lng - from.lng) * riderProgress, 5),
            km_left: round(distance * (1 - riderProgress), 2),
          }
        : null,
    },
  };
}

export interface FollowOptions {
  /** A live clock. */
  clock: () => Date;
  sleep: (ms: number) => Promise<unknown>;
  /** True once the client has gone away. */
  aborted: () => boolean;
  /**
   * How long one connection is kept. Serverless functions have a time limit, so
   * the stream ends itself before that and the browser's EventSource reconnects
   * on its own, picking up with a fresh snapshot. Nothing is lost in between,
   * because the state lives in the database and the clock, not in this loop.
   */
  windowMs: number;
  /** How often the rider's position is sent while the food is on the road. */
  tickMs: number;
  /** Silence longer than this gets a ping, so proxies keep the connection open. */
  pingMs?: number;
}

/**
 * Yields what a client should be told about one order, as it happens:
 * a snapshot at once, a `status` event at each change (including a
 * cancellation made from anywhere else), `rider` positions while the food is
 * on the road, and `end` when the order is finished.
 */
export async function* followOrder(
  db: Db,
  user: UserRow,
  first: TrackingView,
  options: FollowOptions,
): AsyncGenerator<TrackingEvent> {
  const { clock, sleep, aborted, windowMs, tickMs } = options;
  const pingMs = options.pingMs ?? 15_000;
  const orderId = first.order.order_id;
  const started = clock().getTime();
  let view = first;
  let lastStatus = view.order.status;
  let lastSent = started;

  yield { event: "snapshot", data: view };
  if (FINAL.has(lastStatus)) {
    yield { event: "end", data: { order_id: orderId, status: lastStatus } };
    return;
  }

  while (!aborted()) {
    const now = clock().getTime();
    const left = windowMs - (now - started);
    if (left <= 0) return;
    const untilChange = view.order.next_update ? new Date(view.order.next_update.at).getTime() - now + 20 : tickMs;
    await sleep(Math.max(20, Math.min(tickMs, untilChange, left)));
    if (aborted()) return;

    const at = clock();
    view = await getTracking(db, user, orderId, at);
    if (view.order.status !== lastStatus) {
      lastStatus = view.order.status;
      lastSent = at.getTime();
      yield { event: "status", data: view };
    }
    if (FINAL.has(lastStatus)) {
      yield { event: "end", data: { order_id: orderId, status: lastStatus } };
      return;
    }
    if (view.route.rider && lastStatus === "OUT_FOR_DELIVERY") {
      lastSent = at.getTime();
      yield {
        event: "rider",
        data: { order_id: orderId, ...view.route.rider, seconds_until_delivery: view.order.seconds_until_delivery },
      };
    } else if (at.getTime() - lastSent >= pingMs) {
      lastSent = at.getTime();
      yield { event: "ping", data: { at: at.toISOString() } };
    }
  }
}
