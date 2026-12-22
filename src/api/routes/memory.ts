import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { NoteEnvelopeSchema, PreferencesSchema, ReorderSchema, SuggestionsSchema } from "@/contracts/schemas";
import { forgetNote, getPreferences, rememberNote, reorder } from "@/services/memory";
import { getSuggestions } from "@/services/suggestions";
import type { ApiEnv } from "../context";
import { requireAuth } from "../http";
import { errorJson } from "../schemas";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const auth: Record<string, string[]>[] = [{ cookieAuth: [] }, { bearerAuth: [] }];

const getPrefs = createRoute({
  method: "get",
  path: "/me/preferences",
  tags: ["Memory"],
  summary: "What Twiggy remembers about my taste",
  description:
    "Habits worked out from past orders (the usual, favourite dishes and restaurants, typical spend and spice) and the notes the user " +
    "has saved. Habits are computed from the order history on every call; nothing about them is stored.",
  security: auth,
  responses: {
    200: { description: "Preferences.", content: json(PreferencesSchema) },
    401: errorJson("Not signed in."),
  },
});

const addNote = createRoute({
  method: "post",
  path: "/me/preferences/notes",
  tags: ["Memory"],
  summary: "Save a taste preference",
  description:
    'For taste only ("extra spicy", "no paneer"). Diet and allergies belong to the profile, where they are enforced; a note about them is refused.',
  security: auth,
  request: {
    body: {
      required: true,
      content: json(
        z.object({
          text: z.string().openapi({ example: "likes it extra spicy" }),
          kind: z.enum(["like", "dislike", "note"]).optional(),
        }),
      ),
    },
  },
  responses: {
    201: { description: "Saved.", content: json(NoteEnvelopeSchema) },
    400: errorJson("Not a taste preference."),
    401: errorJson("Not signed in."),
    409: errorJson("Too many saved preferences."),
  },
});

const deleteNote = createRoute({
  method: "delete",
  path: "/me/preferences/notes/{id}",
  tags: ["Memory"],
  summary: "Forget a saved preference",
  security: auth,
  request: {
    params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" }, example: "prf_8Kq2mZx1" }) }),
  },
  responses: {
    200: { description: "Forgotten.", content: json(NoteEnvelopeSchema) },
    401: errorJson("Not signed in."),
    404: errorJson("No such preference on this account."),
  },
});

const reorderRoute = createRoute({
  method: "post",
  path: "/cart/reorder",
  tags: ["Memory"],
  summary: "Refill my cart from a past order",
  description:
    "With no body: the usual (an order placed at least twice), or the last order if nothing repeats yet. `restaurant` narrows it to one " +
    "restaurant from the order history; `order_id` repeats one specific order. The cart is replaced. Every dish passes the same checks as " +
    "POST /api/cart/items, so dishes that are no longer allowed or available are skipped and listed. Nothing is ordered.",
  security: auth,
  request: {
    body: {
      required: false,
      content: json(z.object({ order_id: z.string().optional(), restaurant: z.string().optional() })),
    },
  },
  responses: {
    200: { description: "The refilled cart.", content: json(ReorderSchema) },
    401: errorJson("Not signed in."),
    404: errorJson("No past order to repeat."),
    409: errorJson("Nothing from that order can be ordered today."),
  },
});

const suggestions = createRoute({
  method: "get",
  path: "/suggestions",
  tags: ["Memory"],
  summary: "What is good to order right now",
  description:
    "Ideas chosen by the time of day in India and the current weather in the user's city, each filled with dishes this user can " +
    "order now (already checked against diet, allergens and budget). Weather comes from Open-Meteo for the city centre; the " +
    "user's address is never sent anywhere. If the weather cannot be fetched, the ideas use the time of day alone.",
  security: auth,
  responses: {
    200: { description: "Suggestions.", content: json(SuggestionsSchema) },
    401: errorJson("Not signed in."),
  },
});

export const memoryRoutes = new OpenAPIHono<ApiEnv>();
memoryRoutes.use("/suggestions", requireAuth());
memoryRoutes.use("/me/preferences", requireAuth());
memoryRoutes.use("/me/preferences/*", requireAuth());
memoryRoutes.use("/cart/reorder", requireAuth());

memoryRoutes.openapi(getPrefs, async (c) =>
  c.json(await getPreferences(c.get("db"), c.get("auth").user, c.get("now")), 200),
);

memoryRoutes.openapi(suggestions, async (c) =>
  c.json(await getSuggestions(c.get("db"), c.get("auth").user, c.get("now"), c.get("weather")), 200),
);

memoryRoutes.openapi(addNote, async (c) => {
  const note = await rememberNote(c.get("db"), c.get("auth").user, c.req.valid("json"), c.get("now"));
  return c.json({ message: `Saved: ${note.text}`, note }, 201);
});

memoryRoutes.openapi(deleteNote, async (c) => {
  const note = await forgetNote(c.get("db"), c.get("auth").user, c.req.valid("param").id);
  return c.json({ message: `Forgotten: ${note.text}`, note }, 200);
});

memoryRoutes.openapi(reorderRoute, async (c) => {
  // The body is optional, so it is read leniently instead of through the validator.
  const body = (await c.req.json().catch(() => ({}))) as { order_id?: unknown; restaurant?: unknown };
  return c.json(
    await reorder(
      c.get("db"),
      c.get("auth").user,
      {
        order_id: typeof body?.order_id === "string" ? body.order_id : null,
        restaurant: typeof body?.restaurant === "string" ? body.restaurant : null,
      },
      c.get("now"),
    ),
    200,
  );
});
