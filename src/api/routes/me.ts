import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createApiToken, listApiTokens, revokeApiToken, toPublicToken } from "@/services/auth";
import { toPublicUser, updateProfile } from "@/services/profile";
import { enforceRateLimit, RATE_LIMITS } from "@/services/rate-limit";
import type { ApiEnv } from "../context";
import { requireAuth } from "../http";
import { CreateTokenSchema, errorJson, ProfileUpdateSchema, TokenInfoSchema, UserEnvelope } from "../schemas";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const anyAuth: Record<string, string[]>[] = [{ cookieAuth: [] }, { bearerAuth: [] }];
const sessionOnly: Record<string, string[]>[] = [{ cookieAuth: [] }];

const getMe = createRoute({
  method: "get",
  path: "/me",
  tags: ["Profile"],
  summary: "Get my profile",
  security: anyAuth,
  responses: {
    200: { description: "The signed-in user.", content: json(UserEnvelope) },
    401: errorJson("Not signed in."),
  },
});

const patchMe = createRoute({
  method: "patch",
  path: "/me",
  tags: ["Profile"],
  summary: "Update my profile",
  description: "Send only the fields to change. `null` clears default_budget or address.",
  security: anyAuth,
  request: { body: { content: json(ProfileUpdateSchema), required: true } },
  responses: {
    200: { description: "The updated user.", content: json(UserEnvelope) },
    400: errorJson("Invalid input."),
    401: errorJson("Not signed in."),
  },
});

const listTokens = createRoute({
  method: "get",
  path: "/me/tokens",
  tags: ["Access tokens"],
  summary: "List my access tokens",
  description: "Secrets are never shown again; only a four-character hint.",
  security: sessionOnly,
  responses: {
    200: { description: "Active tokens.", content: json(z.object({ tokens: z.array(TokenInfoSchema) })) },
    401: errorJson("Not signed in."),
  },
});

const createToken = createRoute({
  method: "post",
  path: "/me/tokens",
  tags: ["Access tokens"],
  summary: "Create an access token for an MCP client",
  description:
    "Returns the secret exactly once. Use it as `Authorization: Bearer <token>` against /mcp. Send `{}` for defaults.",
  security: sessionOnly,
  request: { body: { content: json(CreateTokenSchema), required: true } },
  responses: {
    201: {
      description: "Token created.",
      content: json(z.object({ token: z.string().openapi({ example: "twg_pat_..." }), details: TokenInfoSchema })),
    },
    401: errorJson("Not signed in."),
    409: errorJson("Token limit reached."),
  },
});

const deleteToken = createRoute({
  method: "delete",
  path: "/me/tokens/{id}",
  tags: ["Access tokens"],
  summary: "Revoke an access token",
  security: sessionOnly,
  request: { params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) }) },
  responses: {
    204: { description: "Revoked." },
    401: errorJson("Not signed in."),
    404: errorJson("No such token."),
  },
});

export const meRoutes = new OpenAPIHono<ApiEnv>();

meRoutes.use("/me", requireAuth());
// Managing tokens needs a real browser session: a leaked access token must not be able to mint more.
meRoutes.use("/me/tokens", requireAuth(["session"]));
meRoutes.use("/me/tokens/*", requireAuth(["session"]));

meRoutes.openapi(getMe, (c) => c.json({ user: toPublicUser(c.get("auth").user) }, 200));

meRoutes.openapi(patchMe, async (c) => {
  const user = await updateProfile(c.get("db"), c.get("auth").user.id, c.req.valid("json"), c.get("now"));
  return c.json({ user: toPublicUser(user) }, 200);
});

meRoutes.openapi(listTokens, async (c) => {
  const rows = await listApiTokens(c.get("db"), c.get("auth").user.id, c.get("now"));
  return c.json({ tokens: rows.map(toPublicToken) }, 200);
});

meRoutes.openapi(createToken, async (c) => {
  const db = c.get("db");
  const userId = c.get("auth").user.id;
  await enforceRateLimit(db, `apitoken:user:${userId}`, RATE_LIMITS.apiTokenPerUser, c.get("now"));
  const issued = await createApiToken(db, userId, c.req.valid("json"), c.get("now"));
  return c.json({ token: issued.token, details: toPublicToken(issued.row) }, 201);
});

meRoutes.openapi(deleteToken, async (c) => {
  await revokeApiToken(c.get("db"), c.get("auth").user.id, c.req.valid("param").id, c.get("now"));
  return c.body(null, 204);
});
