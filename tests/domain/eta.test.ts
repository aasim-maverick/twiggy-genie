import { describe, expect, it } from "vitest";
import {
  CITY_CENTRES,
  estimateDelivery,
  haversineKm,
  isWithinHours,
  istMinuteOfDay,
  nearestCity,
  parseOpeningHours,
  resolveCity,
  travelMinutes,
} from "@/domain";

describe("haversineKm", () => {
  it("is zero for the same point", () => {
    expect(haversineKm(CITY_CENTRES.Pune, CITY_CENTRES.Pune)).toBe(0);
  });

  it("matches a known distance (Mumbai to Pune is about 120 km)", () => {
    const km = haversineKm(CITY_CENTRES.Mumbai, CITY_CENTRES.Pune);
    expect(km).toBeGreaterThan(115);
    expect(km).toBeLessThan(125);
  });

  it("is symmetric", () => {
    expect(haversineKm(CITY_CENTRES.Delhi, CITY_CENTRES.Chennai)).toBeCloseTo(
      haversineKm(CITY_CENTRES.Chennai, CITY_CENTRES.Delhi),
      6,
    );
  });
});

describe("travelMinutes", () => {
  it("never drops below the handover floor", () => {
    expect(travelMinutes(0)).toBe(3);
    expect(travelMinutes(0.2)).toBe(3);
  });

  it("is 3.25 minutes per straight-line km, rounded up", () => {
    expect(travelMinutes(4)).toBe(13); // 4 x 1.3 / 24 x 60 = 13.0
    expect(travelMinutes(5)).toBe(17); // 16.25 -> 17
    expect(travelMinutes(10)).toBe(33); // 32.5 -> 33
  });

  it("grows with distance", () => {
    expect(travelMinutes(8)).toBeGreaterThan(travelMinutes(3));
  });
});

describe("estimateDelivery", () => {
  const restaurant = { lat: 13.04221, lng: 77.61355 }; // R001, about 8 km north of the centre
  const home = CITY_CENTRES.Bengaluru;

  it("adds prep time to travel time", () => {
    const e = estimateDelivery(restaurant, home, 10);
    expect(e.etaMinutes).toBe(e.prepMinutes + e.travelMinutes);
    expect(e.prepMinutes).toBe(10);
    expect(e.distanceKm).toBeCloseTo(8.1, 1);
    expect(e.travelMinutes).toBe(27);
  });

  it("uses the slowest dish for a whole order, not the sum", () => {
    const e = estimateDelivery(restaurant, home, [10, 25, 15]);
    expect(e.prepMinutes).toBe(25);
    expect(e.etaMinutes).toBe(25 + e.travelMinutes);
  });
});

describe("resolveCity / nearestCity", () => {
  it("resolves names, aliases and sloppy casing", () => {
    expect(resolveCity("Bengaluru")).toBe("Bengaluru");
    expect(resolveCity("  bangalore ")).toBe("Bengaluru");
    expect(resolveCity("BOMBAY")).toBe("Mumbai");
    expect(resolveCity("New Delhi")).toBe("Delhi");
  });

  it("returns null for a city we do not serve", () => {
    expect(resolveCity("Kolkata")).toBeNull();
    expect(resolveCity("")).toBeNull();
    expect(resolveCity(null)).toBeNull();
  });

  it("finds the city a coordinate belongs to", () => {
    expect(nearestCity({ lat: 13.04, lng: 77.61 }).city).toBe("Bengaluru");
    expect(nearestCity({ lat: 18.5, lng: 73.9 }).city).toBe("Pune");
  });
});

describe("opening hours", () => {
  it("parses a daytime window", () => {
    expect(parseOpeningHours("10:00-23:00")).toEqual({ opensMin: 600, closesMin: 1380 });
  });

  it("parses a window that wraps past midnight", () => {
    expect(parseOpeningHours("18:00-02:00")).toEqual({ opensMin: 1080, closesMin: 120 });
  });

  it("rejects garbage", () => {
    expect(parseOpeningHours("all day")).toBeNull();
    expect(parseOpeningHours("25:00-26:00")).toBeNull();
  });

  it("answers 'open at this minute?' for a daytime window", () => {
    const h = parseOpeningHours("10:00-23:00")!;
    expect(isWithinHours(h, 9 * 60 + 59)).toBe(false);
    expect(isWithinHours(h, 10 * 60)).toBe(true);
    expect(isWithinHours(h, 22 * 60 + 59)).toBe(true);
    expect(isWithinHours(h, 23 * 60)).toBe(false);
  });

  it("answers it for a late-night window", () => {
    const h = parseOpeningHours("18:00-02:00")!;
    expect(isWithinHours(h, 17 * 60)).toBe(false);
    expect(isWithinHours(h, 23 * 60)).toBe(true);
    expect(isWithinHours(h, 60)).toBe(true); // 01:00
    expect(isWithinHours(h, 2 * 60)).toBe(false);
  });

  it("converts UTC to IST minutes", () => {
    expect(istMinuteOfDay(new Date("2026-12-21T00:00:00Z"))).toBe(330); // 05:30 IST
    expect(istMinuteOfDay(new Date("2026-12-21T20:00:00Z"))).toBe(90); // 01:30 IST next day
  });
});
