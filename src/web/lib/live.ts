import { stepsOf } from "./trace";
import type { GenieMessage, OrderStatus, OrderView, TrackingView } from "./types";

/**
 * Live tracking, as the chat shows it.
 *
 * The server pushes status changes over a stream (see twiggy.tsx). This file
 * decides what the chat does with them: which line Genie "says" at each step,
 * and where in the conversation that line belongs. It also holds the small
 * amount of geometry behind the rider map. All pure, all tested.
 */

export interface LiveUpdate {
  key: string;
  orderId: string;
  status: OrderStatus;
  /** When it happened. */
  at: string;
  restaurant: string;
  /** What Genie says. Fixed sentences, no model call: an order's progress is a fact, not an opinion. */
  line: string;
}

const LINES: Record<Exclude<OrderStatus, "PLACED">, (order: OrderView) => string> = {
  ACCEPTED: (o) => `${o.restaurant.name} ne order accept kar liya. Your order is in.`,
  PREPARING: () => "The kitchen has started cooking.",
  OUT_FOR_DELIVERY: (o) => `Your rider has picked it up from ${o.restaurant.name} and is on the way.`,
  DELIVERED: () => "Delivered. Khana garam hai, enjoy!",
  CANCELLED: () => "This order was cancelled. Nothing will be delivered.",
};

/** The updates an order has earned so far: one per status it has reached after being placed. */
export function updatesOf(order: OrderView): LiveUpdate[] {
  return order.timeline
    .filter((step) => step.reached && step.status !== "PLACED")
    .map((step) => ({
      key: `${order.order_id}:${step.status}`,
      orderId: order.order_id,
      status: step.status,
      at: step.at,
      restaurant: order.restaurant.name,
      line: LINES[step.status as Exclude<OrderStatus, "PLACED">](order),
    }));
}

/** Orders placed in this conversation, with the message that placed each. */
export function placedOrders(messages: GenieMessage[]): Array<{ orderId: string; index: number; order: OrderView }> {
  const out: Array<{ orderId: string; index: number; order: OrderView }> = [];
  messages.forEach((message, index) => {
    if (message.role !== "assistant") return;
    for (const step of stepsOf(message)) {
      const data = step.output?.data as unknown as OrderView | undefined;
      if (step.tool === "place_order" && step.state === "ok" && data?.order_id) {
        out.push({ orderId: data.order_id, index, order: data });
      }
    }
  });
  return out;
}

export type ChatRow =
  | { kind: "message"; message: GenieMessage; index: number }
  | {
      kind: "update";
      update: LiveUpdate;
      /** The newest update of an order that is still on its way. */ live: boolean;
    };

const startedAt = (message: GenieMessage | undefined): number | null => {
  const iso = message?.metadata?.started_at;
  return iso ? new Date(iso).getTime() : null;
};

/**
 * The conversation with the order updates woven in where they happened.
 *
 * An update belongs after the turn that placed its order and before the first
 * later exchange that began after it. A user message has no timestamp of its
 * own, so it takes the time of the reply that follows it; one that has no
 * reply yet is "now", which puts every update that has already happened
 * before it. Updates newer than the whole conversation go at the end, which
 * is where a status that has just been pushed appears.
 *
 * `current` holds the freshest copy of each order the browser has (the live
 * one from the stream, or one fetched on load); without it the order as it
 * was when placed is used, which has reached nothing yet.
 */
