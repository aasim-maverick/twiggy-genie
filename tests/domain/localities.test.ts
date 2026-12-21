import { describe, expect, it } from "vitest";
import { CITIES, CITY_CENTRES, findLocality, kmFromCentre, LOCALITIES, resolveLocation } from "@/domain";

describe("LOCALITIES", () => {
  it("covers every city with several areas", () => {
    for (const city of CITIES) expect(Object.keys(LOCALITIES[city]).length).toBeGreaterThanOrEqual(6);
  });

  it("keeps every area inside its own city (catches a swapped lat/lng or a typo)", () => {
    for (const city of CITIES) {
      for (const [name, point] of Object.entries(LOCALITIES[city])) {
        expect(kmFromCentre(city, point), `${name}, ${city}`).toBeLessThan(15);
      }
    }
  });
});

describe("findLocality", () => {
  it("forgives case, spacing and punctuation", () => {
    expect(findLocality("Chennai", "t nagar")?.name).toBe("T. Nagar");
    expect(findLocality("Bengaluru", "  KORAMANGALA ")?.name).toBe("Koramangala");
    expect(findLocality("Bengaluru", "hsr-layout")?.name).toBe("HSR Layout");
  });

  it("does not find an area in the wrong city", () => {
    expect(findLocality("Mumbai", "Koramangala")).toBeNull();
    expect(findLocality("Pune", "")).toBeNull();
  });
});

describe("resolveLocation", () => {
  it("falls back to the city centre when only a city is given", () => {
    expect(resolveLocation({ city: "Pune" })).toEqual({
      ok: true,
      city: "Pune",
      area: null,
      point: CITY_CENTRES.Pune,
      precision: "city_centre",
    });
  });

  it("accepts city aliases", () => {
    const r = resolveLocation({ city: "bangalore" });
    expect(r.ok && r.city).toBe("Bengaluru");
  });

  it("uses a known locality's coordinates", () => {
    const r = resolveLocation({ city: "Bengaluru", area: "koramangala" });
    expect(r).toMatchObject({
      ok: true,
      area: "Koramangala",
      precision: "locality",
      point: LOCALITIES.Bengaluru.Koramangala,
    });
  });

  it("keeps an unknown area as text and uses the centre", () => {
    const r = resolveLocation({ city: "Delhi", area: "Some Colony" });
    expect(r).toMatchObject({ ok: true, area: "Some Colony", precision: "city_centre", point: CITY_CENTRES.Delhi });
  });

  it("prefers explicit coordinates and works out the city from them", () => {
    const r = resolveLocation({ lat: 19.1, lng: 72.9, city: "Pune" });
    expect(r).toMatchObject({ ok: true, city: "Mumbai", precision: "coordinates", point: { lat: 19.1, lng: 72.9 } });
  });

  it("refuses coordinates outside every service area", () => {
    const r = resolveLocation({ lat: 22.57, lng: 88.36 }); // Kolkata
    expect(r).toMatchObject({ ok: false, code: "OUTSIDE_SERVICE_AREA" });
  });

  it("refuses a city we do not serve, and names the ones we do", () => {
    const r = resolveLocation({ city: "Kolkata" });
    expect(r).toMatchObject({ ok: false, code: "UNSUPPORTED_CITY" });
    expect(!r.ok && r.message).toContain("Bengaluru");
  });

  it("requires a city when there are no coordinates", () => {
    expect(resolveLocation({ area: "Koramangala" })).toMatchObject({ ok: false, code: "CITY_REQUIRED" });
  });
});
