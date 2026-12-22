import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SuggestionsSchema } from "@/contracts/schemas";
import type { Weather } from "@/domain";
import { loadCatalogue } from "@/db/dataset";
import { clearWeatherCache, openMeteo } from "@/services/suggestions";
import { createTestApi, evalSession, type Session, type TestApi } from "../helpers/api";
import { callTool, connectMcp } from "../helpers/mcp";

/** Suggestions over REST and MCP, with the weather injected. The clock starts at 12:00 UTC, 5:30 pm in India. */

let api: TestApi;
let sky: Weather | null = null;
const asked: string[] = [];
const clients: Client[] = [];
beforeAll(async () => {
  api = await createTestApi({
    weather: async (city) => {
      asked.push(city);
      return sky;
    },
  });
});
afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await api.close();
});

const rain: Weather = { tempC: 23.6, feelsLikeC: 24, rainMm: 2.4, code: 63, isDay: true };
const heat: Weather = { tempC: 38, feelsLikeC: 41, rainMm: 0, code: 0, isDay: true };
const suggestions = async (s: Session) => SuggestionsSchema.parse(await (await s.get("/api/suggestions")).json());

describe("GET /api/suggestions", () => {
  it("leads with the weather when it is raining, and says so", async () => {
    sky = rain;
    const s = await suggestions(await evalSession(api, { diet: "veg", city: "Bengaluru" }));
    expect(s.context).toMatchObject({
      city: "Bengaluru",
      local_time: "5:30 pm",
      meal: "evening snack",
      weather: { temp_c: 24, condition: "24°C, raining", mood: "rainy", source: "open-meteo" },
    });
    expect(s.headline).toBe("Baarish ho rahi hai, Bengaluru. Kuch garma-garam?");
    expect(s.ideas[0]).toMatchObject({ cuisine: "Street Food", title: "Garma-garam chaat" });
    expect(s.ideas).toHaveLength(3);
    expect(s.summary).toMatch(/raining in Bengaluru/);
    expect(asked.at(-1)).toBe("Bengaluru");
  });

  it("fills every idea with dishes this user may eat, can afford and can order here", async () => {
    sky = heat;
    const { dishes, restaurants } = await loadCatalogue();
    const dish = new Map(dishes.map((d) => [d.id, d]));
    const restaurant = new Map(restaurants.map((r) => [r.id, r]));
    const s = await suggestions(
      await evalSession(api, { diet: "jain", allergens: ["dairy"], city: "Pune", budget: 250 }),
    );
    expect(s.ideas.length).toBeGreaterThan(0);
    for (const idea of s.ideas) {
      expect(idea.dishes.length).toBeGreaterThan(0);
      for (const d of idea.dishes) {
        const raw = dish.get(d.id)!;
        const place = restaurant.get(raw.restaurant_id)!;
        expect(raw.veg_type, d.name).toBe("veg");
        expect(raw.jain_friendly, d.name).toBe(true);
        expect(raw.allergens, d.name).not.toContain("dairy");
        expect(raw.price).toBeLessThanOrEqual(250);
        expect(place.city).toBe("Pune");
        expect(place.is_open).toBe(true);
        expect(place.cuisine).toBe(idea.cuisine);
        expect(d.restaurant_name).toBe(place.name);
      }
    }
    // Hot weather asked for something mild.
    const healthy = s.ideas.find((i) => i.cuisine === "Healthy");
    if (healthy) for (const d of healthy.dishes) expect(d.spice_level).toBeLessThanOrEqual(2);
  });

  it("never suggests a cuisine the city does not have", async () => {
    sky = rain;
    const pune = await suggestions(await evalSession(api, { city: "Pune" }));
    expect(pune.ideas.map((i) => i.cuisine)).not.toContain("Biryani");
    sky = heat;
    const mumbai = await suggestions(await evalSession(api, { city: "Mumbai" }));
    expect(mumbai.ideas.map((i) => i.cuisine)).not.toContain("Desserts");
  });

  it("falls back to the time of day when there is no weather, and follows the clock", async () => {
    sky = null;
    const s = await evalSession(api, { diet: "veg", city: "Bengaluru" });
    const evening = await suggestions(s);
    expect(evening.context.weather).toBeNull();
    expect(evening.headline).toBe("Shaam ki bhook.");
    expect(evening.reason).toBe("Suggested for the time of day (evening snack).");
    expect(evening.ideas[0]!.cuisine).toBe("Street Food");

    const before = api.clock.now;
    api.clock.now = new Date("2026-12-22T02:30:00Z"); // 8:00 am IST
    const morning = await suggestions(s);
    expect(morning.context).toMatchObject({ meal: "breakfast", local_time: "8:00 am" });
    expect(morning.ideas[0]!.cuisine).toBe("South Indian");
    api.clock.now = before;
  });

  it("still answers for a user with no delivery city, without asking for weather", async () => {
    sky = rain;
    const before = asked.length;
    const s = await suggestions(await evalSession(api, { city: "Atlantis" }));
    expect(s.context).toMatchObject({ city: null, weather: null });
    expect(asked).toHaveLength(before);
    expect(s.ideas.length).toBeGreaterThan(0);
  });

  it("needs a signed-in user", async () => {
    expect((await api.call("GET", "/api/suggestions")).status).toBe(401);
  });
});

