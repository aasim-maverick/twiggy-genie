import { config } from "@/config";
import type { Db } from "@/db/client";
import type { UserRow } from "@/db/schema";
import {
  CITY_CENTRES,
  describeWeather,
  headlineFor,
  ideasFor,
  isAcceptingOrders,
  mealSlotAt,
  weatherMood,
  type City,
  type MealSlot,
  type Weather,
  type WeatherMood,
} from "@/domain";
import { getCatalogue, hoursPolicy, searchRestaurants } from "./catalogue";
import type { DishView } from "./views";

/**
 * Suggestions from the time of day and the weather (bonus).
 *
 * The rules live in src/domain/suggest.ts. This file supplies their two
 * inputs, the clock and the weather, and fills each idea with real dishes by
 * running the ordinary search as this user. So a suggestion is always
 * something they may eat, can afford, and can order right now.
 */

export type WeatherProvider = (city: City) => Promise<Weather | null>;

/** No weather: suggestions fall back to the time of day alone. */
export const noWeather: WeatherProvider = async () => null;

const WEATHER_URL = "https://api.open-meteo.com/v1/forecast";
const CACHE_MS = 15 * 60_000;
const cache = new Map<City, { at: number; weather: Weather | null }>();

/**
 * Current weather from Open-Meteo: free, no key, no account.
 *
 * What leaves the server is the latitude and longitude of the CITY CENTRE,
 * never the user's address, so the weather service learns nothing about any
 * person. The answer is kept for fifteen minutes per city. If the service is
 * slow or down, the answer is "no weather" and suggestions carry on without it:
 * a weather report must never be the reason a food app does not answer.
 */
export function openMeteo(
  options: { fetch?: typeof fetch; timeoutMs?: number; now?: () => number } = {},
): WeatherProvider {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 1500;
  const now = options.now ?? Date.now;
  return async (city) => {
    const hit = cache.get(city);
    if (hit && now() - hit.at < CACHE_MS) return hit.weather;
    let weather: Weather | null = null;
    try {
      const centre = CITY_CENTRES[city];
      const url =
        `${WEATHER_URL}?latitude=${centre.lat}&longitude=${centre.lng}` +
        "&current=temperature_2m,apparent_temperature,precipitation,weather_code,is_day&timezone=Asia%2FKolkata";
      const res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) {
        const body = (await res.json()) as { current?: Record<string, unknown> };
        const c = body.current ?? {};
        const temp = Number(c.temperature_2m);
        if (Number.isFinite(temp)) {
          weather = {
            tempC: temp,
            feelsLikeC: Number.isFinite(Number(c.apparent_temperature)) ? Number(c.apparent_temperature) : temp,
            rainMm: Number(c.precipitation) || 0,
            code: Number(c.weather_code) || 0,
            isDay: Number(c.is_day) !== 0,
          };
        }
      }
    } catch {
      /* timeout or network failure: no weather this time */
    }
    // A failure is remembered too, briefly, so a dead service is not asked again on every request.
    cache.set(city, { at: weather ? now() : now() - CACHE_MS + 60_000, weather });
    return weather;
  };
}

export const clearWeatherCache = () => cache.clear();

let shared: WeatherProvider | null = null;
/** The provider used when nothing else is injected: Open-Meteo, or nothing when WEATHER_DISABLED=1. */
export function defaultWeather(): WeatherProvider {
  if (!config.weatherEnabled()) return noWeather;
  shared ??= openMeteo();
  return shared;
}

export interface SuggestedDish extends DishView {
  restaurant_name: string;
}

export interface SuggestionsView {
  /** The same thing in one paragraph, for assistants that read text. */
  summary: string;
  context: {
    city: string | null;
    /** Indian Standard Time, e.g. "1:05 pm". */
    local_time: string;
    meal: MealSlot;
    weather: {
      temp_c: number;
      feels_like_c: number;
      condition: string;
      mood: WeatherMood;
      source: "open-meteo";
    } | null;
  };
  headline: string;
  /** Why these, in plain words: which of time and weather decided. */
  reason: string;
  ideas: Array<{
    title: string;
    why: string;
    /** What the user can say to get this. */
    say: string;
    cuisine: string;
    /** Up to three dishes this user can order now, best first. Already checked against diet, allergens and budget. */
    dishes: SuggestedDish[];
  }>;
}

const istTime = (now: Date) =>
  new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true })
    .format(now)
    .toLowerCase();

/** The time-and-weather facts alone, for Genie's state block. */
export async function getMoment(
  user: UserRow,
  now: Date,
  weather: WeatherProvider,
): Promise<SuggestionsView["context"]> {
  const city = (user.city as City | null) ?? null;
  const w = city ? await weather(city) : null;
  const mood = weatherMood(w);
  return {
    city,
    local_time: istTime(now),
    meal: mealSlotAt(now),
    weather:
      w && mood
        ? {
            temp_c: Math.round(w.tempC),
            feels_like_c: Math.round(w.feelsLikeC),
            condition: describeWeather(w),
            mood,
            source: "open-meteo",
          }
        : null,
  };
}

export async function getSuggestions(
  db: Db,
  user: UserRow,
  now = new Date(),
  weather: WeatherProvider = defaultWeather(),
): Promise<SuggestionsView> {
  const city = (user.city as City | null) ?? null;
  const w = city ? await weather(city) : null;
  const context = await getMoment(user, now, async () => w);
  const catalogue = await getCatalogue(db);
  const cuisines = [
    ...new Set(
      catalogue.restaurants
        .filter((r) => isAcceptingOrders(r, hoursPolicy(now)) && (!city || r.city === city))
        .map((r) => r.cuisine),
    ),
  ];

  const ideas: SuggestionsView["ideas"] = [];
  // One more idea than needed is tried, so that one with nothing orderable (every dish blocked by an allergy, say) can be dropped.
  for (const idea of ideasFor(context.meal, context.weather?.mood ?? null, cuisines, 4)) {
    const found = await searchRestaurants(
      db,
      user,
      {
        cuisine: idea.cuisine,
        min_spice: idea.minSpice,
        max_spice: idea.maxSpice,
        max_eta_minutes: idea.maxEtaMinutes,
        sort: idea.sort ?? "rating",
        limit: 3,
        dishes_per_restaurant: 1,
      },
      now,
    );
    const dishes = found.restaurants
      .flatMap((r) => r.matching_dishes.map((d) => ({ ...d, restaurant_name: r.name })))
      .slice(0, 3);
    if (dishes.length === 0) continue;
    ideas.push({ title: idea.title, why: idea.why, say: idea.say, cuisine: idea.cuisine, dishes });
    if (ideas.length === 3) break;
  }

  const { headline, reason } = headlineFor(context.meal, w, city);
  const lines = ideas.map((i) => {
    const d = i.dishes[0]!;
    return `${i.title} (${i.cuisine}): ${d.name} from ${d.restaurant_name}, ₹${d.price}, about ${d.eta_minutes} min [${d.id}].`;
  });
  return {
    summary:
      `${reason} It is ${context.local_time} IST` +
      (context.weather ? ` and ${context.weather.condition} in ${city}` : "") +
      ". " +
      (lines.length
        ? `Ideas: ${lines.join(" ")}`
        : "Nothing fitting this user's diet, allergens and budget is available right now."),
    context,
    headline,
    reason,
    ideas,
  };
}
