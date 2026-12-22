import { describe, expect, it } from "vitest";
import { chatRows, layoutRoute, placedOrders, pointOnRoute, updatesOf } from "@/web/lib/live";
import { activityOf, cardsOf, chipsOf, stepsOf } from "@/web/lib/trace";
import type { GenieMessage, OrderView, ToolOutput } from "@/web/lib/types";

/** What the chat does with pushed order updates, and the geometry behind the rider map. */

const T0 = Date.parse("2026-12-22T10:00:00Z");
const iso = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

/** An order placed at T0: accepted at +9 s, cooking at +18 s, picked up at +60 s, delivered at +180 s. */
function order(reachedUpTo: OrderView["status"], id = "ord_1"): OrderView {
  const plan: Array<[OrderView["status"], number]> = [
    ["PLACED", 0],
    ["ACCEPTED", 9],
    ["PREPARING", 18],
    ["OUT_FOR_DELIVERY", 60],
    ["DELIVERED", 180],
  ];
  const cancelled = reachedUpTo === "CANCELLED";
  const upTo = cancelled ? 1 : plan.findIndex(([s]) => s === reachedUpTo);
  const timeline = plan.map(([status, at], i) => ({ status, at: iso(at), reached: i <= upTo }));
  if (cancelled) timeline.push({ status: "CANCELLED", at: iso(12), reached: true });
  return {
    order_id: id,
    status: reachedUpTo,
    restaurant: { id: "R001", name: "Chaat Hub 1" },
    timeline,
  } as unknown as OrderView;
}

let n = 0;
const user = (text: string): GenieMessage =>
  ({ id: `u${++n}`, role: "user", parts: [{ type: "text", text }] }) as GenieMessage;
const genie = (text: string, at: number, parts: unknown[] = []): GenieMessage =>
  ({
    id: `a${++n}`,
    role: "assistant",
    parts: [...parts, { type: "text", text }],
    metadata: { plan: { mode: "act", code: "ACTIONABLE", reason: "" }, model: "m", started_at: iso(at) },
  }) as GenieMessage;
const tool = (toolName: string, output: ToolOutput, input: unknown = {}) => ({
  type: "dynamic-tool",
  toolName,
  toolCallId: `call_${++n}`,
  state: "output-available",
  input,
  output,
});
const placedBy = (o: OrderView) =>
  tool("place_order", { ok: true, summary: "ORDER PLACED.", data: o as unknown as Record<string, unknown> });
const shape = (rows: ReturnType<typeof chatRows>) =>
  rows.map((r) => (r.kind === "update" ? `update:${r.update.status}${r.live ? "*" : ""}` : `${r.message.role}`));

