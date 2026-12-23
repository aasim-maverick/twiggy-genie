import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { secureHeaders } from "hono/secure-headers";
import { badRequest } from "@/services/errors";
import { fetchClientDocument } from "@/services/security/client-document";
import { defaultWeather } from "@/services/suggestions";
import type { ApiDeps, ApiEnv } from "./context";
import { errorResponse, sameOriginForCookies, sessionCookieName } from "./http";
import { authRoutes } from "./routes/auth";
import { cartRoutes } from "./routes/cart";
import { catalogueRoutes } from "./routes/catalogue";
import { chatRoutes } from "./routes/chat";
import { evalRoutes } from "./routes/eval";
import { groupRoutes } from "./routes/groups";
import { meRoutes } from "./routes/me";
import { memoryRoutes } from "./routes/memory";
import { metaRoutes } from "./routes/meta";
import { oauthRoutes } from "./routes/oauth";
import { orderRoutes } from "./routes/orders";
import { voiceRoutes } from "./routes/voice";

/**
 * Builds the Twiggy Commerce API: a plain Hono app that speaks the Web
 * Request/Response standard. Next.js mounts it under /api, tests call
 * `app.request(...)` directly, and it could be served by any other runtime.
 *
 * Everything it needs arrives through `deps`, which is what makes it testable.
 */
export function createApi(deps: ApiDeps) {
  const app = new OpenAPIHono<ApiEnv>({
    // Every schema validation failure, on any route, comes out in our error shape.
    defaultHook: (result) => {
      if (!result.success) {
        const issues = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
        const first = issues[0];
        throw badRequest("VALIDATION_ERROR", first ? `${first.path || "body"}: ${first.message}` : "Invalid request.", {
          issues,
        });
      }
    },
  }).basePath("/api");

  app.onError((err, c) => errorResponse(c, err));
  app.notFound((c) =>
    c.json({ error: { code: "NOT_FOUND", message: `No route for ${c.req.method} ${c.req.path}` } }, 404),
  );

  app.use("*", async (c, next) => {
    c.set("db", await deps.db());
    c.set("now", deps.now?.() ?? new Date());
    c.set("clock", deps.now ?? (() => new Date()));
    c.set("sleep", deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
    c.set("weather", deps.weather ?? defaultWeather());
    c.set("transcriber", deps.transcriber);
    c.set("clientDocuments", deps.clientDocuments ?? ((url) => fetchClientDocument(url)));
    if (deps.genieModel) c.set("genieModel", deps.genieModel());
    await next();
  });
  app.use("*", secureHeaders({ xFrameOptions: "DENY", referrerPolicy: "no-referrer" }));
  app.use("*", sameOriginForCookies);

  app.route("/", metaRoutes);
  app.route("/", authRoutes);
  app.route("/", meRoutes);
  app.route("/", evalRoutes);
  app.route("/", catalogueRoutes);
  // Before the cart routes: POST /cart/reorder must not be taken for a cart item.
  app.route("/", memoryRoutes);
  app.route("/", cartRoutes);
  app.route("/", orderRoutes);
  app.route("/", chatRoutes);
  app.route("/", voiceRoutes);
  app.route("/", groupRoutes);
  app.route("/", oauthRoutes);

  app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
    description:
      "A personal access token (twg_pat_...) or an eval token (twg_eval_...). OAuth access tokens (twg_oat_...) are " +
      "accepted at /mcp only, never here.",
  });
  app.openAPIRegistry.registerComponent("securitySchemes", "cookieAuth", {
    type: "apiKey",
    in: "cookie",
    name: sessionCookieName(),
    description: "Browser session, set by /api/auth/login.",
  });

  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "Twiggy Commerce API",
      version: "0.7.0",
      description:
        "Restaurants, menus, carts and orders for Twiggy, the food delivery app behind Genie. " +
        "The same service layer powers the MCP server at /mcp.",
    },
    tags: [
      { name: "Auth", description: "Sign up, log in, log out." },
      { name: "Profile", description: "Address, diet, allergens and default budget." },
      { name: "Access tokens", description: "Bearer tokens for MCP clients." },
      { name: "Eval", description: "Test tokens for automated evaluation." },
      {
        name: "Catalogue",
        description: "Search restaurants and read menus. Results are filtered for the signed-in user.",
      },
      { name: "Cart", description: "One cart per user, one restaurant per cart. Guardrails are enforced here." },
      { name: "Orders", description: "Preview, confirm, place, track and cancel." },
      {
        name: "Genie",
        description: "Twiggy's own chat agent. It orders through the same MCP tools as any other assistant.",
      },
      {
        name: "OAuth",
        description:
          "OAuth 2.1 for MCP clients: discovery at /.well-known/oauth-authorization-server, registration, PKCE, " +
          "rotating refresh tokens, and the user's list of connected apps.",
      },
      { name: "Meta" },
    ],
  });

  // Interactive API reference.
  app.get("/docs", Scalar({ url: "/api/openapi.json", pageTitle: "Twiggy Commerce API" }));

  return app;
}

export type Api = ReturnType<typeof createApi>;
