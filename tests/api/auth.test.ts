import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authTokens, users } from "@/db/schema";
import { LOCALITIES } from "@/domain";
import { createTestApi, sessionCookieFrom, validSignup, type TestApi } from "../helpers/api";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(async () => {
  await api.close();
});

let caller = 0;
/** Signs up from a new IP each time, so the per-IP signup limit is not what these tests measure. */
async function signUp(over: Record<string, unknown> = {}) {
  const res = await api.call("POST", "/api/auth/signup", {
    json: validSignup(over),
    headers: { "x-forwarded-for": `172.16.${Math.floor(caller / 250)}.${(caller++ % 250) + 1}` },
  });
  expect(res.status).toBe(201);
  return { cookie: sessionCookieFrom(res), user: (await res.json()).user };
}

describe("signup", () => {
  it("creates the user with a full profile and signs them in", async () => {
    const res = await api.call("POST", "/api/auth/signup", { json: validSignup() });
    expect(res.status).toBe(201);

    const { user } = await res.json();
    expect(user).toMatchObject({
      email: "asha@example.com",
      name: "Asha",
      diet: "veg",
      allergens: ["peanut"],
      default_budget: 500,
      is_eval: false,
      address: {
        city: "Bengaluru",
        area: "Koramangala",
        line: "Flat 12, 5th Cross",
        ...LOCALITIES.Bengaluru.Koramangala,
      },
    });
    expect(user.id).toMatch(/^usr_/);

    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/twiggy_session=twg_sess_/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//);
  });

  it("never returns or stores the password", async () => {
    const res = await api.call("POST", "/api/auth/signup", { json: validSignup({ email: "p@example.com" }) });
    const text = await res.text();
    expect(text).not.toContain("correct horse battery");
    expect(text).not.toMatch(/password/i);

    const [row] = await api.t.db.select().from(users).where(eq(users.email, "p@example.com"));
    expect(row!.passwordHash).toMatch(/^scrypt\$/);
    expect(row!.passwordHash).not.toContain("correct horse battery");
  });

  it("stores the session token only as a hash", async () => {
    const { cookie, user } = await signUp({ email: "hash@example.com" });
    const raw = cookie.split("=")[1]!;
    const rows = await api.t.db.select().from(authTokens).where(eq(authTokens.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).not.toBe(raw);
    expect(JSON.stringify(rows)).not.toContain(raw);
  });

  it("treats emails case-insensitively and refuses duplicates", async () => {
    const res = await api.call("POST", "/api/auth/signup", { json: validSignup({ email: "  ASHA@Example.com " }) });
    // surrounding spaces make it an invalid email for the schema; without them it is a duplicate
    expect([400, 409]).toContain(res.status);
    const dup = await api.call("POST", "/api/auth/signup", { json: validSignup({ email: "ASHA@Example.com" }) });
    expect(dup.status).toBe(409);
    expect((await dup.json()).error.code).toBe("EMAIL_TAKEN");
  });

  it.each([
    ["short password", { password: "short" }, "VALIDATION_ERROR"],
    ["password equal to email", { email: "same@example.com", password: "same@example.com" }, "WEAK_PASSWORD"],
    ["bad email", { email: "not-an-email" }, "VALIDATION_ERROR"],
    ["unknown diet", { email: "d@example.com", diet: "keto" }, "INVALID_DIET"],
    ["unserved city", { email: "c@example.com", address: { city: "Kolkata" } }, "UNSUPPORTED_CITY"],
    ["missing address", { email: "a@example.com", address: undefined }, "VALIDATION_ERROR"],
    ["missing diet", { email: "m@example.com", diet: undefined }, "VALIDATION_ERROR"],
    ["silly budget", { email: "b@example.com", default_budget: 10_000_000 }, "INVALID_BUDGET"],
  ])("rejects %s", async (_name, over, code) => {
    const res = await api.call("POST", "/api/auth/signup", { json: validSignup(over) });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(code);
  });

  it("maps everyday allergen words and keeps the ones it cannot check", async () => {
    const { user } = await signUp({ email: "al@example.com", allergens: ["Milk", "prawns", "mustard"] });
    expect(user.allergens).toEqual(["dairy", "shellfish"]);
    expect(user.allergen_notes).toEqual(["mustard"]);
  });

  it("requires a JSON content type (which a cross-site HTML form cannot send)", async () => {
    const res = await api.call("POST", "/api/auth/signup", {
      body: JSON.stringify(validSignup({ email: "x@example.com" })),
    });
    expect(res.status).toBe(415);
    expect((await res.json()).error.code).toBe("UNSUPPORTED_MEDIA_TYPE");

    const broken = await api.call("POST", "/api/auth/login", {
      body: "{not json",
      headers: { "content-type": "application/json" },
    });
    expect(broken.status).toBe(400);
    expect((await broken.json()).error.code).toBe("BAD_REQUEST");
  });
});

describe("guest pass", () => {
  const guest = (json: Record<string, unknown>, ip = "172.20.0.1") =>
    api.call("POST", "/api/auth/guest", { json, headers: { "x-forwarded-for": ip } });

  it("creates an isolated user with the chosen profile and a browser session", async () => {
    const res = await guest({ diet: "jain", allergens: ["peanuts"], default_budget: 400, address: { city: "Pune" } });
    expect(res.status).toBe(201);
    const { user } = await res.json();
    expect(user).toMatchObject({
      email: null,
      name: "Guest",
      diet: "jain",
      allergens: ["peanut"],
      default_budget: 400,
      is_eval: true,
    });
    expect(user.address.city).toBe("Pune");

    const cookie = sessionCookieFrom(res);
    const me = await api.call("GET", "/api/me", { cookie });
    expect((await me.json()).user.id).toBe(user.id);

    // Two guests never share anything.
    const other = await guest({ diet: "veg", address: { city: "Pune" } });
    expect((await other.json()).user.id).not.toBe(user.id);
  });

  it("is strict about the profile: a guest picks from a form", async () => {
    expect((await guest({ address: { city: "Pune" } })).status).toBe(400);
    expect((await guest({ diet: "veg" })).status).toBe(400);
    expect((await guest({ diet: "fruitarian", address: { city: "Pune" } })).status).toBe(400);
    expect((await guest({ diet: "veg", address: { city: "Atlantis" } })).status).toBe(400);
  });

  it("issues a session cookie, not a bearer token", async () => {
    const res = await guest({ diet: "veg", address: { city: "Delhi" } });
    const cookie = sessionCookieFrom(res);
    const token = cookie.split("=")[1]!;
    expect(token).toMatch(/^twg_sess_/);
    expect((await api.call("GET", "/api/me", { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });
});

describe("login and logout", () => {
  it("logs in with the right password", async () => {
    await signUp({ email: "login@example.com" });
    const res = await api.call("POST", "/api/auth/login", {
      json: { email: "Login@Example.com", password: "correct horse battery" },
    });
    expect(res.status).toBe(200);
    const me = await api.call("GET", "/api/me", { cookie: sessionCookieFrom(res) });
    expect((await me.json()).user.email).toBe("login@example.com");
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const wrong = await api.call("POST", "/api/auth/login", {
      json: { email: "login@example.com", password: "wrong password!" },
    });
    const unknown = await api.call("POST", "/api/auth/login", {
      json: { email: "nobody@example.com", password: "wrong password!" },
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.json()).toEqual(await unknown.json());
  });

  it("logout revokes the session on the server, not just the cookie", async () => {
    const { cookie } = await signUp({ email: "out@example.com" });
    expect((await api.call("GET", "/api/me", { cookie })).status).toBe(200);

    const out = await api.call("POST", "/api/auth/logout", { cookie });
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toMatch(/twiggy_session=;/);

    // Replaying the old cookie value must fail.
    expect((await api.call("GET", "/api/me", { cookie })).status).toBe(401);
  });

  it("expires sessions after 30 days", async () => {
    const { cookie } = await signUp({ email: "exp@example.com" });
    const start = api.clock.now;
    api.clock.now = new Date(start.getTime() + 29 * 24 * 3600 * 1000);
    expect((await api.call("GET", "/api/me", { cookie })).status).toBe(200);
    api.clock.now = new Date(start.getTime() + 31 * 24 * 3600 * 1000);
    expect((await api.call("GET", "/api/me", { cookie })).status).toBe(401);
    api.clock.now = start;
  });

  it("rate-limits repeated login attempts on one account", async () => {
    await signUp({ email: "brute@example.com" });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await api.call("POST", "/api/auth/login", {
        json: { email: "brute@example.com", password: `guess number ${i}` },
        headers: { "x-forwarded-for": `10.0.0.${i}` }, // a different IP each time
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });
});

describe("signup rate limit", () => {
  it("stops one address from creating accounts endlessly", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) {
      const res = await api.call("POST", "/api/auth/signup", {
        json: validSignup({ email: `flood${i}@example.com`, diet: "not-a-diet" }), // fails fast, still counted
        headers: { "x-forwarded-for": "203.0.113.9" },
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 400)).toBe(true);
    expect(statuses.slice(20)).toEqual([429, 429]);
  });
});

describe("authentication boundaries", () => {
  it("rejects requests with no credentials", async () => {
    const res = await api.call("GET", "/api/me");
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
  });

  it("rejects garbage and tampered tokens", async () => {
    expect((await api.call("GET", "/api/me", { bearer: "garbage" })).status).toBe(401);
    expect((await api.call("GET", "/api/me", { bearer: "twg_pat_" + "A".repeat(43) })).status).toBe(401);
    expect((await api.call("GET", "/api/me", { cookie: "twiggy_session=twg_sess_" + "B".repeat(43) })).status).toBe(
      401,
    );
  });

  it("does not accept a session token as a bearer token, or a bearer token as a cookie", async () => {
    const { cookie } = await signUp({ email: "swap@example.com" });
    const sessionValue = cookie.split("=")[1]!;
    expect((await api.call("GET", "/api/me", { bearer: sessionValue })).status).toBe(401);

    const created = await api.call("POST", "/api/me/tokens", { cookie, json: { name: "cli" } });
    const { token } = await created.json();
    expect((await api.call("GET", "/api/me", { cookie: `twiggy_session=${token}` })).status).toBe(401);
    expect((await api.call("GET", "/api/me", { bearer: token })).status).toBe(200);
  });

  it("blocks cookie-authenticated writes coming from another origin", async () => {
    const { cookie } = await signUp({ email: "csrf@example.com" });
    const foreign = await api.call("PATCH", "/api/me", {
      cookie,
      json: { name: "Hacked" },
      headers: { origin: "https://evil.example" },
    });
    expect(foreign.status).toBe(403);
    expect((await foreign.json()).error.code).toBe("CROSS_ORIGIN_BLOCKED");

    const own = await api.call("PATCH", "/api/me", {
      cookie,
      json: { name: "Still Me" },
      headers: { origin: "http://twiggy.test" },
    });
    expect(own.status).toBe(200);
  });
});

describe("profile", () => {
  it("updates only the fields that were sent", async () => {
    const { cookie } = await signUp({ email: "prof@example.com" });
    const res = await api.call("PATCH", "/api/me", { cookie, json: { diet: "Jain", default_budget: 800 } });
    expect(res.status).toBe(200);
    const { user } = await res.json();
    expect(user).toMatchObject({ diet: "jain", default_budget: 800, name: "Asha", allergens: ["peanut"] });
    expect(user.address.city).toBe("Bengaluru");
  });

  it("moves the delivery point when the address changes", async () => {
    const { cookie } = await signUp({ email: "move@example.com" });
    const res = await api.call("PATCH", "/api/me", { cookie, json: { address: { city: "Pune", area: "Baner" } } });
    const { user } = await res.json();
    expect(user.address).toMatchObject({ city: "Pune", area: "Baner", ...LOCALITIES.Pune.Baner, line: null });
  });

  it("clears the budget with null and rejects invalid changes without applying them", async () => {
    const { cookie } = await signUp({ email: "clr@example.com" });
    const cleared = await api.call("PATCH", "/api/me", { cookie, json: { default_budget: null } });
    expect((await cleared.json()).user.default_budget).toBeNull();

    const bad = await api.call("PATCH", "/api/me", { cookie, json: { diet: "carnivore", name: "Changed" } });
    expect(bad.status).toBe(400);
    const me = await api.call("GET", "/api/me", { cookie });
    expect((await me.json()).user).toMatchObject({ diet: "veg", name: "Asha" });
  });

  it("keeps users apart: each session sees only its own profile", async () => {
    const a = await signUp({ email: "iso-a@example.com", name: "A" });
    const b = await signUp({ email: "iso-b@example.com", name: "B", diet: "nonveg" });
    await api.call("PATCH", "/api/me", { cookie: a.cookie, json: { name: "A2" } });
    expect((await (await api.call("GET", "/api/me", { cookie: a.cookie })).json()).user).toMatchObject({
      name: "A2",
      diet: "veg",
    });
    expect((await (await api.call("GET", "/api/me", { cookie: b.cookie })).json()).user).toMatchObject({
      name: "B",
      diet: "nonveg",
    });
  });
});

describe("access tokens", () => {
  it("shows the secret once, lists only hints, and revokes", async () => {
    const { cookie } = await signUp({ email: "tok@example.com" });

    const created = await api.call("POST", "/api/me/tokens", { cookie, json: { name: "Claude Desktop" } });
    expect(created.status).toBe(201);
    const { token, details } = await created.json();
    expect(token).toMatch(/^twg_pat_/);
    expect(details).toMatchObject({ name: "Claude Desktop", hint: token.slice(-4), last_used_at: null });

    const listed = await api.call("GET", "/api/me/tokens", { cookie });
    const text = await listed.text();
    expect(text).not.toContain(token);
    expect(JSON.parse(text).tokens).toHaveLength(1);

    expect((await api.call("GET", "/api/me", { bearer: token })).status).toBe(200);
    expect((await api.call("DELETE", `/api/me/tokens/${details.id}`, { cookie })).status).toBe(204);
    expect((await api.call("GET", "/api/me", { bearer: token })).status).toBe(401);
    expect((await (await api.call("GET", "/api/me/tokens", { cookie })).json()).tokens).toHaveLength(0);
  });

  it("cannot be used to manage tokens (a leaked token must not mint more)", async () => {
    const { cookie } = await signUp({ email: "mint@example.com" });
    const { token } = await (await api.call("POST", "/api/me/tokens", { cookie, json: {} })).json();
    expect((await api.call("GET", "/api/me/tokens", { bearer: token })).status).toBe(401);
    expect((await api.call("POST", "/api/me/tokens", { bearer: token, json: {} })).status).toBe(401);
  });

  it("cannot revoke someone else's token", async () => {
    const a = await signUp({ email: "own-a@example.com" });
    const b = await signUp({ email: "own-b@example.com" });
    const { token, details } = await (await api.call("POST", "/api/me/tokens", { cookie: a.cookie, json: {} })).json();

    const res = await api.call("DELETE", `/api/me/tokens/${details.id}`, { cookie: b.cookie });
    expect(res.status).toBe(404);
    expect((await api.call("GET", "/api/me", { bearer: token })).status).toBe(200);
  });

  it("honours an expiry", async () => {
    const { cookie } = await signUp({ email: "ttl@example.com" });
    const { token } = await (await api.call("POST", "/api/me/tokens", { cookie, json: { expires_in_days: 1 } })).json();
    const start = api.clock.now;
    api.clock.now = new Date(start.getTime() + 2 * 24 * 3600 * 1000);
    expect((await api.call("GET", "/api/me", { bearer: token })).status).toBe(401);
    api.clock.now = start;
  });
});
