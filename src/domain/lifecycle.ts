/**
 * The order lifecycle and its simulator.
 *
 *   PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 *                     (CANCELLED can replace the tail, while still cancellable)
 *
 * There is no background job moving orders along. When an order is placed we
 * plan the moment each status begins (the timeline) and store those five
 * timestamps. The status at any instant is then a pure function of the clock:
 * the last step whose time has come. That makes the simulator deterministic,
 * restart-proof, and correct on serverless hosts where no process stays alive.
 */

export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type LifecycleStatus = (typeof LIFECYCLE)[number];
export const ORDER_STATUSES = [...LIFECYCLE, "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface Timeline {
  placedAt: Date;
  acceptedAt: Date;
  preparingAt: Date;
  outForDeliveryAt: Date;
  deliveredAt: Date;
}

/** Simulated minutes after placement at which the restaurant accepts, then starts cooking. */
export const ACCEPT_AFTER_MINUTES = 1.5;
export const PREPARE_AFTER_MINUTES = 3;

/**
 * Plans every status change for an order.
 *
 * `speed` compresses time: at speed 10 one simulated minute lasts six real
 * seconds, so a 40-minute delivery plays out in four minutes. The promised ETA
 * (prep + travel) is honoured exactly: food leaves at `prep` and arrives at
 * `prep + travel` simulated minutes after placement.
 */
export function planTimeline(placedAt: Date, prepMinutes: number, travelMinutes: number, speed: number): Timeline {
  const msPerSimMinute = 60_000 / Math.max(speed, 0.001);
  const at = (simMinutes: number) => new Date(placedAt.getTime() + simMinutes * msPerSimMinute);
  const leavesAt = Math.max(prepMinutes, PREPARE_AFTER_MINUTES + 1);
  return {
    placedAt,
    acceptedAt: at(ACCEPT_AFTER_MINUTES),
    preparingAt: at(PREPARE_AFTER_MINUTES),
    outForDeliveryAt: at(leavesAt),
    deliveredAt: at(leavesAt + Math.max(travelMinutes, 1)),
  };
}

const STEPS: ReadonlyArray<[LifecycleStatus, keyof Timeline]> = [
  ["DELIVERED", "deliveredAt"],
  ["OUT_FOR_DELIVERY", "outForDeliveryAt"],
  ["PREPARING", "preparingAt"],
  ["ACCEPTED", "acceptedAt"],
  ["PLACED", "placedAt"],
];

/** The status of an order at `now`. A cancellation freezes it at CANCELLED. */
export function statusAt(timeline: Timeline, now: Date, cancelledAt?: Date | null): OrderStatus {
  if (cancelledAt) return "CANCELLED";
  for (const [status, key] of STEPS) {
    if (now.getTime() >= timeline[key].getTime()) return status;
  }
  return "PLACED";
}

/**
 * An order can be cancelled until the rider has picked it up. After that the
 * food is on the road and cancelling would waste it.
 */
export const CANCELLABLE: readonly OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING"];
export const isCancellable = (status: OrderStatus) => CANCELLABLE.includes(status);

/** Real seconds until delivery (0 once delivered). */
export function secondsUntilDelivery(timeline: Timeline, now: Date): number {
  return Math.max(0, Math.ceil((timeline.deliveredAt.getTime() - now.getTime()) / 1000));
}

/** When the next status change happens, or null when the order has finished. */
export function nextTransition(timeline: Timeline, now: Date): { status: LifecycleStatus; at: Date } | null {
  for (const [status, key] of [...STEPS].reverse()) {
    if (timeline[key].getTime() > now.getTime()) return { status, at: timeline[key] };
  }
  return null;
}

/** 0 to 1: how far along the journey from placed to delivered. */
export function progress(timeline: Timeline, now: Date): number {
  const total = timeline.deliveredAt.getTime() - timeline.placedAt.getTime();
  if (total <= 0) return 1;
  return Math.min(1, Math.max(0, (now.getTime() - timeline.placedAt.getTime()) / total));
}

/**
 * 0 to 1: how far the rider is along the road from the restaurant to the door.
 * 0 until pickup, 1 once delivered. Like the status, it is read off the clock,
 * so every client that asks at the same moment sees the rider in the same place.
 */
export function riderProgress(timeline: Timeline, now: Date): number {
  const leg = timeline.deliveredAt.getTime() - timeline.outForDeliveryAt.getTime();
  if (leg <= 0) return now.getTime() >= timeline.deliveredAt.getTime() ? 1 : 0;
  return Math.min(1, Math.max(0, (now.getTime() - timeline.outForDeliveryAt.getTime()) / leg));
}