describe("order updates", () => {
  it("says one line per status reached after placing, and nothing for a fresh order", () => {
    expect(updatesOf(order("PLACED"))).toEqual([]);
    const lines = updatesOf(order("OUT_FOR_DELIVERY"));
    expect(lines.map((u) => u.status)).toEqual(["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);
    expect(lines[0]).toMatchObject({ key: "ord_1:ACCEPTED", at: iso(9), restaurant: "Chaat Hub 1" });
    expect(lines[2]!.line).toMatch(/rider has picked it up from Chaat Hub 1/);
    expect(updatesOf(order("DELIVERED")).at(-1)!.line).toMatch(/^Delivered/);
  });

  it("stops at a cancellation: later steps never happen", () => {
    expect(updatesOf(order("CANCELLED")).map((u) => u.status)).toEqual(["ACCEPTED", "CANCELLED"]);
  });

  it("finds the orders a conversation placed, and ignores refused attempts", () => {
    const refused = tool("place_order", {
      ok: false,
      summary: "REFUSED",
      error: { code: "CONFIRMATION_GATE", message: "" },
    });
    const messages = [
      user("dosa"),
      genie("Bill?", -20, [refused]),
      user("yes"),
      genie("Placed!", -2, [placedBy(order("PLACED"))]),
    ];
    expect(placedOrders(messages).map((p) => [p.orderId, p.index])).toEqual([["ord_1", 3]]);
  });
});

describe("weaving updates into the conversation", () => {
  const start = () => [
    user("dosa please"),
    genie("Bill?", -20),
    user("yes"),
    genie("Placed!", -2, [placedBy(order("PLACED"))]),
  ];

  it("leaves a conversation without orders exactly as it is", () => {
    const messages = [user("hi"), genie("Hello!", 0)];
    expect(shape(chatRows(messages, new Map()))).toEqual(["user", "assistant"]);
  });

  it("appends updates after the turn that placed the order, as they are pushed", () => {
    const messages = start();
    expect(shape(chatRows(messages, new Map()))).toEqual(["user", "assistant", "user", "assistant"]);
    const accepted = new Map([["ord_1", order("ACCEPTED")]]);
    expect(shape(chatRows(messages, accepted))).toEqual(["user", "assistant", "user", "assistant", "update:ACCEPTED*"]);
    const onTheRoad = new Map([["ord_1", order("OUT_FOR_DELIVERY")]]);
    expect(shape(chatRows(messages, onTheRoad)).slice(4)).toEqual([
      "update:ACCEPTED",
      "update:PREPARING",
      "update:OUT_FOR_DELIVERY*",
    ]);
  });

  it("puts each update where it happened when the conversation carried on meanwhile", () => {
    // The user asks something at +30 s (after cooking started, before pickup); Genie answers at +31 s.
    const messages = [...start(), user("how spicy is it?"), genie("Spice 4 of 5.", 31)];
    const delivered = new Map([["ord_1", order("DELIVERED")]]);
    expect(shape(chatRows(messages, delivered))).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "update:ACCEPTED",
      "update:PREPARING",
      "user",
      "assistant",
      "update:OUT_FOR_DELIVERY",
      "update:DELIVERED",
    ]);
  });

  it("puts what already happened before a message that has no reply yet", () => {
    const messages = [...start(), user("where is it?")];
    const cooking = new Map([["ord_1", order("PREPARING")]]);
    expect(shape(chatRows(messages, cooking)).slice(4)).toEqual(["update:ACCEPTED", "update:PREPARING*", "user"]);
  });

  it("marks nothing as live once the order is over", () => {
    const rows = chatRows(start(), new Map([["ord_1", order("DELIVERED")]]));
    expect(rows.some((r) => r.kind === "update" && r.live)).toBe(false);
    const cancelled = chatRows(start(), new Map([["ord_1", order("CANCELLED")]]));
    expect(shape(cancelled).slice(4)).toEqual(["update:ACCEPTED", "update:CANCELLED"]);
  });
});

describe("the rider map", () => {
  const box = { w: 320, h: 150, pad: 28 };
  const fits = (p: { x: number; y: number }) =>
    p.x >= box.pad - 0.2 && p.x <= box.w - box.pad + 0.2 && p.y >= box.pad - 0.2 && p.y <= box.h - box.pad + 0.2;

  it("keeps north up and east right, inside the box", () => {
    // The door is north-east of the restaurant.
    const l = layoutRoute({ lat: 12.9, lng: 77.5 }, { lat: 12.95, lng: 77.6 }, box.w, box.h, box.pad);
    expect(l.to.x).toBeGreaterThan(l.from.x);
    expect(l.to.y).toBeLessThan(l.from.y);
    expect(fits(l.from) && fits(l.to)).toBe(true);
    expect(l.path).toBe(`M ${l.from.x} ${l.from.y} Q ${l.bend.x} ${l.bend.y} ${l.to.x} ${l.to.y}`);
    // The other way round mirrors it.
    const back = layoutRoute({ lat: 12.95, lng: 77.6 }, { lat: 12.9, lng: 77.5 }, box.w, box.h, box.pad);
    expect(back.to.x).toBeLessThan(back.from.x);
    expect(back.to.y).toBeGreaterThan(back.from.y);
  });

  it("still draws a line for a journey that is due north, or no distance at all", () => {
    const north = layoutRoute({ lat: 12.9, lng: 77.5 }, { lat: 12.99, lng: 77.5 }, box.w, box.h, box.pad);
    expect(fits(north.from) && fits(north.to)).toBe(true);
    expect(Math.abs(north.from.y - north.to.y)).toBeGreaterThan(50);
    const same = layoutRoute({ lat: 12.9, lng: 77.5 }, { lat: 12.9, lng: 77.5 }, box.w, box.h, box.pad);
    expect(Number.isFinite(same.bend.x) && Number.isFinite(same.bend.y)).toBe(true);
  });

  it("moves the rider along the curve from the restaurant to the door", () => {
    const l = layoutRoute({ lat: 12.9, lng: 77.5 }, { lat: 12.95, lng: 77.6 }, box.w, box.h, box.pad);
    expect(pointOnRoute(l, 0)).toEqual(l.from);
    expect(pointOnRoute(l, 1)).toEqual(l.to);
    const mid = pointOnRoute(l, 0.5);
    // Halfway along a curve is off the straight line, pulled towards the bend.
    expect(mid.x).toBeCloseTo(0.25 * l.from.x + 0.5 * l.bend.x + 0.25 * l.to.x, 5);
    expect(pointOnRoute(l, -3)).toEqual(l.from);
    expect(pointOnRoute(l, 7)).toEqual(l.to);
  });
});

