import { describe, expect, it } from "vitest";
import { describeWeather, headlineFor, ideasFor, weatherMood, type Weather } from "@/domain";

const weather = (over: Partial<Weather> = {}): Weather => ({
  tempC: 26,
  feelsLikeC: 26,
  rainMm: 0,
  code: 1,
  isDay: true,
  ...over,
});
const ALL = ["Biryani", "Chinese", "Desserts", "Healthy", "North Indian", "Seafood", "South Indian", "Street Food"];

describe("reading the weather", () => {
  it("lets rain win over temperature, then heat, then cold", () => {
    expect(weatherMood(null)).toBeNull();
    expect(weatherMood(weather())).toBe("pleasant");
    expect(weatherMood(weather({ rainMm: 1.4, feelsLikeC: 36 }))).toBe("rainy");
    expect(weatherMood(weather({ code: 61 }))).toBe("rainy"); // the service says rain even if the gauge reads zero
    expect(weatherMood(weather({ feelsLikeC: 37 }))).toBe("hot");
    expect(weatherMood(weather({ feelsLikeC: 14 }))).toBe("cold");
    // Trace amounts are not rain.
    expect(weatherMood(weather({ rainMm: 0.1 }))).toBe("pleasant");
  });

  it("describes it in a few words", () => {
    expect(describeWeather(weather({ tempC: 28.6, rainMm: 2, code: 63 }))).toBe("29°C, raining");
    expect(describeWeather(weather({ tempC: 24, code: 51, rainMm: 0.3 }))).toBe("24°C, drizzle");
    expect(describeWeather(weather({ tempC: 27, code: 95, rainMm: 5 }))).toBe("27°C, thunderstorm");
    expect(describeWeather(weather({ tempC: 34, code: 0 }))).toBe("34°C, clear and sunny");
    expect(describeWeather(weather({ tempC: 19, code: 0, isDay: false }))).toBe("19°C, clear night");
    expect(describeWeather(weather({ tempC: 22, code: 3 }))).toBe("22°C, cloudy");
  });
});

describe("ideas", () => {
  const cuisines = (ideas: ReturnType<typeof ideasFor>) => ideas.map((i) => i.cuisine);

  it("follows the time of day when the weather has no opinion", () => {
    expect(cuisines(ideasFor("breakfast", "pleasant", ALL))).toEqual(["South Indian", "Healthy", "North Indian"]);
    expect(cuisines(ideasFor("evening snack", null, ALL))[0]).toBe("Street Food");
    expect(cuisines(ideasFor("dinner", null, ALL))).toEqual(["North Indian", "Biryani", "Chinese"]);
  });

  it("puts the weather first: fried and spicy in the rain, light and sweet in the heat, rich in the cold", () => {
    const rain = ideasFor("lunch", "rainy", ALL);
    expect(cuisines(rain).slice(0, 2)).toEqual(["Street Food", "Biryani"]);
    expect(rain[0]).toMatchObject({ minSpice: 2 });
    expect(rain[0]!.why).toMatch(/raining/);

    const hot = ideasFor("lunch", "hot", ALL);
    expect(cuisines(hot).slice(0, 2)).toEqual(["Healthy", "Desserts"]);
    expect(hot[0]).toMatchObject({ maxSpice: 2 });

    expect(cuisines(ideasFor("dinner", "cold", ALL))[0]).toBe("North Indian");
  });

  it("never offers the same cuisine twice, and fills up from the meal", () => {
    const ideas = ideasFor("dinner", "cold", ALL);
    expect(new Set(cuisines(ideas)).size).toBe(3);
    // Cold leads with North Indian and Biryani; dinner's own first two are the same, so its third fills the last place.
    expect(cuisines(ideas)).toEqual(["North Indian", "Biryani", "Chinese"]);
  });

  it("only suggests what the city has: no biryani in Pune, no desserts in Mumbai", () => {
    const pune = ALL.filter((c) => c !== "Biryani");
    expect(cuisines(ideasFor("lunch", "rainy", pune))).not.toContain("Biryani");
    expect(ideasFor("lunch", "rainy", pune)).toHaveLength(3);
    const mumbai = ALL.filter((c) => c !== "Desserts" && c !== "Chinese");
    expect(cuisines(ideasFor("late night", "hot", mumbai))).not.toContain("Desserts");
    expect(ideasFor("lunch", "rainy", [])).toEqual([]);
  });

  it("plugs a hole with an anytime idea when the city lacks what the hour asked for", () => {
    // Bengaluru has no biryani: late night's third idea is missing, so an anytime one takes its place.
    const bengaluru = ["Chinese", "Desserts", "North Indian", "South Indian", "Street Food"];
    const ideas = ideasFor("late night", "pleasant", bengaluru);
    expect(cuisines(ideas)).toEqual(["Street Food", "Desserts", "North Indian"]);
    expect(ideas[2]!.title).toBe("Always a good idea");
  });

  it("asks for the fastest delivery late at night", () => {
    expect(ideasFor("late night", null, ALL)[0]).toMatchObject({ sort: "eta" });
  });
});

describe("the headline", () => {
  it("talks about the weather when it has something to say, in Hinglish", () => {
    const rain = headlineFor("lunch", weather({ rainMm: 2, code: 63, tempC: 24 }), "Bengaluru");
    expect(rain.headline).toBe("Baarish ho rahi hai, Bengaluru. Kuch garma-garam?");
    expect(rain.reason).toBe("Suggested for the weather in Bengaluru (24°C, raining) and the time of day (lunch).");
    expect(
      headlineFor("dinner", weather({ feelsLikeC: 12, tempC: 13, code: 0, isDay: false }), "Delhi").headline,
    ).toMatch(/thand/);
  });

  it("says plainly when the weather played no part", () => {
    const fine = headlineFor("dinner", weather(), "Pune");
    expect(fine.headline).toBe("Dinner time. Mausam badhiya hai, Pune.");
    expect(fine.reason).toMatch(/has no say today/);
    const unknown = headlineFor("breakfast", null, "Pune");
    expect(unknown).toEqual({ headline: "Nashte ka time.", reason: "Suggested for the time of day (breakfast)." });
  });
});
