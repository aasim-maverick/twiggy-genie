import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { count } from "drizzle-orm";
import { dishes, restaurants } from "@/db/schema";
import { ALLERGENS, CITIES, CITY_CENTRES, DIETS, LOCALITIES } from "@/domain";
import type { ApiEnv } from "../context";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });

const health = createRoute({
  method: "get",
  path: "/health",
  tags: ["Meta"],
  summary: "Liveness and catalogue check",
  responses: {
    200: {
      description: "The service is up and the catalogue is loaded.",
      content: json(
        z.object({ status: z.literal("ok"), restaurants: z.number(), dishes: z.number(), time: z.string() }),
      ),
    },
  },
});

const options = createRoute({
  method: "get",
  path: "/meta/options",
  tags: ["Meta"],
  summary: "Values a profile form needs",
  description: "Served cities with their known localities, plus the diet and allergen vocabularies.",
  responses: {
    200: {
      description: "Reference data.",
      content: json(
        z.object({
          diets: z.array(z.string()),
          allergens: z.array(z.string()),
          cities: z.array(z.object({ name: z.string(), lat: z.number(), lng: z.number(), areas: z.array(z.string()) })),
        }),
      ),
    },
  },
});

export const metaRoutes = new OpenAPIHono<ApiEnv>();

metaRoutes.openapi(health, async (c) => {
  const db = c.get("db");
  const [r] = await db.select({ n: count() }).from(restaurants);
  const [d] = await db.select({ n: count() }).from(dishes);
  return c.json(
    { status: "ok" as const, restaurants: r?.n ?? 0, dishes: d?.n ?? 0, time: c.get("now").toISOString() },
    200,
  );
});

metaRoutes.openapi(options, (c) =>
  c.json(
    {
      diets: [...DIETS],
      allergens: [...ALLERGENS],
      cities: CITIES.map((name) => ({ name, ...CITY_CENTRES[name], areas: Object.keys(LOCALITIES[name]) })),
    },
    200,
  ),
);
