import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GroupInviteSchema, GroupPreviewSchema, GroupSchema } from "@/contracts/schemas";
import { createTestApi, evalSession, type Session, type TestApi } from "../helpers/api";

/**
 * Group orders over the REST API. Dishes are the organisers':
 * at R001 (Chaat Hub 1, Bengaluru): D0001 Mysore Masala Dosa (veg, 343), D0002 Chettinad Chicken (nonveg, 286),
 * D0003 Rava Upma (veg, gluten + tree nut, 343), D0005 Idli Sambar (veg, 286). D0156 is at another restaurant.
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

type Group = ReturnType<typeof GroupSchema.parse>;
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;
const errorCode = async (res: Response) => (await json<{ error: { code: string } }>(res)).error.code;
const person = (over: Record<string, unknown> = {}) => evalSession(api, { diet: "nonveg", city: "Bengaluru", ...over });

/** A host in Bengaluru with a group order at R001, and helpers to act in it. */
async function startGroup(hostProfile: Record<string, unknown> = {}) {
  const host = await person(hostProfile);
  const res = await host.post("/api/groups", { restaurant_id: "R001" });
  expect(res.status).toBe(201);
  const group = GroupSchema.parse(await res.json());
  const at = (path = "") => `/api/groups/${group.code}${path}`;
  const join = async (profile: Record<string, unknown> = {}) => {
    const friend = await person(profile);
    expect((await friend.post(at("/join"))).status).toBe(200);
    return friend;
  };
  const add = (who: Session, dish_id: string, quantity = 1) => who.post(at("/items"), { dish_id, quantity });
  const view = async (who: Session) => GroupSchema.parse(await (await who.get(at())).json());
  return { host, group, at, join, add, view };
}

const linesOf = (group: Group) =>
  group.members
    .flatMap((m) => m.items.map((i) => `${m.is_host ? "host" : "friend"}:${i.dish_id}x${i.quantity}`))
    .sort();

describe("starting and joining", () => {
  it("starts a group at a restaurant, with the caller as host and a code to share", async () => {
    const { group } = await startGroup();
    expect(group).toMatchObject({
      status: "open",
      is_host: true,
      restaurant: { id: "R001", name: "Chaat Hub 1", accepting_orders: true },
      delivery: { city: "Bengaluru" },
      item_count: 0,
      total: 0,
      order: null,
    });
    expect(group.code).toMatch(/^[A-HJKMNP-Z2-9]{10}$/);
    expect(group.share_path).toBe(`/g/${group.code}`);
    expect(group.members).toEqual([expect.objectContaining({ is_host: true, is_you: true, items: [] })]);
  });

  it("turns the host's own cart into their share of the group order", async () => {
    const host = await person();
    await host.post("/api/cart/items", { dish_id: "D0001", quantity: 2 });
    const group = GroupSchema.parse(await (await host.post("/api/groups", {})).json());
    expect(group.restaurant.id).toBe("R001");
    expect(linesOf(group)).toEqual(["host:D0001x2"]);
    expect(group.total).toBe(686);
    expect((await json<{ is_empty: boolean }>(await host.get("/api/cart"))).is_empty).toBe(true);
  });

  it("needs a restaurant the host can actually order from", async () => {
    const host = await person();
    expect(await errorCode(await host.post("/api/groups", {}))).toBe("RESTAURANT_REQUIRED");
    expect(await errorCode(await host.post("/api/groups", { restaurant_id: "R013" }))).toBe("RESTAURANT_CLOSED");
    expect(await errorCode(await host.post("/api/groups", { restaurant_id: "nope" }))).toBe("RESTAURANT_NOT_FOUND");
    const pune = await person({ city: "Pune" });
    expect(await errorCode(await pune.post("/api/groups", { restaurant_id: "R001" }))).toBe("OUTSIDE_DELIVERY_AREA");
    const nowhere = await person({ city: "Atlantis" });
    expect(await errorCode(await nowhere.post("/api/groups", { restaurant_id: "R001" }))).toBe("ADDRESS_REQUIRED");
  });

  it("shows a stranger with the link only who invites them and where", async () => {
    const { group, at } = await startGroup();
    const res = await api.call("GET", at("/invite"));
    expect(res.status).toBe(200);
    const invite = GroupInviteSchema.strict().parse(await res.json());
    expect(invite).toMatchObject({
      status: "open",
      restaurant: { name: "Chaat Hub 1" },
      member_count: 1,
      joined: false,
    });
    // The code is forgiving about how it was typed or pasted.
    const typed = `${group.code.slice(0, 5).toLowerCase()}-${group.code.slice(5).toLowerCase()}`;
    expect((await api.call("GET", `/api/groups/${typed}/invite`)).status).toBe(200);
    expect((await api.call("GET", "/api/groups/ZZZZZZZZZZ/invite")).status).toBe(404);
  });

  it("lets anyone signed in join with the link, once, and keeps everyone else out", async () => {
    const { host, at, join, view } = await startGroup();
    const friend = await join();
    expect((await friend.post(at("/join"))).status).toBe(200); // joining twice changes nothing
    expect((await view(host)).members).toHaveLength(2);
    expect((await view(friend)).is_host).toBe(false);

    const stranger = await person();
    expect((await stranger.get(at())).status).toBe(403);
    expect(await errorCode(await stranger.post(at("/items"), { dish_id: "D0001" }))).toBe("NOT_A_GROUP_MEMBER");
    expect((await stranger.get(at("/events"))).status).toBe(403);
    expect((await api.call("GET", at())).status).toBe(401);
    expect((await api.call("POST", at("/join"), { json: {} })).status).toBe(401);
  });

  it("holds at most twelve people", async () => {
    const { at, join } = await startGroup();
    for (let i = 0; i < 11; i++) await join();
    const late = await person();
    expect(await errorCode(await late.post(at("/join")))).toBe("GROUP_FULL");
  });
});

