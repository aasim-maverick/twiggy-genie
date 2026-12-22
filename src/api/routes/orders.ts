import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import { config } from "@/config";
import { CancelledOrderSchema, OrderListSchema, OrderSchema, PreviewSchema, TrackingSchema } from "@/contracts/schemas";
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from "@/services/orders";
import { followOrder, getTracking } from "@/services/tracking";
import type { ApiEnv } from "../context";
import { requireAuth } from "../http";
import { errorJson } from "../schemas";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const auth: Record<string, string[]>[] = [{ cookieAuth: [] }, { bearerAuth: [] }];
const orderParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, example: "ord_Qm3xT0aZ81LbPq7c" }),
});

const preview = createRoute({
  method: "post",
  path: "/orders/preview",
  tags: ["Orders"],
  summary: "Preview the order and get a confirmation id",
  description:
    "Freezes the current cart and returns a confirmation id: single use, valid for a few minutes, and only while the cart " +
    "stays unchanged. Show the preview to the user before placing.",
  security: auth,
  request: {
    body: {
      required: true,
      content: json(
        z.object({
          max_total: z.number().positive().nullish().openapi({
            example: 300,
            description: "A budget for this order. Can only tighten the profile default, never raise it.",
          }),
        }),
      ),
    },
  },
  responses: {
    200: { description: "The preview.", content: json(PreviewSchema) },
    401: errorJson("Not signed in."),
    409: errorJson("Empty cart, closed restaurant, no address, or outside the delivery area."),
    422: errorJson("The cart contains a dish the user must not eat."),
  },
});

const place = createRoute({
  method: "post",
  path: "/orders",
  tags: ["Orders"],
  summary: "Place the previewed order",
  description:
    "Requires the confirmation id from the preview. Orders above ₹2,000 or over budget answer 409 RECONFIRMATION_REQUIRED " +
    "the first time, with a reconfirmation_code in the error details; repeat the call with that code once the user has confirmed again.",
  security: auth,
  request: {
    body: {
      required: true,
      content: json(
        z.object({
          confirmation_id: z.string().nullish().openapi({ example: "cnf_..." }),
          reconfirmation_code: z.string().nullish(),
        }),
      ),
    },
  },
  responses: {
    201: { description: "Order placed.", content: json(OrderSchema) },
    400: errorJson("Missing or invalid confirmation id."),
    401: errorJson("Not signed in."),
    409: errorJson(
      "Confirmation expired or already used, cart changed, restaurant closed, or a second confirmation is required.",
    ),
    422: errorJson("The cart contains a dish the user must not eat."),
  },
});

const list = createRoute({
  method: "get",
  path: "/orders",
  tags: ["Orders"],
  summary: "List my orders, newest first",
  security: auth,
  request: { query: z.object({ limit: z.string().regex(/^\d+$/).optional() }) },
  responses: { 200: { description: "Orders.", content: json(OrderListSchema) }, 401: errorJson("Not signed in.") },
});

const track = createRoute({
  method: "get",
  path: "/orders/{id}",
  tags: ["Orders"],
  summary: "Track an order",
  description: 'Use "latest" as the id for the most recent order.',
  security: auth,
  request: { params: orderParam },
  responses: {
    200: { description: "Current status and timeline.", content: json(OrderSchema) },
    401: errorJson("Not signed in."),
    404: errorJson("No such order on this account."),
  },
});

const cancel = createRoute({
  method: "post",
  path: "/orders/{id}/cancel",
  tags: ["Orders"],
  summary: "Cancel an order",
  description:
    'Possible until the rider picks the order up (PLACED, ACCEPTED or PREPARING). Use "latest" as the id for the most recent order.',
  security: auth,
  request: {
    params: orderParam,
    body: { required: false, content: json(z.object({ reason: z.string().max(200).optional() })) },
  },
  responses: {
    200: { description: "Cancelled.", content: json(CancelledOrderSchema) },
    401: errorJson("Not signed in."),
    404: errorJson("No such order on this account."),
    409: errorJson("Too late to cancel."),
  },
});