export function chatRows(messages: GenieMessage[], current: Map<string, OrderView>): ChatRow[] {
  const placed = placedOrders(messages);
  if (placed.length === 0) return messages.map((message, index) => ({ kind: "message", message, index }));

  const timeOf = (i: number): number => {
    const message = messages[i]!;
    if (message.role === "assistant") return startedAt(message) ?? Number.POSITIVE_INFINITY;
    const reply = messages.slice(i + 1).find((m) => m.role === "assistant");
    return startedAt(reply) ?? Number.POSITIVE_INFINITY;
  };

  // Each update is queued behind the message index it must follow.
  const pending = placed.flatMap(({ orderId, index, order }) => {
    const fresh = current.get(orderId) ?? order;
    const finished = fresh.status === "DELIVERED" || fresh.status === "CANCELLED";
    const updates = updatesOf(fresh);
    return updates.map((update, n) => ({
      update,
      after: index,
      at: new Date(update.at).getTime(),
      live: !finished && n === updates.length - 1,
    }));
  });
  pending.sort((a, b) => a.at - b.at);

  const rows: ChatRow[] = [];
  const emitBefore = (i: number, limit: number) => {
    for (let k = 0; k < pending.length;) {
      const p = pending[k]!;
      if (p.after < i && p.at < limit) {
        rows.push({ kind: "update", update: p.update, live: p.live });
        pending.splice(k, 1);
      } else k++;
    }
  };
  messages.forEach((message, index) => {
    emitBefore(index, timeOf(index));
    rows.push({ kind: "message", message, index });
  });
  emitBefore(messages.length, Number.POSITIVE_INFINITY);
  return rows;
}

/* -------------------------------------------------------------------------- */
/* The rider map                                                               */
/* -------------------------------------------------------------------------- */

export interface Point {
  x: number;
  y: number;
}

export interface RouteLayout {
  from: Point;
  to: Point;
  /** Control point of the curve the rider follows. */
  bend: Point;
  path: string;
}

/**
 * Places the restaurant and the door inside a box, keeping their true compass
 * relation (north is up), and joins them with a gentle curve. There are no map
 * tiles: the picture is a diagram of this one journey, drawn from two
 * coordinates, so it needs no map service and no API key.
 */
export function layoutRoute(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  width: number,
  height: number,
  pad = 28,
): RouteLayout {
  // One degree of longitude is shorter than one of latitude away from the equator.
  const dx = (to.lng - from.lng) * Math.cos(((from.lat + to.lat) / 2) * (Math.PI / 180));
  const dy = to.lat - from.lat;
  const span = Math.max(Math.abs(dx), Math.abs(dy), 1e-9);
  const w = width - pad * 2;
  const h = height - pad * 2;
  // Fit the longer side of the journey to the box; a same-spot journey still gets a visible line.
  const scale = Math.min(w / Math.max(Math.abs(dx), span * 0.35), h / Math.max(Math.abs(dy), span * 0.35));
  const cx = width / 2;
  const cy = height / 2;
  const a = { x: cx - (dx * scale) / 2, y: cy + (dy * scale) / 2 };
  const b = { x: cx + (dx * scale) / 2, y: cy - (dy * scale) / 2 };
  // Bend the road sideways by a fifth of its length, always to the same side.
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const bend = {
    x: (a.x + b.x) / 2 - ((b.y - a.y) / len) * len * 0.2,
    y: (a.y + b.y) / 2 + ((b.x - a.x) / len) * len * 0.2,
  };
  const r = (n: number) => Math.round(n * 10) / 10;
  return {
    from: { x: r(a.x), y: r(a.y) },
    to: { x: r(b.x), y: r(b.y) },
    bend: { x: r(bend.x), y: r(bend.y) },
    path: `M ${r(a.x)} ${r(a.y)} Q ${r(bend.x)} ${r(bend.y)} ${r(b.x)} ${r(b.y)}`,
  };
}

/** Where the rider is on that curve, `progress` of the way along (0 at the restaurant, 1 at the door). */
export function pointOnRoute(layout: RouteLayout, progress: number): Point {
  const t = Math.min(1, Math.max(0, progress));
  const u = 1 - t;
  return {
    x: u * u * layout.from.x + 2 * u * t * layout.bend.x + t * t * layout.to.x,
    y: u * u * layout.from.y + 2 * u * t * layout.bend.y + t * t * layout.to.y,
  };
}

export type Route = TrackingView["route"];