describe("memory in the trace", () => {
  const message = (parts: unknown[]) => ({ id: `m${++n}`, role: "assistant", parts }) as GenieMessage;
  const reorderData = {
    message: "Cart refilled from their usual.",
    based_on: {
      order_id: "ord_9",
      restaurant: { id: "R001", name: "Chaat Hub 1" },
      last_ordered_at: iso(0),
      times_ordered: 3,
      why: "usual",
    },
    added: [{ dish_id: "D0001", name: "Mysore Masala Dosa", quantity: 2 }],
    skipped: [],
    cart: { items: [{ dish_id: "D0001", quantity: 2 }], total: 686 },
  };
  const reorder = tool(
    "reorder",
    { ok: true, summary: "Cart refilled.", data: reorderData },
    { restaurant: "chaat hub" },
  );
  const bill = tool("preview_order", {
    ok: true,
    summary: "NOT PLACED YET.",
    data: { confirmation_id: "cnf_1", order: { items: [], total: 686 } },
  });

  it("shows where a refilled cart came from, next to the bill that follows it", () => {
    const steps = stepsOf(message([reorder, bill]));
    expect(steps[0]).toMatchObject({ title: "Refilled from your past order", chips: ["from chaat hub"] });
    expect(cardsOf(steps).map((c) => c.kind)).toEqual(["reorder", "bill"]);
  });

  it("counts a reorder as a cart change: an older bill no longer stands, and the cart panel refreshes", () => {
    expect(cardsOf(stepsOf(message([bill, reorder]))).map((c) => c.kind)).toEqual(["reorder"]);
    expect(activityOf([message([reorder])])).toEqual({ cart: 1, order: 0 });
  });

  it("shows a refused reorder as a guardrail at work, with each dish and its reason", () => {
    const refused = tool("reorder", {
      ok: false,
      summary: "REFUSED (CANNOT_REORDER): Nothing from that order can be ordered today.",
      error: {
        code: "CANNOT_REORDER",
        message: "Nothing from that order can be ordered today.",
        details: { skipped: [{ dish_id: "D0156", name: "Peanut Chikki", message: "contains peanut" }] },
      },
    });
    const [card] = cardsOf(stepsOf(message([refused])));
    expect(card).toMatchObject({
      kind: "blocked",
      code: "CANNOT_REORDER",
      reasons: ["Peanut Chikki: contains peanut"],
    });
  });

  it("shows a note being saved or forgotten", () => {
    const note = { id: "prf_1", kind: "dislike", text: "does not like paneer", created_at: iso(0) };
    const saved = tool(
      "remember_preference",
      { ok: true, summary: "Remembered.", data: { message: "", note } },
      { text: note.text, kind: "dislike" },
    );
    const forgot = tool(
      "forget_preference",
      { ok: true, summary: "Forgotten.", data: { message: "", note } },
      { id: "prf_1" },
    );
    const cards = cardsOf(stepsOf(message([saved, forgot])));
    expect(cards.map((c) => (c.kind === "memory" ? c.event : c.kind))).toEqual(["saved", "forgotten"]);
    expect(chipsOf({ text: note.text, kind: "dislike" })).toEqual(["“does not like paneer”", "dislike"]);
    // A refused note (a diet claim, say) earns no card; the trace row carries the refusal.
    const no = tool("remember_preference", {
      ok: false,
      summary: "REFUSED (USE_PROFILE_FOR_DIET): ...",
      error: { code: "USE_PROFILE_FOR_DIET", message: "" },
    });
    expect(cardsOf(stepsOf(message([no])))).toEqual([]);
  });

  it("shows a group order started from the chat as one card with its link", () => {
    const group = { code: "ABCDEFGHJK", status: "open", share_path: "/g/ABCDEFGHJK", total: 686 };
    const out = (toolName: string) =>
      tool(toolName, {
        ok: true,
        summary: "Group order.",
        data: { message: "", share_url: "https://twiggy.example/g/ABCDEFGHJK", group },
      });
    const cards = cardsOf(stepsOf(message([out("start_group_order"), out("view_group_order")])));
    // Looking at the same group again replaces the earlier card instead of stacking a second one.
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      kind: "group",
      event: "viewed",
      share_url: "https://twiggy.example/g/ABCDEFGHJK",
    });
    // Starting a group empties the cart into it, so the cart panel refreshes.
    expect(activityOf([message([out("start_group_order")])])).toEqual({ cart: 1, order: 0 });
  });
});
