import type { MealSlot } from "./taste";

/**
 * What is good to eat right now?
 *
 * Two facts decide it, and neither needs a model: what time it is in India,
 * and what the weather is doing in the user's city. This file turns those into
 * a headline and a short list of ideas, each one a search the catalogue can
 * answer ("street food, spicy, best rated first"). Which actual dishes come
 * back is then up to the same search every other request goes through, so an
 * idea can never contain something the user may not eat or cannot afford.
 *
 * Pure: the clock and the weather come in as arguments.
 */

export interface Weather {
  tempC: number;
  feelsLikeC: number;
  /** Millimetres in the current observation window. */
  rainMm: number;
  /** WMO weather code, as weather services report it. */
  code: number;
  isDay: boolean;
}

export type WeatherMood = "rainy" | "hot" | "cold" | "pleasant";

/** WMO codes for drizzle, rain, showers and thunderstorms. */
const WET_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);

export function weatherMood(w: Weather | null): WeatherMood | null {
  if (!w) return null;
  if (w.rainMm >= 0.2 || WET_CODES.has(w.code)) return "rainy";
  if (w.feelsLikeC >= 33) return "hot";
  if (w.feelsLikeC <= 18) return "cold";
  return "pleasant";
}

/** "29°C, raining": short enough for a chip, plain enough to read out. */
export function describeWeather(w: Weather): string {
  const sky =
    w.rainMm >= 0.2 || WET_CODES.has(w.code)
      ? w.code >= 95
        ? "thunderstorm"
        : w.code <= 57 && w.rainMm < 1
          ? "drizzle"
          : "raining"
      : w.code === 45 || w.code === 48
        ? "foggy"
        : w.code <= 1
          ? w.isDay
            ? "clear and sunny"
            : "clear night"
          : w.code === 2
            ? "partly cloudy"
            : "cloudy";
  return `${Math.round(w.tempC)}°C, ${sky}`;
}

export interface Idea {
  key: string;
  title: string;
  /** Why this, why now. One sentence. */
  why: string;
  /** What the user would say to get it. Sent as a chat message when tapped. */
  say: string;
  cuisine: string;
  /** Filters for the catalogue search, in its own vocabulary. */
  minSpice?: number;
  maxSpice?: number;
  maxEtaMinutes?: number;
  sort?: "rating" | "eta";
}

type Draft = Omit<Idea, "key">;

const BY_WEATHER: Record<Exclude<WeatherMood, "pleasant">, Draft[]> = {
  rainy: [
    {
      title: "Garma-garam chaat",
      why: "It is raining: hot, fried and a little spicy is the classic answer.",
      say: "Something hot and spicy for this rain",
      cuisine: "Street Food",
      minSpice: 2,
    },
    {
      title: "Baarish wali biryani",
      why: "Rain outside, a steaming biryani inside.",
      say: "A biryani for this rainy weather",
      cuisine: "Biryani",
    },
    {
      title: "Hot Indo-Chinese",
      why: "Noodles and Manchurian taste best when it is wet out.",
      say: "Hot Chinese food for the rain",
      cuisine: "Chinese",
      minSpice: 2,
    },
  ],
  hot: [
    {
      title: "Light and cooling",
      why: "It is hot out: something light that will not weigh you down.",
      say: "Something light and not spicy, it is hot today",
      cuisine: "Healthy",
      maxSpice: 2,
    },
    {
      title: "Kuch thanda-meetha",
      why: "Heat like this calls for something sweet.",
      say: "Something sweet to beat the heat",
      cuisine: "Desserts",
    },
    {
      title: "Easy South Indian",
      why: "Idli and curd-rice weather: mild and easy on the stomach.",
      say: "Mild South Indian food",
      cuisine: "South Indian",
      maxSpice: 2,
    },
  ],
  cold: [
    {
      title: "Rich and warming",
      why: "It is chilly: gravies and hot rotis are what the evening wants.",
      say: "Something rich and warming, it is cold",
      cuisine: "North Indian",
      minSpice: 2,
    },
    {
      title: "Sardi wali biryani",
      why: "Cold weather, hot biryani.",
      say: "A hot biryani for this cold weather",
      cuisine: "Biryani",
    },
    {
      title: "Spicy Indo-Chinese",
      why: "A little heat on the plate to make up for the lack of it outside.",
      say: "Spicy Chinese food",
      cuisine: "Chinese",
      minSpice: 3,
    },
  ],
};

