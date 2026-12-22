import { describe, expect, it } from "vitest";
import {
  basketKey,
  basketToRepeat,
  buildTasteProfile,
  matchPastRestaurant,
  mealSlotAt,
  riderProgress,
  type PastOrder,
} from "@/domain";

let n = 0;
/** An order placed `daysAgo` days before 22 Dec 2026, at the given IST hour. */
function order(
  restaurant: [id: string, name: string],
  items: Array<[dishId: string, name: string, quantity: number, price: number, spice?: number]>,
  daysAgo: number,
  over: Partial<PastOrder> & { istHour?: number } = {},
): PastOrder {
  const istHour = over.istHour ?? 13;
  const placedAt = new Date(Date.UTC(2026, 11, 22 - daysAgo, istHour - 5, -30));
  return {
    id: `ord_${++n}`,
    restaurantId: restaurant[0],
    restaurantName: restaurant[1],
    placedAt,
    total: items.reduce((sum, [, , q, p]) => sum + q * p, 0),
    cancelled: false,
    items: items.map(([dishId, name, quantity, unitPrice, spiceLevel]) => ({
      dishId,
      name,
      quantity,
      unitPrice,
      spiceLevel,
    })),
    ...over,
  };
}

const HUB: [string, string] = ["R001", "Chaat Hub 1"];
const DARBAR: [string, string] = ["R034", "Chaat Darbar 34"];
const dosa2 = () => order(HUB, [["D0001", "Mysore Masala Dosa", 2, 343, 4]], 0);

describe("the usual", () => {
  it("is nothing for someone who has never ordered", () => {
    const taste = buildTasteProfile([]);
    expect(taste).toMatchObject({
      ordersCounted: 0,
      usual: null,
      lastOrder: null,
      typicalSpend: null,
      usualMeal: null,
    });
    expect(basketToRepeat(taste)).toBeNull();
  });

  it("needs the same order at least twice: one order is a last order, not a usual", () => {
    const taste = buildTasteProfile([dosa2()]);
    expect(taste.usual).toBeNull();
    expect(taste.lastOrder).toMatchObject({ restaurantName: "Chaat Hub 1", times: 1 });
    expect(basketToRepeat(taste)).toMatchObject({ why: "last_order" });
  });

  it("is the basket ordered most often, and the more recent one on a tie", () => {
    const idli = () => order(HUB, [["D0005", "Idli Sambar", 1, 286, 1]], 0);
    const taste = buildTasteProfile([
      { ...dosa2(), placedAt: new Date("2026-12-01T08:00:00Z") },
      { ...dosa2(), placedAt: new Date("2026-12-05T08:00:00Z") },
      { ...idli(), placedAt: new Date("2026-12-10T08:00:00Z") },
      { ...idli(), placedAt: new Date("2026-12-20T08:00:00Z") },
    ]);
    expect(taste.usual).toMatchObject({ times: 2, items: [{ dishId: "D0005" }] });
    expect(basketToRepeat(taste)).toMatchObject({ why: "usual" });

    const third = buildTasteProfile([dosa2(), dosa2(), dosa2(), idli(), idli()]);
    expect(third.usual).toMatchObject({ times: 3, items: [{ dishId: "D0001", quantity: 2 }] });
  });

  it("treats a different quantity or an extra dish as a different order", () => {
    const one = order(HUB, [["D0001", "Mysore Masala Dosa", 1, 343]], 1);
    const withIdli = order(
      HUB,
      [
        ["D0001", "Mysore Masala Dosa", 2, 343],
        ["D0005", "Idli Sambar", 1, 286],
      ],
      2,
    );
    const taste = buildTasteProfile([dosa2(), one, withIdli]);
    expect(taste.baskets).toHaveLength(3);
    expect(taste.usual).toBeNull();
    // The order of the items does not matter.
    expect(
      basketKey("R001", [
        { dishId: "D0005", quantity: 1 },
        { dishId: "D0001", quantity: 2 },
      ]),
    ).toBe(
      basketKey("R001", [
        { dishId: "D0001", quantity: 2 },
        { dishId: "D0005", quantity: 1 },
      ]),
    );
  });

  it("ignores cancelled orders: the user never ate them", () => {
    const taste = buildTasteProfile([dosa2(), { ...dosa2(), cancelled: true }, { ...dosa2(), cancelled: true }]);
    expect(taste.ordersCounted).toBe(1);
    expect(taste.usual).toBeNull();
  });

  it("can be asked for one restaurant", () => {
    const upma = () => order(DARBAR, [["D0831", "Idli Sambar", 1, 184]], 3);
    const taste = buildTasteProfile([dosa2(), dosa2(), upma()]);
    expect(basketToRepeat(taste, "R034")).toMatchObject({
      why: "last_at_restaurant",
      basket: { restaurantId: "R034" },
    });
    expect(basketToRepeat(taste, "R001")).toMatchObject({ why: "usual_at_restaurant", basket: { times: 2 } });
    expect(basketToRepeat(taste, "R099")).toBeNull();
  });
});