describe("each dish is checked against the person it is for", () => {
  it("lets a friend add what the host could not eat, and refuses what the friend cannot", async () => {
    const { host, join, add, view } = await startGroup({ diet: "veg", allergens: ["tree_nut"] });
    const meatEater = await join({ diet: "nonveg" });
    const vegFriend = await join({ diet: "veg" });

    // The host is vegetarian; the chicken is the friend's.
    expect((await add(meatEater, "D0002")).status).toBe(200);
    expect(await errorCode(await add(host, "D0002"))).toBe("DIET_VIOLATION");
    expect(await errorCode(await add(vegFriend, "D0002"))).toBe("DIET_VIOLATION");
    // The host is allergic to tree nuts; the friend is not.
    expect(await errorCode(await add(host, "D0003"))).toBe("ALLERGEN_CONFLICT");
    expect((await add(vegFriend, "D0003")).status).toBe(200);

    const group = await view(host);
    expect(group.members.map((m) => m.items.map((i) => i.dish_id))).toEqual([[], ["D0002"], ["D0003"]]);
    expect(group.members.every((m) => m.items.every((i) => i.safe_for_them))).toBe(true);
  });

  it("holds one restaurant, and only real dishes in sensible quantities", async () => {
    const { host, add } = await startGroup();
    expect(await errorCode(await add(host, "D0156"))).toBe("DISH_NOT_FROM_GROUP_RESTAURANT");
    expect(await errorCode(await add(host, "D9999"))).toBe("DISH_NOT_FOUND");
    expect((await add(host, "D0001", 0)).status).toBe(400);
    expect((await add(host, "D0001", 50)).status).toBe(200);
    expect(await errorCode(await add(host, "D0001", 1))).toBe("INVALID_QUANTITY");
  });

  it("adds up each person's dishes separately, and the whole", async () => {
    const { host, join, add, view } = await startGroup();
    const friend = await join();
    await add(host, "D0001", 2);
    await add(friend, "D0001", 1);
    await add(friend, "D0005", 1);
    await add(friend, "D0005", 1); // the same dish again adds to their quantity
    const group = await view(friend);
    expect(group.members.map((m) => [m.is_you, m.item_count, m.subtotal])).toEqual([
      [false, 2, 686],
      [true, 3, 343 + 2 * 286],
    ]);
    expect(group.item_count).toBe(5);
    expect(group.total).toBe(686 + 343 + 572);
  });

  it("lets people change their own dishes, and only the host remove someone else's", async () => {
    const { host, at, join, add, view } = await startGroup();
    const friend = await join();
    const other = await join();
    await add(friend, "D0001", 2);
    const friendId = (await view(friend)).members.find((m) => m.is_you)!.id;

    expect((await friend.patch(at("/items/D0001"), { quantity: 1 })).status).toBe(200);
    expect(linesOf(await view(host))).toEqual(["friend:D0001x1"]);
    expect(await errorCode(await other.patch(at("/items/D0001"), { quantity: 0, member_id: friendId }))).toBe(
      "NOT_YOUR_ITEM",
    );
    expect(await errorCode(await host.patch(at("/items/D0001"), { quantity: 5, member_id: friendId }))).toBe(
      "NOT_YOUR_ITEM",
    );
    expect((await host.patch(at("/items/D0001"), { quantity: 0, member_id: friendId })).status).toBe(200);
    expect((await view(host)).item_count).toBe(0);
    expect(await errorCode(await friend.patch(at("/items/D0001"), { quantity: 0 }))).toBe("ITEM_NOT_IN_GROUP");
  });
});

