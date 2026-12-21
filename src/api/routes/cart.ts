import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { CartChangeSchema, CartSchema } from "@/contracts/schemas";
import { addToCart, clearCart, setCartItemQuantity, viewCart } from "@/services/cart";
import type { ApiEnv } from "../context";
import { requireAuth } from "../http";
import { errorJson } from "../schemas";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const auth: Record<string, string[]>[] = [{ cookieAuth: [] }, { bearerAuth: [] }];
const dishParam = z.object({
  dish_id: z.string().openapi({ param: { name: "dish_id", in: "path" }, example: "D0001" }),
});

const refusals = {
  401: errorJson("Not signed in."),
  404: errorJson("No such dish, or it is not in the cart."),
  409: errorJson("Refused: restaurant closed, different restaurant already in the cart, or outside the delivery area."),
  422: errorJson("Refused by a guardrail: the dish breaks the user's diet or contains one of their allergens."),
};

const getCart = createRoute({
  method: "get",
  path: "/cart",
  tags: ["Cart"],
  summary: "View my cart",
  security: auth,
  responses: { 200: { description: "The cart.", content: json(CartSchema) }, 401: refusals[401] },
});

const addItem = createRoute({
  method: "post",
  path: "/cart/items",
  tags: ["Cart"],
  summary: "Add a dish to my cart",
  description:
    "Refused when the dish breaks the user's diet, contains one of their allergens, comes from a closed restaurant, " +
    "or from a different restaurant than the one already in the cart (unless replace_cart is true).",
  security: auth,
  request: {
    body: {
      required: true,
      content: json(
        z.object({
          dish_id: z.string().openapi({ example: "D0001" }),
          quantity: z.number().int().min(1).max(50).optional().openapi({ example: 1 }),
          replace_cart: z.boolean().optional(),
        }),
      ),
    },
  },
  responses: {
    200: { description: "Added.", content: json(CartChangeSchema) },
    400: errorJson("Invalid quantity."),
    ...refusals,
  },
});

const setItem = createRoute({
  method: "patch",
  path: "/cart/items/{dish_id}",
  tags: ["Cart"],
  summary: "Set the quantity of a dish in my cart",
  description: "Quantity 0 removes the dish.",
  security: auth,
  request: {
    params: dishParam,
    body: { required: true, content: json(z.object({ quantity: z.number().int().min(0).max(50) })) },
  },
  responses: {
    200: { description: "Updated.", content: json(CartChangeSchema) },
    400: errorJson("Invalid quantity."),
    ...refusals,
  },
});

const removeItem = createRoute({
  method: "delete",
  path: "/cart/items/{dish_id}",
  tags: ["Cart"],
  summary: "Remove a dish from my cart",
  security: auth,
  request: { params: dishParam },
  responses: { 200: { description: "Removed.", content: json(CartChangeSchema) }, ...refusals },
});

const emptyCart = createRoute({
  method: "delete",
  path: "/cart",
  tags: ["Cart"],
  summary: "Empty my cart",
  security: auth,
  responses: { 200: { description: "Emptied.", content: json(CartChangeSchema) }, 401: refusals[401] },
});

export const cartRoutes = new OpenAPIHono<ApiEnv>();
cartRoutes.use("/cart", requireAuth());
cartRoutes.use("/cart/*", requireAuth());

cartRoutes.openapi(getCart, async (c) => c.json(await viewCart(c.get("db"), c.get("auth").user, c.get("now")), 200));

cartRoutes.openapi(addItem, async (c) =>
  c.json(await addToCart(c.get("db"), c.get("auth").user, c.req.valid("json"), c.get("now")), 200),
);

cartRoutes.openapi(setItem, async (c) =>
  c.json(
    await setCartItemQuantity(
      c.get("db"),
      c.get("auth").user,
      c.req.valid("param").dish_id,
      c.req.valid("json").quantity,
      c.get("now"),
    ),
    200,
  ),
);

cartRoutes.openapi(removeItem, async (c) =>
  c.json(
    await setCartItemQuantity(c.get("db"), c.get("auth").user, c.req.valid("param").dish_id, 0, c.get("now")),
    200,
  ),
);

cartRoutes.openapi(emptyCart, async (c) => c.json(await clearCart(c.get("db"), c.get("auth").user, c.get("now")), 200));
