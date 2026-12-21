import { OpenAPIHono, z } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { createEvalUser, type EvalProfile } from "@/services/auth";
import { badRequest } from "@/services/errors";
import { enforceRateLimit, RATE_LIMITS } from "@/services/rate-limit";
import type { ApiEnv } from "../context";
import { clientIp } from "../http";
import { errorJson, EvalProfileSchema } from "../schemas";

/**
 * POST /api/eval/token: the organisers' contract.
 *
 * Body:     {"diet": "veg"|"jain"|"eggetarian"|"nonveg", "allergens": [...], "city": "...", "budget": 500}
 * Response: {"token": "..."}   (HTTP 200) usable as the MCP bearer token.
 *
 * The body is parsed by hand instead of by the schema validator on purpose:
 * the validator answers 415 when Content-Type is missing, and an automated
 * harness must not fail a whole test run over a header. So this route accepts
 * JSON with any Content-Type, tolerates extra fields, and maps spellings.
 */
export const evalRoutes = new OpenAPIHono<ApiEnv>();

// Public by design, sends no cookies: any origin may call it (e.g. a browser-based MCP inspector).
evalRoutes.use("/eval/*", cors({ origin: "*", allowMethods: ["POST", "OPTIONS"], allowHeaders: ["Content-Type"] }));

evalRoutes.openAPIRegistry.registerPath({
  method: "post",
  path: "/eval/token",
  tags: ["Eval"],
  summary: "Mint a test token for a fresh user",
  description:
    "Creates a brand-new, isolated user with the given profile and returns a bearer token for the MCP endpoint. " +
    "No authentication needed. Every call creates a different user, so tests never share a cart.",
  request: { body: { content: { "application/json": { schema: EvalProfileSchema } } } },
  responses: {
    200: {
      description: "A bearer token for /mcp.",
      content: { "application/json": { schema: z.object({ token: z.string().openapi({ example: "twg_eval_..." }) }) } },
    },
    400: errorJson("Body is not a JSON object, or the diet is not recognised."),
    429: errorJson("Too many tokens requested."),
  },
});

evalRoutes.post("/eval/token", async (c) => {
  const db = c.get("db");
  const now = c.get("now");
  await enforceRateLimit(db, `eval:ip:${clientIp(c)}`, RATE_LIMITS.evalTokenPerIp, now);

  const text = await c.req.text();
  let body: unknown = {};
  if (text.trim() !== "") {
    try {
      body = JSON.parse(text);
    } catch {
      throw badRequest("INVALID_JSON", "The request body must be JSON.");
    }
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw badRequest("INVALID_JSON", "The request body must be a JSON object.");
  }
  // Some harnesses nest the profile: accept {"profile": {...}} as well.
  const outer = body as Record<string, unknown>;
  const profile = (
    typeof outer.profile === "object" && outer.profile !== null && !Array.isArray(outer.profile) ? outer.profile : outer
  ) as EvalProfile;

  const { token } = await createEvalUser(db, profile, now);
  return c.json({ token }, 200);
});
