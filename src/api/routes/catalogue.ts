import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { MenuSchema, SearchResultSchema } from "@/contracts/schemas";
import { SORTS } from "@/domain";
import { getMenu, searchRestaurants } from "@/services/catalogue";
import type { ApiEnv } from "../context";
import { optionalAuth } from "../http";
import { errorJson } from "../schemas";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
// Anonymous access is allowed; credentials, when sent, personalise the results.
const optionalSecurity: Record<string, string[]>[] = [{}, { cookieAuth: [] }, { bearerAuth: [] }];

// Query strings are text. They are declared as strings (so the generated docs are honest) and converted below.
const flag = z.enum(["true", "false", "1", "0"]).optional();
const num = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/, "must be a number")
  .optional();
const toBool = (v: string | undefined) => (v == null ? undefined : v === "true" || v === "1");
const toNum = (v: string | undefined) => (v == null ? undefined : Number(v));

const SearchQuery = z.object({
  query: z
    .string()
    .max(200)
    .optional()
    .openapi({ example: "paneer biryani", description: "Dish, cuisine or restaurant name. Typos are tolerated." }),
  city: z.string().optional().openapi({ description: "Defaults to the signed-in user's city." }),
  cuisine: z.string().optional().openapi({ example: "Chinese" }),
  diet: z.string().optional().openapi({ description: "Tighten the diet for this search: veg, jain, eggetarian." }),
  veg_only: flag,
  exclude_allergens: z
    .string()
    .optional()
    .openapi({ description: "Comma-separated extra allergens to avoid.", example: "peanut,dairy" }),
  max_price: num.openapi({ description: "Most a single dish may cost. Defaults to the user's budget." }),
  min_rating: num,
  max_eta_minutes: num.openapi({ description: "Latest acceptable delivery estimate (prep + travel)." }),
  min_spice: num,
  max_spice: num,
  include_unsafe: flag,
  ignore_budget: flag,
  include_closed: flag,
  sort: z.enum(SORTS).optional(),
  limit: num,
  dishes_per_restaurant: num,
});

const search = createRoute({
  method: "get",
  path: "/restaurants",
  tags: ["Catalogue"],
  summary: "Search restaurants and dishes",
  description:
    "Returns restaurants with the dishes that match. For a signed-in user, results are already limited to dishes that fit " +
    "their diet, allergens and budget. When nothing matches, `no_match` explains why and `alternatives` offers safe options.",
  security: optionalSecurity,
  request: { query: SearchQuery },
  responses: {
    200: { description: "Matching restaurants.", content: json(SearchResultSchema) },
    400: errorJson("Invalid filter."),
  },
});

const menu = createRoute({
  method: "get",
  path: "/restaurants/{id}/menu",
  tags: ["Catalogue"],
  summary: "Get a restaurant's full menu",
  description: "Every dish, each flagged with whether it is safe for the signed-in user.",
  security: optionalSecurity,
  request: {
    params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" }, example: "R001" }) }),
    query: z.object({ only_safe: flag, veg_only: flag, max_price: num }),
  },
  responses: {
    200: { description: "The menu.", content: json(MenuSchema) },
    404: errorJson("No such restaurant."),
  },
});

export const catalogueRoutes = new OpenAPIHono<ApiEnv>();
catalogueRoutes.use("/restaurants", optionalAuth);
catalogueRoutes.use("/restaurants/*", optionalAuth);

catalogueRoutes.openapi(search, async (c) => {
  const q = c.req.valid("query");
  const view = await searchRestaurants(
    c.get("db"),
    c.get("auth")?.user ?? null,
    {
      query: q.query,
      city: q.city,
      cuisine: q.cuisine,
      diet: q.diet,
      sort: q.sort,
      exclude_allergens: q.exclude_allergens?.split(","),
      veg_only: toBool(q.veg_only),
      include_unsafe: toBool(q.include_unsafe),
      ignore_budget: toBool(q.ignore_budget),
      include_closed: toBool(q.include_closed),
      max_price: toNum(q.max_price),
      min_rating: toNum(q.min_rating),
      max_eta_minutes: toNum(q.max_eta_minutes),
      min_spice: toNum(q.min_spice),
      max_spice: toNum(q.max_spice),
      limit: toNum(q.limit),
      dishes_per_restaurant: toNum(q.dishes_per_restaurant),
    },
    c.get("now"),
  );
  return c.json(view, 200);
});

catalogueRoutes.openapi(menu, async (c) => {
  const q = c.req.valid("query");
  const view = await getMenu(
    c.get("db"),
    c.get("auth")?.user ?? null,
    c.req.valid("param").id,
    { only_safe: toBool(q.only_safe), veg_only: toBool(q.veg_only), max_price: toNum(q.max_price) },
    c.get("now"),
  );
  return c.json(view, 200);
});