const tracking = createRoute({
  method: "get",
  path: "/orders/{id}/tracking",
  tags: ["Orders"],
  summary: "Track an order with the rider's position",
  description:
    'The order plus the route: restaurant, delivery point and, once the food has been picked up, where the rider is. Use "latest" for the most recent order.',
  security: auth,
  request: { params: orderParam },
  responses: {
    200: { description: "Order and route.", content: json(TrackingSchema) },
    401: errorJson("Not signed in."),
    404: errorJson("No such order on this account."),
  },
});

export const orderRoutes = new OpenAPIHono<ApiEnv>();
orderRoutes.use("/orders", requireAuth());
orderRoutes.use("/orders/*", requireAuth());

orderRoutes.openapi(preview, async (c) =>
  c.json(await previewOrder(c.get("db"), c.get("auth").user, c.req.valid("json"), c.get("now")), 200),
);

orderRoutes.openapi(place, async (c) =>
  c.json(await placeOrder(c.get("db"), c.get("auth").user, c.req.valid("json"), c.get("now")), 201),
);

orderRoutes.openapi(list, async (c) =>
  c.json(
    {
      orders: await listOrders(c.get("db"), c.get("auth").user, Number(c.req.valid("query").limit ?? 10), c.get("now")),
    },
    200,
  ),
);

orderRoutes.openapi(track, async (c) => {
  const id = c.req.valid("param").id;
  return c.json(await trackOrder(c.get("db"), c.get("auth").user, id === "latest" ? null : id, c.get("now")), 200);
});

orderRoutes.openapi(cancel, async (c) => {
  // The body is optional here, so read it leniently instead of through the validator.
  const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
  const reason = typeof body?.reason === "string" ? body.reason : null;
  const id = c.req.valid("param").id;
  return c.json(
    await cancelOrder(c.get("db"), c.get("auth").user, id === "latest" ? null : id, reason, c.get("now")),
    200,
  );
});

orderRoutes.openapi(tracking, async (c) => {
  const id = c.req.valid("param").id;
  return c.json(await getTracking(c.get("db"), c.get("auth").user, id === "latest" ? null : id, c.get("now")), 200);
});

/* -------------------------------------------------------------------------- */
/* GET /api/orders/{id}/events: live tracking, pushed                          */
/* -------------------------------------------------------------------------- */

orderRoutes.openAPIRegistry.registerPath({
  method: "get",
  path: "/orders/{id}/events",
  tags: ["Orders"],
  summary: "Follow an order live (server-sent events)",
  description:
    "Holds the connection open and pushes events as they happen: `snapshot` (order and route, at once), `status` (the same shape, at every " +
    "status change, including a cancellation made elsewhere), `rider` (position every two seconds while the food is on the road), `ping`, and " +
    "`end` when the order is delivered or cancelled. One connection lasts about 50 seconds; then the stream ends and an EventSource reconnects " +
    'by itself and gets a fresh snapshot. Use "latest" for the most recent order.',
  security: auth,
  request: { params: orderParam },
  responses: {
    200: { description: "The event stream.", content: { "text/event-stream": { schema: z.string() } } },
    401: errorJson("Not signed in."),
    404: errorJson("No such order on this account."),
  },
});

orderRoutes.get("/orders/:id/events", async (c) => {
  const db = c.get("db");
  const user = c.get("auth").user;
  const id = c.req.param("id");
  const clock = c.get("clock");
  // Looked up before the stream starts, so an unknown order is an ordinary 404, not an empty stream.
  const first = await getTracking(db, user, id === "latest" ? null : id, clock());

  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    let gone = false;
    stream.onAbort(() => void (gone = true));
    const events = followOrder(db, user, first, {
      clock,
      sleep: c.get("sleep"),
      aborted: () => gone || stream.aborted || stream.closed,
      windowMs: config.trackingWindowSeconds() * 1000,
      tickMs: 2000,
    });
    for await (const e of events) {
      // `retry` tells the browser how soon to reconnect after this connection's window ends.
      await stream.writeSSE({ event: e.event, data: JSON.stringify(e.data), retry: 1000 });
    }
  });
});
