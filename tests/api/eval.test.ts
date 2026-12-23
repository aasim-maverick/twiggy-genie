import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authTokens, carts, orderPreviews, orders, users } from "@/db/schema";
import { CITY_CENTRES } from "@/domain";
import { purgeStaleEvalUsers } from "@/services/auth";
import { createTestApi, evalSession, validSignup, type TestApi } from "../helpers/api";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(async () => {
  await api.close();
});

const mint = (json: unknown) => api.call("POST", "/api/eval/token", { json });
const whoami = async (token: string) => (await (await api.call("GET", "/api/me", { bearer: token })).json()).user;

describe("POST /api/eval/token (the organisers' contract)", () => {
  it('returns exactly {"token": "..."} with HTTP 200', async () => {
    const res = await mint({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["token"]);
    expect(body.token).toMatch(/^twg_eval_[\w-]{43}$/);
  });

  it("creates a user with exactly that profile, placed at the city centre", async () => {
    const { token } = await (await mint({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 })).json();
    expect(await whoami(token)).toMatchObject({
      email: null,
      diet: "veg",
      allergens: ["peanut"],
      default_budget: 500,
      is_eval: true,
      address: { city: "Bengaluru", ...CITY_CENTRES.Bengaluru },
    });
  });

  it.each(["veg", "jain", "eggetarian", "nonveg"])("accepts diet %s", async (diet) => {
    const { token } = await (await mint({ diet, allergens: [], city: "Pune", budget: 400 })).json();
    expect((await whoami(token)).diet).toBe(diet);
  });

  it("gives every call a fresh, separate user", async () => {
    const profile = { diet: "nonveg", allergens: [], city: "Delhi", budget: 300 };
    const a = await (await mint(profile)).json();
    const b = await (await mint(profile)).json();
    expect(a.token).not.toBe(b.token);
    const [ua, ub] = [await whoami(a.token), await whoami(b.token)];
    expect(ua.id).not.toBe(ub.id);

    // Changing one does not touch the other.
    await api.call("PATCH", "/api/me", { bearer: a.token, json: { diet: "jain" } });
    expect((await whoami(a.token)).diet).toBe("jain");
    expect((await whoami(b.token)).diet).toBe("nonveg");
  });

  it("keeps all seven dataset allergens as given", async () => {
    const all = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"];
    const { token } = await (await mint({ diet: "nonveg", allergens: all, city: "Chennai" })).json();
    expect((await whoami(token)).allergens).toEqual(all);
  });
});

describe("POST /api/eval/token is forgiving about form, strict about safety", () => {
  it("works without a Content-Type header", async () => {
    const res = await api.call("POST", "/api/eval/token", {
      body: JSON.stringify({ diet: "jain", allergens: ["gluten"], city: "Delhi", budget: 500 }),
    });
    expect(res.status).toBe(200);
    expect((await whoami((await res.json()).token)).diet).toBe("jain");
  });

  it("works with an empty body (no restrictions, no address)", async () => {
    const res = await api.call("POST", "/api/eval/token");
    expect(res.status).toBe(200);
    expect(await whoami((await res.json()).token)).toMatchObject({
      diet: "nonveg",
      allergens: [],
      default_budget: null,
      address: null,
    });
  });

  it("maps spellings: Bangalore, non-veg, peanuts, tree nuts", async () => {
    const { token } = await (
      await mint({ diet: "Non-Veg", allergens: ["Peanuts", "tree nuts"], city: "bangalore", budget: "450" })
    ).json();
    expect(await whoami(token)).toMatchObject({
      diet: "nonveg",
      allergens: ["peanut", "tree_nut"],
      default_budget: 450,
      address: { city: "Bengaluru" },
    });
  });

  it("accepts a profile nested under 'profile' and ignores extra fields", async () => {
    const { token } = await (
      await mint({ profile: { diet: "veg", allergens: ["soy"], city: "Hyderabad" }, run_id: 42 })
    ).json();
    expect(await whoami(token)).toMatchObject({ diet: "veg", allergens: ["soy"], address: { city: "Hyderabad" } });
  });

  it("keeps an allergen it cannot check instead of dropping it", async () => {
    const { token } = await (await mint({ diet: "veg", allergens: ["peanut", "sesame"], city: "Pune" })).json();
    expect(await whoami(token)).toMatchObject({ allergens: ["peanut"], allergen_notes: ["sesame"] });
  });

  it("still issues a token for a city we do not serve, with no address", async () => {
    const res = await mint({ diet: "veg", allergens: [], city: "Kolkata", budget: 500 });
    expect(res.status).toBe(200);
    expect((await whoami((await res.json()).token)).address).toBeNull();
  });

  it("refuses to guess an unrecognised diet", async () => {
    const res = await mint({ diet: "carnivore", allergens: [], city: "Pune" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_DIET");
  });

  it("rejects a body that is not a JSON object, and creates nobody", async () => {
    const [before] = await api.t.db.select({ n: count() }).from(users).where(eq(users.isEval, true));
    expect((await api.call("POST", "/api/eval/token", { body: "{not json" })).status).toBe(400);
    expect((await mint([1, 2, 3])).status).toBe(400);
    const [after] = await api.t.db.select({ n: count() }).from(users).where(eq(users.isEval, true));
    expect(after!.n).toBe(before!.n);
  });

  it("allows browser-based tools from any origin (CORS), without exposing cookies", async () => {
    const res = await api.call("POST", "/api/eval/token", {
      json: { diet: "veg", allergens: [], city: "Pune" },
      headers: { origin: "http://localhost:6274" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("eval tokens cannot manage access tokens", async () => {
    const { token } = await (await mint({ diet: "veg", allergens: [], city: "Pune" })).json();
    expect((await api.call("POST", "/api/me/tokens", { bearer: token, json: {} })).status).toBe(401);
  });
});

describe("eval users do not pile up forever", () => {
  it("purges eval users whose token has expired, with everything they own, and nobody else", async () => {
    const start = api.clock.now;
    const old = await evalSession(api, { city: "Bengaluru" });
    await old.post("/api/cart/items", { dish_id: "D0001" });
    const preview = await (await old.post("/api/orders/preview")).json();
    await old.post("/api/orders", { confirmation_id: preview.confirmation_id });
    await old.post("/api/cart/items", { dish_id: "D0002" });
    const oldId = (await (await old.get("/api/me")).json()).user.id;

    const signup = await api.call("POST", "/api/auth/signup", { json: validSignup({ email: "keeper@example.com" }) });
    const realId = (await signup.json()).user.id;

    api.clock.now = new Date(start.getTime() + 31 * 24 * 3600 * 1000);
    const recent = await evalSession(api, { city: "Pune" });
    const recentId = (await (await recent.get("/api/me")).json()).user.id;

    const removed = await purgeStaleEvalUsers(api.t.db, api.clock.now);
    expect(removed).toBeGreaterThanOrEqual(1);

    const left = (await api.t.db.select({ id: users.id }).from(users)).map((u) => u.id);
    expect(left).not.toContain(oldId);
    expect(left).toContain(realId); // a real account is never purged, however old
    expect(left).toContain(recentId);
    for (const table of [orders, carts, orderPreviews, authTokens]) {
      const rows = await api.t.db.select().from(table).where(eq(table.userId, oldId));
      expect(rows).toHaveLength(0);
    }
    api.clock.now = start;
  });
});

describe("meta", () => {
  it("reports health with the catalogue loaded", async () => {
    const res = await api.call("GET", "/api/health");
    expect(await res.json()).toMatchObject({ status: "ok", restaurants: 120, dishes: 3000 });
  });

  it("lists cities with their areas, diets and allergens", async () => {
    const body = await (await api.call("GET", "/api/meta/options")).json();
    expect(body.cities).toHaveLength(6);
    expect(body.cities[0]).toMatchObject({ name: "Bengaluru" });
    expect(body.cities[0].areas).toContain("Koramangala");
    expect(body.diets).toEqual(["veg", "jain", "eggetarian", "nonveg"]);
    expect(body.allergens).toHaveLength(7);
  });

  it("publishes an OpenAPI document covering every route", async () => {
    const doc = await (await api.call("GET", "/api/openapi.json")).json();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths).sort()).toEqual([
      "/api/auth/guest",
      "/api/auth/login",
      "/api/auth/logout",
      "/api/auth/signup",
      "/api/cart",
      "/api/cart/items",
      "/api/cart/items/{dish_id}",
      "/api/cart/reorder",
      "/api/chat",
      "/api/chats",
      "/api/chats/{id}",
      "/api/eval/token",
      "/api/groups",
      "/api/groups/{code}",
      "/api/groups/{code}/close",
      "/api/groups/{code}/events",
      "/api/groups/{code}/invite",
      "/api/groups/{code}/items",
      "/api/groups/{code}/items/{dish_id}",
      "/api/groups/{code}/join",
      "/api/groups/{code}/order",
      "/api/groups/{code}/preview",
      "/api/health",
      "/api/me",
      "/api/me/connections",
      "/api/me/connections/{id}",
      "/api/me/preferences",
      "/api/me/preferences/notes",
      "/api/me/preferences/notes/{id}",
      "/api/me/tokens",
      "/api/me/tokens/{id}",
      "/api/meta/options",
      "/api/oauth/authorize/decision",
      "/api/oauth/authorize/request",
      "/api/oauth/register",
      "/api/oauth/revoke",
      "/api/oauth/token",
      "/api/orders",
      "/api/orders/preview",
      "/api/orders/{id}",
      "/api/orders/{id}/cancel",
      "/api/orders/{id}/events",
      "/api/orders/{id}/tracking",
      "/api/restaurants",
      "/api/restaurants/{id}/menu",
      "/api/suggestions",
      "/api/voice/transcribe",
    ]);
    expect(doc.components.securitySchemes).toHaveProperty("bearerAuth");
  });

  it("answers unknown routes and errors in one JSON shape", async () => {
    const res = await api.call("GET", "/api/nope");
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("NOT_FOUND");
  });
});
