import { describe, expect, it } from "vitest";
import {
  describeReconfirmation,
  evaluateBudget,
  HIGH_VALUE_THRESHOLD,
  isCancellable,
  nextTransition,
  normalizeDishId,
  normalizeRestaurantId,
  planTimeline,
  progress,
  reconfirmationReasons,
  resolveCity,
  secondsUntilDelivery,
  statusAt,
} from "@/domain";

const t0 = new Date("2026-12-21T12:00:00Z");
const after = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

describe("planTimeline", () => {
  it("honours the promised ETA exactly at real-time speed", () => {
    const tl = planTimeline(t0, 20, 15, 1);
    expect(tl.placedAt).toEqual(t0);
    expect(tl.acceptedAt).toEqual(after(90));
    expect(tl.preparingAt).toEqual(after(180));
    expect(tl.outForDeliveryAt).toEqual(after(20 * 60));
    expect(tl.deliveredAt).toEqual(after(35 * 60));
  });

  it("compresses time by the speed factor", () => {
    const tl = planTimeline(t0, 20, 15, 10);
    expect(tl.acceptedAt).toEqual(after(9));
    expect(tl.outForDeliveryAt).toEqual(after(120));
    expect(tl.deliveredAt).toEqual(after(210));
  });

  it("keeps the steps in order even for a degenerate prep time", () => {
    const tl = planTimeline(t0, 0, 0, 1);
    const times = [tl.placedAt, tl.acceptedAt, tl.preparingAt, tl.outForDeliveryAt, tl.deliveredAt].map((d) =>
      d.getTime(),
    );
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(new Set(times).size).toBe(5);
  });
});

describe("statusAt", () => {
  const tl = planTimeline(t0, 20, 15, 10); // 9s, 18s, 120s, 210s

  it.each([
    [0, "PLACED"],
    [8, "PLACED"],
    [9, "ACCEPTED"],
    [17, "ACCEPTED"],
    [18, "PREPARING"],
    [119, "PREPARING"],
    [120, "OUT_FOR_DELIVERY"],
    [209, "OUT_FOR_DELIVERY"],
    [210, "DELIVERED"],
    [99999, "DELIVERED"],
  ])("at +%is it is %s", (seconds, status) => {
    expect(statusAt(tl, after(seconds))).toBe(status);
  });

  it("is CANCELLED once cancelled, whatever the clock says", () => {
    expect(statusAt(tl, after(99999), after(30))).toBe("CANCELLED");
  });

  it("is a pure function of the clock: asking twice gives the same answer", () => {
    expect(statusAt(tl, after(50))).toBe(statusAt(tl, after(50)));
  });
});

describe("cancellation window and progress", () => {
  const tl = planTimeline(t0, 20, 15, 10);

  it("is open until the rider picks up", () => {
    expect(["PLACED", "ACCEPTED", "PREPARING"].every((s) => isCancellable(s as never))).toBe(true);
    expect(["OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"].some((s) => isCancellable(s as never))).toBe(false);
  });

  it("reports the next transition and time left", () => {
    expect(nextTransition(tl, after(0))).toEqual({ status: "ACCEPTED", at: after(9) });
    expect(nextTransition(tl, after(130))).toEqual({ status: "DELIVERED", at: after(210) });
    expect(nextTransition(tl, after(500))).toBeNull();
    expect(secondsUntilDelivery(tl, after(200))).toBe(10);
    expect(secondsUntilDelivery(tl, after(500))).toBe(0);
  });

  it("moves progress from 0 to 1", () => {
    expect(progress(tl, after(0))).toBe(0);
    expect(progress(tl, after(105))).toBeCloseTo(0.5, 5);
    expect(progress(tl, after(999))).toBe(1);
  });
});

describe("money rules", () => {
  it("has no limit when neither the request nor the profile sets one", () => {
    expect(evaluateBudget(5000, null, null)).toEqual({ limit: null, source: null, within_budget: true, over_by: 0 });
  });

  it("uses the profile budget by default", () => {
    expect(evaluateBudget(686, undefined, 500)).toEqual({
      limit: 500,
      source: "profile",
      within_budget: false,
      over_by: 186,
    });
    expect(evaluateBudget(500, undefined, 500).within_budget).toBe(true);
  });

  it("lets a limit stated for this order tighten the profile budget", () => {
    expect(evaluateBudget(343, 300, 500)).toMatchObject({
      limit: 300,
      source: "request",
      within_budget: false,
      over_by: 43,
    });
    expect(evaluateBudget(343, 300, null)).toMatchObject({ limit: 300, source: "request", within_budget: false });
  });

  it("never lets a limit stated for this order LOOSEN the profile budget", () => {
    // An agent passing max_total: 800 must not make a ₹686 order look fine against a ₹500 budget.
    expect(evaluateBudget(686, 800, 500)).toMatchObject({
      limit: 500,
      source: "profile",
      within_budget: false,
      over_by: 186,
    });
    expect(evaluateBudget(686, 100_000, 500).within_budget).toBe(false);
    expect(evaluateBudget(450, 800, 500)).toMatchObject({ limit: 500, source: "profile", within_budget: true });
  });

  it("asks again strictly above ₹2,000", () => {
    const ok = evaluateBudget(0, null, null);
    expect(HIGH_VALUE_THRESHOLD).toBe(2000);
    expect(reconfirmationReasons(2000, ok)).toEqual([]);
    expect(reconfirmationReasons(2001, ok)).toEqual(["HIGH_VALUE"]);
  });

  it("asks again when over budget, and names both reasons when both apply", () => {
    const over = evaluateBudget(3430, null, 400);
    expect(reconfirmationReasons(3430, over)).toEqual(["HIGH_VALUE", "OVER_BUDGET"]);
    const text = describeReconfirmation(3430, over, ["HIGH_VALUE", "OVER_BUDGET"]);
    expect(text).toContain("₹3,430");
    expect(text).toContain("above ₹2,000");
    expect(text).toContain("over the ₹400 budget");
  });
});

describe("id and city forgiveness", () => {
  it("normalises restaurant ids", () => {
    for (const s of ["R007", "r007", "R7", "7", " r7 ", "007"]) expect(normalizeRestaurantId(s)).toBe("R007");
    expect(normalizeRestaurantId(120)).toBe("R120");
    expect(normalizeRestaurantId("Dosa Junction")).toBeNull();
    expect(normalizeRestaurantId("D0001")).toBeNull();
  });

  it("normalises dish ids", () => {
    for (const s of ["D0001", "d0001", "d1", "1", " D1 "]) expect(normalizeDishId(s)).toBe("D0001");
    expect(normalizeDishId("D3000")).toBe("D3000");
    expect(normalizeDishId("R001")).toBeNull();
    expect(normalizeDishId(null)).toBeNull();
  });

  it("finds a city inside a longer string, but never guesses between two", () => {
    expect(resolveCity("Bengaluru, Karnataka")).toBe("Bengaluru");
    expect(resolveCity("Mumbai (Bombay)")).toBe("Mumbai");
    expect(resolveCity("near bangalore airport")).toBe("Bengaluru");
    expect(resolveCity("Mumbai to Pune")).toBeNull();
    expect(resolveCity("Punehri")).toBeNull();
  });
});