const BY_MEAL: Record<MealSlot, Draft[]> = {
  breakfast: [
    {
      title: "South Indian breakfast",
      why: "Idli, dosa, upma: breakfast as it should be.",
      say: "A South Indian breakfast",
      cuisine: "South Indian",
    },
    {
      title: "A lighter start",
      why: "Something fresh to begin the day.",
      say: "A healthy breakfast",
      cuisine: "Healthy",
    },
    {
      title: "Paratha morning",
      why: "For mornings that need more than toast.",
      say: "A North Indian breakfast",
      cuisine: "North Indian",
    },
  ],
  lunch: [
    {
      title: "A proper lunch",
      why: "It is lunch time: dal, sabzi and something to mop it up with.",
      say: "A proper North Indian lunch",
      cuisine: "North Indian",
    },
    { title: "Biryani for lunch", why: "One pot, one decision.", say: "Biryani for lunch", cuisine: "Biryani" },
    {
      title: "South Indian thali",
      why: "A lunch that does not put you to sleep.",
      say: "A South Indian lunch",
      cuisine: "South Indian",
    },
  ],
  "evening snack": [
    {
      title: "Chai-time chaat",
      why: "It is snack o'clock: pani puri, vada pav, bhel.",
      say: "Evening snacks, something chatpata",
      cuisine: "Street Food",
    },
    {
      title: "Kuch meetha ho jaye",
      why: "The evening sweet tooth is real.",
      say: "Something sweet for the evening",
      cuisine: "Desserts",
    },
    {
      title: "A quick Chinese bite",
      why: "Noodles before dinner never hurt anyone.",
      say: "A quick Chinese snack",
      cuisine: "Chinese",
    },
  ],
  dinner: [
    {
      title: "Dinner, done right",
      why: "It is dinner time: butter chicken or paneer, your call.",
      say: "A North Indian dinner",
      cuisine: "North Indian",
    },
    {
      title: "Biryani night",
      why: "A dinner that needs no side dishes.",
      say: "Biryani for dinner",
      cuisine: "Biryani",
    },
    {
      title: "Indo-Chinese dinner",
      why: "Fried rice, noodles, something saucy.",
      say: "Chinese for dinner",
      cuisine: "Chinese",
    },
  ],
  "late night": [
    {
      title: "Whatever arrives fastest",
      why: "It is late: the best dish is the one at your door soonest.",
      say: "Something that can reach me fastest",
      cuisine: "Street Food",
      sort: "eta",
    },
    {
      title: "Midnight meetha",
      why: "Late-night cravings are usually sweet.",
      say: "A late-night dessert",
      cuisine: "Desserts",
    },
    {
      title: "Late biryani",
      why: "Some hungers only biryani can fix.",
      say: "A late-night biryani",
      cuisine: "Biryani",
      sort: "eta",
    },
  ],
};

/** Used only to fill a gap, when a city lacks the cuisines the hour and the weather asked for. */
const ANYTIME: Draft[] = [
  {
    title: "Always a good idea",
    why: "Well rated near you, whatever the hour.",
    say: "Something well rated, North Indian",
    cuisine: "North Indian",
  },
  {
    title: "South Indian, any time",
    why: "A dosa has never been the wrong answer.",
    say: "Something South Indian",
    cuisine: "South Indian",
  },
  { title: "Indo-Chinese", why: "Fried rice, noodles, something saucy.", say: "Chinese food", cuisine: "Chinese" },
  { title: "Something light", why: "Fresh and easy.", say: "Something healthy", cuisine: "Healthy" },
  { title: "Chaat break", why: "A little chatpata never hurt.", say: "Some street food", cuisine: "Street Food" },
  { title: "Kuch meetha", why: "There is always room for dessert.", say: "A dessert", cuisine: "Desserts" },
];

/**
 * Up to `count` ideas: the weather's first (when the weather has an opinion),
 * then the time of day's. One idea per cuisine, and only cuisines that exist
 * in the user's city: there is no point suggesting biryani in Pune, where the
 * dataset has none.
 */
export function ideasFor(
  slot: MealSlot,
  mood: WeatherMood | null,
  cuisinesAvailable: readonly string[],
  count = 3,
): Idea[] {
  const available = new Set(cuisinesAvailable);
  const fromWeather =
    mood && mood !== "pleasant" ? BY_WEATHER[mood].map((d) => ({ ...d, key: `${mood}:${d.cuisine}` })) : [];
  const fromMeal = BY_MEAL[slot].map((d) => ({ ...d, key: `${slot}:${d.cuisine}` }));
  const anytime = ANYTIME.map((d) => ({ ...d, key: `any:${d.cuisine}` }));
  // The weather leads with its two strongest ideas; the meal fills the rest; the anytime list only plugs holes.
  const ordered = [...fromWeather.slice(0, 2), ...fromMeal, ...fromWeather.slice(2), ...anytime];
  const seen = new Set<string>();
  const out: Idea[] = [];
  for (const idea of ordered) {
    if (!available.has(idea.cuisine) || seen.has(idea.cuisine)) continue;
    seen.add(idea.cuisine);
    out.push(idea);
    if (out.length === count) break;
  }
  return out;
}

const MEAL_GREETING: Record<MealSlot, string> = {
  breakfast: "Nashte ka time",
  lunch: "Lunch time",
  "evening snack": "Shaam ki bhook",
  dinner: "Dinner time",
  "late night": "Late-night cravings",
};

const MOOD_LINE: Record<WeatherMood, (city: string) => string> = {
  rainy: (city) => `Baarish ho rahi hai, ${city}. Kuch garma-garam?`,
  hot: (city) => `${city} mein garmi hai. Kuch halka, kuch thanda?`,
  cold: (city) => `${city} mein thand hai. Kuch garam ho jaye?`,
  pleasant: (city) => `Mausam badhiya hai, ${city}.`,
};

/** The one line above the ideas, and the plain-English reason under it. */
export function headlineFor(
  slot: MealSlot,
  weather: Weather | null,
  city: string | null,
): { headline: string; reason: string } {
  const mood = weatherMood(weather);
  const meal = MEAL_GREETING[slot];
  if (!weather || !mood || !city) {
    return { headline: `${meal}.`, reason: `Suggested for the time of day (${slot}).` };
  }
  return {
    headline: mood === "pleasant" ? `${meal}. ${MOOD_LINE.pleasant(city)}` : MOOD_LINE[mood](city),
    reason:
      mood === "pleasant"
        ? `Suggested for the time of day (${slot}). The weather in ${city} is ${describeWeather(weather)}, so it has no say today.`
        : `Suggested for the weather in ${city} (${describeWeather(weather)}) and the time of day (${slot}).`,
  };
}
