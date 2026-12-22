import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TrackingSchema } from "@/contracts/schemas";
import {
  createTestApi,
  evalSession,
  placeOrderOf,
  sessionCookieFrom,
  validSignup,
  type Session,
  type TestApi,
} from "../helpers/api";

/**
 * Live tracking. The test API's sleep does not wait: it moves the test clock
 * forward by the time asked for, so a delivery of several minutes plays out in
 * a few milliseconds and the stream can be read to its end.
 */

let api: TestApi;
let duringSleep: (() => Promise<void>) | null = null;
beforeAll(async () => {
  api = await createTestApi({
    sleep: async (ms, clock) => {
      clock.now = new Date(clock.now.getTime() + ms);
      const hook = duringSleep;
      duringSleep = null;
      await hook?.();
    },
  });
});
afterAll(async () => {
  await api.close();
});

interface Event {
  event: string;
  data: Record<string, unknown>;
}

function parseEvents(text: string): Event[] {
  return text
    .split("\n\n")
    .map((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      return event && data ? { event, data: JSON.parse(data) as Record<string, unknown> } : null;
    })
    .filter((e): e is Event => e !== null);
}

/** Reads the stream the way an EventSource does: when a connection's window ends, connect again. */
async function follow(
  s: Session,
  orderId: string,
  maxConnections = 20,
): Promise<{ events: Event[]; connections: number }> {
  const events: Event[] = [];
  for (let n = 1; n <= maxConnections; n++) {
    const res = await s.get(`/api/orders/${orderId}/events`);
    expect(res.status).toBe(200);
    events.push(...parseEvents(await res.text()));
    if (events.some((e) => e.event === "end")) return { events, connections: n };
  }
  throw new Error("the stream never ended");
}

const statusOf = (e: Event) => (e.data.order as { status: string }).status;
const veg = () => evalSession(api, { diet: "veg", city: "Bengaluru" });
const at = (iso: string, plusMs = 0) => void (api.clock.now = new Date(new Date(iso).getTime() + plusMs));
type Timeline = Array<{ status: string; at: string }>;
const timelineOf = async (s: Session, id: string) =>
  ((await (await s.get(`/api/orders/${id}`)).json()) as { timeline: Timeline }).timeline;
const when = (t: Timeline, status: string) => t.find((x) => x.status === status)!.at;

describe("GET /api/orders/{id}/tracking", () => {
  it("has no rider until pickup, then moves the rider from the restaurant to the door", async () => {
    const s = await veg();
    const order = await placeOrderOf(s, [["D0001", 1]]);
    const t = await timelineOf(s, order.order_id);
    const track = async () =>
      TrackingSchema.parse(await (await s.get(`/api/orders/${order.order_id}/tracking`)).json());

    const cooking = await track();
    expect(cooking.order.status).toBe("PLACED");
    expect(cooking.route.rider).toBeNull();
    expect(cooking.route.from.name).toBe("Chaat Hub 1");
    expect(cooking.route.to.label).toBe("Bengaluru");
    expect(cooking.route.distance_km).toBeGreaterThan(0);

    const out = new Date(when(t, "OUT_FOR_DELIVERY")).getTime();
    const done = new Date(when(t, "DELIVERED")).getTime();
    at(when(t, "OUT_FOR_DELIVERY"), (done - out) / 2);
    const halfway = await track();
    expect(halfway.order.status).toBe("OUT_FOR_DELIVERY");
    expect(halfway.route.rider!.progress).toBeCloseTo(0.5, 2);
    const { from, to, rider, distance_km } = halfway.route;
    expect(rider!.lat).toBeCloseTo((from.lat + to.lat) / 2, 4);
    expect(rider!.lng).toBeCloseTo((from.lng + to.lng) / 2, 4);
    expect(rider!.km_left).toBeCloseTo(distance_km / 2, 1);

    at(when(t, "DELIVERED"), 1000);
    const arrived = await track();
    expect(arrived.order.status).toBe("DELIVERED");
    expect(arrived.route.rider).toMatchObject({ progress: 1, km_left: 0 });
  });

  it("is scoped to the owner", async () => {
    const s = await veg();
    const order = await placeOrderOf(s, [["D0001", 1]]);
    expect((await (await veg()).get(`/api/orders/${order.order_id}/tracking`)).status).toBe(404);
    expect((await s.get("/api/orders/latest/tracking")).status).toBe(200);
  });
});

