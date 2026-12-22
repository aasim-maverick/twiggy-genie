import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import { config } from "@/config";
import {
  GroupInviteSchema,
  GroupPreviewSchema,
  GroupSchema,
  GroupSummarySchema,
  OrderSchema,
} from "@/contracts/schemas";
import {
  addGroupItem,
  closeGroup,
  createGroup,
  followGroup,
  getInvite,
  joinGroup,
  listGroups,
  placeGroup,
  previewGroup,
  setGroupItem,
  viewGroup,
} from "@/services/groups";
import type { ApiEnv } from "../context";
import { optionalAuth, requireAuth } from "../http";
import { errorJson } from "../schemas";

/**
 * Group orders over REST. See src/services/groups.ts for the rules.
 * Everything except the invitation needs a signed-in user; a guest pass is enough.
 */

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const auth: Record<string, string[]>[] = [{ cookieAuth: [] }, { bearerAuth: [] }];
const publicOrAuth: Record<string, string[]>[] = [{}, { cookieAuth: [] }, { bearerAuth: [] }];
const codeParam = z.object({
  code: z.string().openapi({ param: { name: "code", in: "path" }, example: "K7QMZ2HXPA" }),
});
const tag = ["Group orders"];
const refusals = {
  401: errorJson("Not signed in."),
  403: errorJson("Not a member of this group order, or not its host."),
  404: errorJson("No group order with that code."),
  409: errorJson("The group order is closed, already placed, or cannot be ordered right now."),
};

const create = createRoute({
  method: "post",
  path: "/groups",
  tags: tag,
  summary: "Start a group order",
  description:
    "Starts a group order at one restaurant and returns its share code. Without `restaurant_id` it uses the restaurant of the caller's own " +
    "cart and, unless `from_cart` is false, moves that cart into the group as the host's dishes. The host needs a delivery address in the restaurant's city.",
  security: auth,
  request: {
    body: {
      required: false,
      content: json(z.object({ restaurant_id: z.string().optional(), from_cart: z.boolean().optional() })),
    },
  },
  responses: { 201: { description: "The new group order.", content: json(GroupSchema) }, ...refusals },
});

const mine = createRoute({
  method: "get",
  path: "/groups",
  tags: tag,
  summary: "Group orders I host or have joined",
  security: auth,
  responses: {
    200: { description: "Newest first.", content: json(z.object({ groups: z.array(GroupSummarySchema) })) },
    401: refusals[401],
  },
});

const invite = createRoute({
  method: "get",
  path: "/groups/{code}/invite",
  tags: tag,
  summary: "What a share link leads to",
  description: "Public. Tells someone holding the link who is inviting them and to which restaurant, and nothing else.",
  security: publicOrAuth,
  request: { params: codeParam },
  responses: { 200: { description: "The invitation.", content: json(GroupInviteSchema) }, 404: refusals[404] },
});

const join = createRoute({
  method: "post",
  path: "/groups/{code}/join",
  tags: tag,
  summary: "Join a group order",
  security: auth,
  request: { params: codeParam },
  responses: { 200: { description: "The group order, with you in it.", content: json(GroupSchema) }, ...refusals },
});

const view = createRoute({
  method: "get",
  path: "/groups/{code}",
  tags: tag,
  summary: "See a group order",
  description:
    "Members only. Who is in it, what each person added, what each owes, and the order's status once placed.",
  security: auth,
  request: { params: codeParam },
  responses: { 200: { description: "The group order.", content: json(GroupSchema) }, ...refusals },
});

const addItem = createRoute({
  method: "post",
  path: "/groups/{code}/items",
  tags: tag,
  summary: "Add a dish to a group order, for yourself",
  description:
    "The dish is checked against the CALLER's diet and allergens, exactly as POST /api/cart/items would. It must come from the group's restaurant.",
  security: auth,
  request: {
    params: codeParam,
    body: {
      required: true,
      content: json(z.object({ dish_id: z.string(), quantity: z.number().int().min(1).max(50).optional() })),
    },
  },
  responses: {
    200: { description: "The updated group order.", content: json(GroupSchema) },
    ...refusals,
    422: errorJson("The dish breaks the caller's diet or contains one of their allergens."),
  },
});

const setItem = createRoute({
  method: "patch",
  path: "/groups/{code}/items/{dish_id}",
  tags: tag,
  summary: "Change or remove a dish in a group order",
  description:
    "Sets how many of a dish you have; 0 removes it. The host may also remove another member's dish by passing `member_id` with quantity 0.",
  security: auth,
  request: {
    params: codeParam.extend({
      dish_id: z.string().openapi({ param: { name: "dish_id", in: "path" }, example: "D0001" }),
    }),
    body: {
      required: true,
      content: json(z.object({ quantity: z.number().int().min(0).max(50), member_id: z.string().optional() })),
    },
  },
  responses: { 200: { description: "The updated group order.", content: json(GroupSchema) }, ...refusals },
});

const preview = createRoute({
  method: "post",
  path: "/groups/{code}/preview",
  tags: tag,
  summary: "Preview a group order and get a confirmation id (host only)",
  description:
    "Checks every dish against the member it is for, freezes the group order and returns a confirmation id. It is single use, valid for a few " +
    "minutes, and only while nobody changes the group order.",
  security: auth,
  request: {
    params: codeParam,
    body: { required: false, content: json(z.object({ max_total: z.number().positive().optional() })) },
  },
  responses: {
    200: { description: "The preview.", content: json(GroupPreviewSchema) },
    ...refusals,
    422: errorJson("A dish no longer fits the profile of the member who added it."),
  },
});