describe("only the host orders, and only with a confirmation id", () => {
  const preview = async (who: Session, at: (p?: string) => string) => {
    const res = await who.post(at("/preview"), {});
    return { res, data: res.ok ? GroupPreviewSchema.parse(await res.clone().json()) : null };
  };

  it("places a previewed group order: one order on the host's account, merged for the kitchen, split by person", async () => {
    const { host, at, join, add, view } = await startGroup();
    const friend = await join();
    await add(host, "D0001", 1);
    await add(friend, "D0001", 1);
    await add(friend, "D0002", 1);

    const { data } = await preview(host, at);
    expect(data).toMatchObject({ needs_second_confirmation: false, group: { total: 343 + 343 + 286 } });
    const placed = await host.post(at("/order"), { confirmation_id: data!.confirmation_id });
    expect(placed.status).toBe(201);
    const { order, group } = await json<{
      order: { order_id: string; total: number; items: Array<{ dish_id: string; quantity: number }>; status: string };
      group: Group;
    }>(placed);
    expect(order.total).toBe(972);
    expect(order.items.map((i) => `${i.dish_id}x${i.quantity}`).sort()).toEqual(["D0001x2", "D0002x1"]);
    expect(group).toMatchObject({ status: "placed", order: { order_id: order.order_id, status: "PLACED" } });

    // It is the host's order, in the host's history; the friend has none of their own.
    const hostOrders = await json<{ orders: Array<{ order_id: string }> }>(await host.get("/api/orders"));
    expect(hostOrders.orders.map((o) => o.order_id)).toEqual([order.order_id]);
    expect((await json<{ orders: unknown[] }>(await friend.get("/api/orders"))).orders).toEqual([]);
    expect((await friend.get(`/api/orders/${order.order_id}`)).status).toBe(404);
    // The friend follows it through the group, without the host's street address.
    const seen = await view(friend);
    expect(seen.order).toMatchObject({ order_id: order.order_id, delivery_to: { city: "Bengaluru", line: null } });

    // Placed means finished: nothing more can be added, and it cannot be placed again.
    expect(await errorCode(await add(friend, "D0005"))).toBe("GROUP_ALREADY_PLACED");
    expect(await errorCode(await host.post(at("/order"), { confirmation_id: data!.confirmation_id }))).toBe(
      "GROUP_ALREADY_PLACED",
    );
  });

  it("refuses everyone but the host", async () => {
    const { host, at, join, add } = await startGroup();
    const friend = await join();
    await add(friend, "D0001");
    expect(await errorCode(await friend.post(at("/preview"), {}))).toBe("HOST_ONLY");
    const { data } = await preview(host, at);
    expect(await errorCode(await friend.post(at("/order"), { confirmation_id: data!.confirmation_id }))).toBe(
      "HOST_ONLY",
    );
    expect(await errorCode(await friend.post(at("/close"), {}))).toBe("HOST_ONLY");
  });

  it("never places without a valid, unexpired confirmation id for exactly what was previewed", async () => {
    const { host, at, join, add, view } = await startGroup();
    const friend = await join();
    expect(await errorCode(await host.post(at("/preview"), {}))).toBe("EMPTY_GROUP_ORDER");
    await add(host, "D0001");

    expect(await errorCode(await host.post(at("/order"), {}))).toBe("CONFIRMATION_REQUIRED");
    expect(await errorCode(await host.post(at("/order"), { confirmation_id: "cnf_made_up" }))).toBe(
      "INVALID_CONFIRMATION",
    );

    // A friend adds something after the host looked at the bill.
    const first = (await preview(host, at)).data!;
    await add(friend, "D0005");
    expect(await errorCode(await host.post(at("/order"), { confirmation_id: first.confirmation_id }))).toBe(
      "CART_CHANGED",
    );

    // A newer preview retires the older one.
    const second = (await preview(host, at)).data!;
    const third = (await preview(host, at)).data!;
    expect(await errorCode(await host.post(at("/order"), { confirmation_id: second.confirmation_id }))).toBe(
      "CONFIRMATION_EXPIRED",
    );

    // Time runs out.
    const before = api.clock.now;
    api.clock.now = new Date(before.getTime() + 11 * 60_000);
    expect(await errorCode(await host.post(at("/order"), { confirmation_id: third.confirmation_id }))).toBe(
      "CONFIRMATION_EXPIRED",
    );
    api.clock.now = before;
    expect((await view(host)).status).toBe("open");
    expect((await json<{ orders: unknown[] }>(await host.get("/api/orders"))).orders).toEqual([]);
  });

  it("keeps group and personal confirmation ids apart, in both directions", async () => {
    const { host, at, add } = await startGroup();
    await add(host, "D0001");
    const groupPreview = (await preview(host, at)).data!;
    // The host also has a personal cart, with the very same dish.
    await host.post("/api/cart/items", { dish_id: "D0001" });
    const personal = await json<{ confirmation_id: string }>(await host.post("/api/orders/preview", {}));

    expect(await errorCode(await host.post("/api/orders", { confirmation_id: groupPreview.confirmation_id }))).toBe(
      "INVALID_CONFIRMATION",
    );
    expect(await errorCode(await host.post(at("/order"), { confirmation_id: personal.confirmation_id }))).toBe(
      "INVALID_CONFIRMATION",
    );

    // And neither disturbed the other: both still place.
    expect((await host.post("/api/orders", { confirmation_id: personal.confirmation_id })).status).toBe(201);
    expect((await host.post(at("/order"), { confirmation_id: groupPreview.confirmation_id })).status).toBe(201);
    expect((await json<{ orders: unknown[] }>(await host.get("/api/orders"))).orders).toHaveLength(2);
  });

  it("asks the host twice above 2,000 rupees, and when over their budget", async () => {
    const big = await startGroup();
    const friend = await big.join();
    await big.add(big.host, "D0001", 4);
    await big.add(friend, "D0001", 4); // 8 x 343 = 2,744
    const p = (await preview(big.host, big.at)).data!;
    expect(p).toMatchObject({ needs_second_confirmation: true, second_confirmation_reasons: ["HIGH_VALUE"] });
    const first = await big.host.post(big.at("/order"), { confirmation_id: p.confirmation_id });
    expect(first.status).toBe(409);
    const refusal = await json<{ error: { code: string; details: { reconfirmation_code: string } } }>(first);
    expect(refusal.error.code).toBe("RECONFIRMATION_REQUIRED");
    expect((await big.view(big.host)).status).toBe("open");
    const wrong = await big.host.post(big.at("/order"), {
      confirmation_id: p.confirmation_id,
      reconfirmation_code: "rc_guess",
    });
    expect(await errorCode(wrong)).toBe("RECONFIRMATION_REQUIRED");
    const second = await big.host.post(big.at("/order"), {
      confirmation_id: p.confirmation_id,
      reconfirmation_code: refusal.error.details.reconfirmation_code,
    });
    expect(second.status).toBe(201);

    const tight = await startGroup({ budget: 500 });
    const guest = await tight.join();
    await tight.add(tight.host, "D0001");
    await tight.add(guest, "D0005"); // 629 against the host's 500
    const q = (await preview(tight.host, tight.at)).data!;
    expect(q.second_confirmation_reasons).toEqual(["OVER_BUDGET"]);
    expect(q.group.notices.map((n) => n.code)).toContain("OVER_BUDGET");
    // The budget is the host's business: a member is not shown it as a warning.
    expect((await tight.view(guest)).notices.map((n) => n.code)).not.toContain("OVER_BUDGET");
  });

  it("places exactly one order when the host's taps race", async () => {
    const { host, at, add } = await startGroup();
    await add(host, "D0001");
    const p = (await preview(host, at)).data!;
    const results = await Promise.all(
      [1, 2, 3].map(() => host.post(at("/order"), { confirmation_id: p.confirmation_id })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect((await json<{ orders: unknown[] }>(await host.get("/api/orders"))).orders).toHaveLength(1);
  });

  it("re-checks every dish against its owner at preview: a profile that changed blocks the order until the dish goes", async () => {
    const { host, at, join, add, view } = await startGroup();
    const friend = await join({ diet: "nonveg" });
    await add(friend, "D0002"); // chicken, fine for now
    await add(host, "D0001");
    await friend.patch("/api/me", { diet: "veg" });

    const seen = await view(host);
    expect(seen.members[1]!.items[0]).toMatchObject({ dish_id: "D0002", safe_for_them: false });
    expect(seen.notices.map((n) => n.code)).toContain("BLOCKED_ITEM");
    const refused = await host.post(at("/preview"), {});
    expect(refused.status).toBe(422);
    expect(await errorCode(refused)).toBe("GROUP_HAS_BLOCKED_ITEMS");

    await host.patch(at("/items/D0002"), { quantity: 0, member_id: seen.members[1]!.id });
    expect((await host.post(at("/preview"), {})).status).toBe(200);
  });
});

describe("closing and expiring", () => {
  it("lets the host call it off, and closes by itself after a day", async () => {
    const off = await startGroup();
    const friend = await off.join();
    await off.add(friend, "D0001");
    expect(GroupSchema.parse(await (await off.host.post(off.at("/close"), {})).json()).status).toBe("closed");
    expect(await errorCode(await off.add(friend, "D0005"))).toBe("GROUP_CLOSED");
    expect(await errorCode(await off.host.post(off.at("/preview"), {}))).toBe("GROUP_CLOSED");
    expect(await errorCode(await (await person()).post(off.at("/join")))).toBe("GROUP_CLOSED");

    const stale = await startGroup();
    await stale.add(stale.host, "D0001");
    const before = api.clock.now;
    api.clock.now = new Date(before.getTime() + 25 * 3_600_000);
    expect((await stale.view(stale.host)).status).toBe("closed");
    expect(await errorCode(await stale.add(stale.host, "D0005"))).toBe("GROUP_CLOSED");
    api.clock.now = before;
  });

  it("lists the groups someone hosts or has joined", async () => {
    const { host, group, join, add } = await startGroup();
    const friend = await join();
    await add(friend, "D0001");
    const mine = await json<{ groups: Array<Record<string, unknown>> }>(await friend.get("/api/groups"));
    expect(mine.groups).toEqual([
      expect.objectContaining({
        code: group.code,
        is_host: false,
        restaurant_name: "Chaat Hub 1",
        member_count: 2,
        total: 343,
      }),
    ]);
    expect(
      (await json<{ groups: Array<{ is_host: boolean }> }>(await host.get("/api/groups"))).groups[0]!.is_host,
    ).toBe(true);
    expect((await json<{ groups: unknown[] }>(await (await person()).get("/api/groups"))).groups).toEqual([]);
  });
});

describe("GET /api/groups/{code}/events", () => {
  const parse = (text: string) =>
    text
      .split("\n\n")
      .map((block) => {
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        return event && data ? { event, data: JSON.parse(data) as Group } : null;
      })
      .filter((e): e is { event: string; data: Group } => e !== null && e.event !== "ping");

  it("pushes the shared cart to a member the moment a friend changes it", async () => {
    const { host, at, join, add } = await startGroup();
    const friend = await join();
    // While the host's stream is waiting, the friend adds a dish.
    duringSleep = async () => void (await add(friend, "D0001", 2));
    const res = await host.get(at("/events"));
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const events = parse(await res.text());
    expect(events.map((e) => e.event)).toEqual(["snapshot", "update"]);
    expect(events[0]!.data.item_count).toBe(0);
    expect(events[1]!.data).toMatchObject({ item_count: 2, total: 686 });
    expect(events[1]!.data.version).toBeGreaterThan(events[0]!.data.version);
    // Each member's stream is their own view of it.
    expect(events[1]!.data.is_host).toBe(true);
  });

  it("carries on after the order is placed, pushing its status to everyone in the group", async () => {
    const { host, at, join, add } = await startGroup();
    const friend = await join();
    await add(friend, "D0001");
    const p = GroupPreviewSchema.parse(await (await host.post(at("/preview"), {})).json());
    await host.post(at("/order"), { confirmation_id: p.confirmation_id });

    const events = parse(await (await friend.get(at("/events"))).text());
    const statuses = events.map((e) => e.data.order?.status);
    expect(statuses[0]).toBe("PLACED");
    expect(statuses).toEqual(expect.arrayContaining(["ACCEPTED", "PREPARING"]));
    expect(events.every((e) => e.data.order?.delivery_to.line === null)).toBe(true);
  });
});

describe("the personal cart is untouched by all of this", () => {
  it("still previews and places on its own while the user hosts a group", async () => {
    const { host, at, add } = await startGroup();
    await add(host, "D0005");
    const groupPreview = GroupPreviewSchema.parse(await (await host.post(at("/preview"), {})).json());

    await host.post("/api/cart/items", { dish_id: "D0001" });
    const personal = await json<{ confirmation_id: string }>(await host.post("/api/orders/preview", {}));
    expect((await host.post("/api/orders", { confirmation_id: personal.confirmation_id })).status).toBe(201);
    // Previewing the personal cart did not retire the group's preview.
    expect((await host.post(at("/order"), { confirmation_id: groupPreview.confirmation_id })).status).toBe(201);
  });
});