describe("GET /api/orders/{id}/events", () => {
  it("pushes every status change in order, rider positions on the road, and ends at delivery", async () => {
    const s = await veg();
    const order = await placeOrderOf(s, [["D0001", 1]]);
    const { events, connections } = await follow(s, order.order_id);

    expect(events[0]!.event).toBe("snapshot");
    expect(statusOf(events[0]!)).toBe("PLACED");
    expect(events.filter((e) => e.event === "status").map(statusOf)).toEqual([
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);
    expect(events.at(-1)).toEqual({ event: "end", data: { order_id: order.order_id, status: "DELIVERED" } });

    // Rider positions only between pickup and delivery, moving forward the whole way.
    const riders = events.filter((e) => e.event === "rider").map((e) => e.data.progress as number);
    expect(riders.length).toBeGreaterThan(3);
    expect([...riders].sort((a, b) => a - b)).toEqual(riders);
    const firstRider = events.findIndex((e) => e.event === "rider");
    const pickup = events.findIndex((e) => e.event === "status" && statusOf(e) === "OUT_FOR_DELIVERY");
    expect(firstRider).toBeGreaterThan(pickup);

    // The order outlives one connection window; each reconnect starts with a fresh snapshot.
    expect(connections).toBeGreaterThan(1);
    expect(events.filter((e) => e.event === "snapshot")).toHaveLength(connections);
  });

  it("speaks the event-stream protocol and tells the browser when to reconnect", async () => {
    const s = await veg();
    const order = await placeOrderOf(s, [["D0001", 1]]);
    const res = await s.get(`/api/orders/${order.order_id}/events`);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(res.headers.get("cache-control")).toMatch(/no-cache/);
    const text = await res.text();
    expect(text).toMatch(/^event: snapshot\ndata: \{.*\}\nretry: 1000\n\n/);
  });

  it("pushes a cancellation made somewhere else while the stream is open", async () => {
    const s = await veg();
    const order = await placeOrderOf(s, [["D0001", 1]]);
    // During the stream's first wait, the user cancels from another tab.
    duringSleep = async () => void (await s.post(`/api/orders/${order.order_id}/cancel`, {}));
    const events = parseEvents(await (await s.get(`/api/orders/${order.order_id}/events`)).text());
    expect(events.map((e) => e.event)).toEqual(["snapshot", "status", "end"]);
    expect(statusOf(events[1]!)).toBe("CANCELLED");
    expect(events[2]!.data).toEqual({ order_id: order.order_id, status: "CANCELLED" });
  });

  it("answers a finished order with one snapshot and the end", async () => {
    const s = await veg();
    const order = await placeOrderOf(s, [["D0001", 1]]);
    at(when(await timelineOf(s, order.order_id), "DELIVERED"), 5000);
    const events = parseEvents(await (await s.get("/api/orders/latest/events")).text());
    expect(events.map((e) => e.event)).toEqual(["snapshot", "end"]);
  });

  it("works with the browser's session cookie, which is all an EventSource can send", async () => {
    const signup = await api.call("POST", "/api/auth/signup", { json: validSignup({ email: "tracker@example.com" }) });
    const cookie = sessionCookieFrom(signup);
    const add = await api.call("POST", "/api/cart/items", { cookie, json: { dish_id: "D0001" } });
    expect(add.status).toBe(200);
    const preview = (await (await api.call("POST", "/api/orders/preview", { cookie, json: {} })).json()) as {
      confirmation_id: string;
    };
    const placed = await api.call("POST", "/api/orders", {
      cookie,
      json: { confirmation_id: preview.confirmation_id },
    });
    expect(placed.status).toBe(201);
    const res = await api.call("GET", "/api/orders/latest/events", { cookie });
    expect(res.status).toBe(200);
    expect(parseEvents(await res.text())[0]!.event).toBe("snapshot");
  });

  it("is an ordinary 401 or 404 before any stream starts", async () => {
    const s = await veg();
    const order = await placeOrderOf(s, [["D0001", 1]]);
    expect((await api.call("GET", `/api/orders/${order.order_id}/events`)).status).toBe(401);
    const missing = await s.get("/api/orders/ord_nope/events");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("ORDER_NOT_FOUND");
    expect((await (await veg()).get(`/api/orders/${order.order_id}/events`)).status).toBe(404);
  });
});