describe("get_suggestions over MCP", () => {
  it("returns the same ideas, with dish ids an assistant can add to the cart", async () => {
    sky = rain;
    const client = await connectMcp(api, (await evalSession(api, { diet: "veg", city: "Bengaluru" })).token);
    clients.push(client);
    const out = await callTool<{ ideas: Array<{ cuisine: string; dishes: Array<{ id: string }> }> }>(
      client,
      "get_suggestions",
    );
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(/^Baarish ho rahi hai, Bengaluru\./);
    expect(out.data.ideas[0]!.cuisine).toBe("Street Food");
    const added = await callTool(client, "add_to_cart", { dish_id: out.data.ideas[0]!.dishes[0]!.id });
    expect(added.isError).toBe(false);
  });
});

describe("the Open-Meteo client", () => {
  const body = {
    current: { temperature_2m: 18.6, apparent_temperature: 19.1, precipitation: 0, weather_code: 3, is_day: 0 },
  };
  const ok = () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

  it("asks for the city centre only, parses the answer, and keeps it for fifteen minutes", async () => {
    clearWeatherCache();
    const urls: string[] = [];
    let clock = 1_000_000;
    const provider = openMeteo({
      now: () => clock,
      fetch: (async (url: string) => {
        urls.push(String(url));
        return ok();
      }) as typeof fetch,
    });
    expect(await provider("Bengaluru")).toEqual({ tempC: 18.6, feelsLikeC: 19.1, rainMm: 0, code: 3, isDay: false });
    expect(urls[0]).toContain("latitude=12.9716&longitude=77.5946");
    expect(urls[0]).toMatch(/^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);

    await provider("Bengaluru");
    expect(urls).toHaveLength(1);
    clock += 16 * 60_000;
    await provider("Bengaluru");
    expect(urls).toHaveLength(2);
    await provider("Pune");
    expect(urls[2]).toContain("latitude=18.5204&longitude=73.8567");
  });

  it("answers no weather, quickly, when the service is down, slow or talking nonsense", async () => {
    clearWeatherCache();
    let calls = 0;
    const down = openMeteo({
      fetch: (async () => {
        calls++;
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    });
    expect(await down("Delhi")).toBeNull();
    // The failure is remembered for a minute, so a dead service is not asked on every request.
    expect(await down("Delhi")).toBeNull();
    expect(calls).toBe(1);

    clearWeatherCache();
    const junk = openMeteo({ fetch: (async () => new Response("{}", { status: 200 })) as typeof fetch });
    expect(await junk("Delhi")).toBeNull();
    clearWeatherCache();
    const error = openMeteo({ fetch: (async () => new Response("no", { status: 503 })) as typeof fetch });
    expect(await error("Delhi")).toBeNull();
    clearWeatherCache();
  });
});