const place = createRoute({
  method: "post",
  path: "/groups/{code}/order",
  tags: tag,
  summary: "Place a group order (host only)",
  description:
    "Needs the confirmation id from the preview. Above 2,000 rupees or over the host's budget the first call answers 409 " +
    "RECONFIRMATION_REQUIRED with a code; a second call with that code places the order. Delivered to the host's address.",
  security: auth,
  request: {
    params: codeParam,
    body: {
      required: true,
      content: json(
        z.object({
          confirmation_id: z.string().optional(),
          reconfirmation_code: z.string().nullish(),
        }),
      ),
    },
  },
  responses: {
    201: { description: "Placed.", content: json(z.object({ order: OrderSchema, group: GroupSchema })) },
    400: errorJson("Missing or invalid confirmation id."),
    ...refusals,
  },
});

const close = createRoute({
  method: "post",
  path: "/groups/{code}/close",
  tags: tag,
  summary: "Close a group order without ordering (host only)",
  security: auth,
  request: { params: codeParam },
  responses: { 200: { description: "Closed.", content: json(GroupSchema) }, ...refusals },
});

export const groupRoutes = new OpenAPIHono<ApiEnv>();
// The invitation is the one public route: it is what a share link shows before anyone signs in.
groupRoutes.use("/groups/:code/invite", optionalAuth);
groupRoutes.use("/groups", requireAuth());
groupRoutes.use("/groups/:code", requireAuth());
for (const path of ["join", "items", "items/*", "preview", "order", "close", "events"]) {
  groupRoutes.use(`/groups/:code/${path}`, requireAuth());
}

groupRoutes.openapi(create, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { restaurant_id?: unknown; from_cart?: unknown };
  const group = await createGroup(
    c.get("db"),
    c.get("auth").user,
    {
      restaurant_id: typeof body?.restaurant_id === "string" ? body.restaurant_id : null,
      from_cart: body?.from_cart !== false,
    },
    c.get("now"),
  );
  return c.json(group, 201);
});

groupRoutes.openapi(mine, async (c) =>
  c.json({ groups: await listGroups(c.get("db"), c.get("auth").user, c.get("now")) }, 200),
);

groupRoutes.openapi(invite, async (c) =>
  c.json(await getInvite(c.get("db"), c.req.valid("param").code, c.get("auth")?.user ?? null, c.get("now")), 200),
);

groupRoutes.openapi(join, async (c) =>
  c.json(await joinGroup(c.get("db"), c.get("auth").user, c.req.valid("param").code, c.get("now")), 200),
);

groupRoutes.openapi(view, async (c) =>
  c.json(await viewGroup(c.get("db"), c.get("auth").user, c.req.valid("param").code, c.get("now")), 200),
);

groupRoutes.openapi(addItem, async (c) =>
  c.json(
    await addGroupItem(c.get("db"), c.get("auth").user, c.req.valid("param").code, c.req.valid("json"), c.get("now")),
    200,
  ),
);

groupRoutes.openapi(setItem, async (c) => {
  const { code, dish_id } = c.req.valid("param");
  const body = c.req.valid("json");
  return c.json(
    await setGroupItem(
      c.get("db"),
      c.get("auth").user,
      code,
      { dish_id, quantity: body.quantity, member_id: body.member_id ?? null },
      c.get("now"),
    ),
    200,
  );
});

groupRoutes.openapi(preview, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { max_total?: unknown };
  return c.json(
    await previewGroup(
      c.get("db"),
      c.get("auth").user,
      c.req.valid("param").code,
      { max_total: typeof body?.max_total === "number" ? body.max_total : null },
      c.get("now"),
    ),
    200,
  );
});

groupRoutes.openapi(place, async (c) =>
  c.json(
    await placeGroup(c.get("db"), c.get("auth").user, c.req.valid("param").code, c.req.valid("json"), c.get("now")),
    201,
  ),
);

groupRoutes.openapi(close, async (c) =>
  c.json(await closeGroup(c.get("db"), c.get("auth").user, c.req.valid("param").code, c.get("now")), 200),
);

/* -------------------------------------------------------------------------- */
/* GET /api/groups/{code}/events: the shared cart, live                         */
/* -------------------------------------------------------------------------- */

groupRoutes.openAPIRegistry.registerPath({
  method: "get",
  path: "/groups/{code}/events",
  tags: tag,
  summary: "Follow a group order live (server-sent events)",
  description:
    "Members only. Sends `snapshot` (the whole group order) at once and `update` (the same shape) whenever anyone joins, adds, changes or " +
    "removes a dish, when the host places or closes it, and as the placed order moves through its statuses. One connection lasts about 50 " +
    "seconds; an EventSource then reconnects by itself and gets a fresh snapshot.",
  security: auth,
  request: { params: codeParam },
  responses: {
    200: { description: "The event stream.", content: { "text/event-stream": { schema: z.string() } } },
    401: refusals[401],
    403: refusals[403],
    404: refusals[404],
  },
});

groupRoutes.get("/groups/:code/events", async (c) => {
  const db = c.get("db");
  const user = c.get("auth").user;
  const code = c.req.param("code");
  const clock = c.get("clock");
  // Checked before the stream starts, so a stranger or a bad code gets an ordinary 403 or 404.
  await viewGroup(db, user, code, clock());

  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    let gone = false;
    stream.onAbort(() => void (gone = true));
    const events = followGroup(db, user, code, {
      clock,
      sleep: c.get("sleep"),
      aborted: () => gone || stream.aborted || stream.closed,
      windowMs: config.trackingWindowSeconds() * 1000,
      tickMs: 1500,
    });
    for await (const e of events) {
      await stream.writeSSE({ event: e.event, data: JSON.stringify(e.data), retry: 1000 });
    }
  });
});