describe("habits", () => {
  const history = [
    order(HUB, [["D0001", "Mysore Masala Dosa", 2, 343, 4]], 1, { istHour: 13 }),
    order(
      HUB,
      [
        ["D0001", "Mysore Masala Dosa", 1, 343, 4],
        ["D0005", "Idli Sambar", 1, 286, 1],
      ],
      2,
      { istHour: 14 },
    ),
    order(DARBAR, [["D0831", "Idli Sambar", 1, 184, 2]], 3, { istHour: 21 }),
    order(HUB, [["D0001", "Mysore Masala Dosa", 1, 343, 4]], 4, { istHour: 12 }),
  ];
  const taste = buildTasteProfile(history);

  it("ranks dishes by how many orders contained them, and restaurants by orders", () => {
    expect(taste.favouriteDishes[0]).toMatchObject({ dishId: "D0001", times: 3, portions: 4 });
    expect(taste.favouriteRestaurants.map((r) => [r.id, r.orders])).toEqual([
      ["R001", 3],
      ["R034", 1],
    ]);
  });

  it("reports the median spend, so one large order does not distort it", () => {
    // Totals: 686, 629, 184, 343 -> median of the middle two.
    expect(taste.typicalSpend).toBe(Math.round((343 + 629) / 2));
    const withParty = buildTasteProfile([...history, order(HUB, [["D0001", "Mysore Masala Dosa", 30, 343, 4]], 5)]);
    expect(withParty.typicalSpend).toBe(629);
  });

  it("averages spice by portion and names the usual meal only when most orders agree", () => {
    // Portions: dosa(4) x4, idli(1) x1, idli(2) x1 -> (16 + 1 + 2) / 6 = 3.2
    expect(taste.typicalSpice).toBe(3);
    expect(taste.usualMeal).toBe("lunch");
    const mixed = buildTasteProfile([
      history[0]!,
      history[2]!,
      order(HUB, [["D0001", "Dosa", 1, 343]], 6, { istHour: 8 }),
    ]);
    expect(mixed.usualMeal).toBeNull();
  });

  it("reads meal slots in Indian time", () => {
    expect(mealSlotAt(new Date("2026-12-22T02:30:00Z"))).toBe("breakfast"); // 08:00 IST
    expect(mealSlotAt(new Date("2026-12-22T07:30:00Z"))).toBe("lunch"); // 13:00 IST
    expect(mealSlotAt(new Date("2026-12-22T11:30:00Z"))).toBe("evening snack"); // 17:00 IST
    expect(mealSlotAt(new Date("2026-12-22T15:00:00Z"))).toBe("dinner"); // 20:30 IST
    expect(mealSlotAt(new Date("2026-12-22T19:30:00Z"))).toBe("late night"); // 01:00 IST
  });
});

describe("matching a spoken restaurant name against the user's own history", () => {
  const taste = buildTasteProfile([dosa2(), order(DARBAR, [["D0831", "Idli Sambar", 1, 184]], 3)]);

  it("accepts the full name, part of it, a possessive, or the id", () => {
    expect(matchPastRestaurant(taste, "Chaat Hub 1")?.id).toBe("R001");
    expect(matchPastRestaurant(taste, "chaat hub")?.id).toBe("R001");
    expect(matchPastRestaurant(taste, "the Darbar's")?.id).toBe("R034");
    expect(matchPastRestaurant(taste, "R034")?.id).toBe("R034");
  });

  it("does not guess: every word must belong to the name, and the restaurant must be in the history", () => {
    expect(matchPastRestaurant(taste, "chaat palace")).toBeNull();
    expect(matchPastRestaurant(taste, "Meghana's")).toBeNull();
    expect(matchPastRestaurant(taste, "")).toBeNull();
  });
});

describe("where the rider is", () => {
  const timeline = {
    placedAt: new Date("2026-12-22T10:00:00Z"),
    acceptedAt: new Date("2026-12-22T10:00:09Z"),
    preparingAt: new Date("2026-12-22T10:00:18Z"),
    outForDeliveryAt: new Date("2026-12-22T10:01:00Z"),
    deliveredAt: new Date("2026-12-22T10:03:00Z"),
  };
  it("is at the restaurant until pickup, at the door after delivery, and in proportion in between", () => {
    expect(riderProgress(timeline, new Date("2026-12-22T10:00:30Z"))).toBe(0);
    expect(riderProgress(timeline, new Date("2026-12-22T10:01:00Z"))).toBe(0);
    expect(riderProgress(timeline, new Date("2026-12-22T10:01:30Z"))).toBe(0.25);
    expect(riderProgress(timeline, new Date("2026-12-22T10:02:00Z"))).toBe(0.5);
    expect(riderProgress(timeline, new Date("2026-12-22T10:05:00Z"))).toBe(1);
  });
});
