import type { ResolvedModel } from "@/agent/model";
import { createApi } from "@/api/app";
import type { ClientDocumentFetcher } from "@/services/security/client-document";
import type { WeatherProvider } from "@/services/suggestions";
import type { Transcriber } from "@/services/transcribe";
import { createTestDb, type TestDb } from "./db";

export interface TestApi {
  t: TestDb;
  /** Mutable clock: tests move time forward by assigning `clock.now`. */
  clock: { now: Date };
  call: (method: string, path: string, opts?: CallOptions) => Promise<Response>;
  /** The API as a plain fetch function, for clients that bring their own requests. */
  fetch: (request: Request) => Promise<Response>;
  close: () => Promise<void>;
  /** The weather this API was built with, so the MCP helper can serve the same. */
  weather?: WeatherProvider;
}

export interface CallOptions {
  json?: unknown;
  body?: string;
  cookie?: string;
  bearer?: string;
  headers?: Record<string, string>;
}

/** The real API on a fresh in-memory database. Requests go through `app.request`, no network. */
export async function createTestApi(
  options: {
    genieModel?: () => ResolvedModel;
    sleep?: (ms: number, clock: { now: Date }) => Promise<unknown>;
    weather?: WeatherProvider;
    transcriber?: Transcriber;
    clientDocuments?: ClientDocumentFetcher;
  } = {},
): Promise<TestApi> {
  const t = await createTestDb();
  const clock = { now: new Date("2026-12-21T12:00:00Z") };
  const app = createApi({
    db: async () => t.db,
    now: () => clock.now,
    genieModel: options.genieModel,
    sleep: options.sleep ? (ms) => options.sleep!(ms, clock) : undefined,
    weather: options.weather,
    transcriber: options.transcriber,
    clientDocuments: options.clientDocuments,
  });

  const call: TestApi["call"] = (method, path, opts = {}) => {
    const headers: Record<string, string> = { ...opts.headers };
    let body: string | undefined = opts.body;
    if (opts.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.json);
    }
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
    return Promise.resolve(app.request(`http://twiggy.test${path}`, { method, headers, body }));
  };

  const fetch: TestApi["fetch"] = (request) => Promise.resolve(app.request(request));
  return { t, clock, call, fetch, close: () => t.close(), weather: options.weather };
}

/** Pulls "name=value" for the session cookie out of a Set-Cookie header. */
export function sessionCookieFrom(res: Response): string {
  const header = res.headers.get("set-cookie") ?? "";
  const m = /(twiggy_session=[^;]+)/.exec(header);
  if (!m) throw new Error(`No session cookie in: ${header}`);
  return m[1]!;
}

export const validSignup = (over: Record<string, unknown> = {}) => ({
  email: "asha@example.com",
  password: "correct horse battery",
  name: "Asha",
  diet: "veg",
  allergens: ["peanut"],
  default_budget: 500,
  address: { city: "Bengaluru", area: "Koramangala", line: "Flat 12, 5th Cross" },
  ...over,
});

export interface Session {
  token: string;
  get: (path: string) => Promise<Response>;
  post: (path: string, json?: unknown) => Promise<Response>;
  patch: (path: string, json?: unknown) => Promise<Response>;
  del: (path: string) => Promise<Response>;
}

/** Mints an eval user (the organisers' way in) and returns helpers that act as that user. */
export async function evalSession(
  api: TestApi,
  profile: { diet?: string; allergens?: string[]; city?: string; budget?: number } = {},
): Promise<Session> {
  const res = await api.call("POST", "/api/eval/token", {
    json: { diet: "nonveg", allergens: [], city: "Bengaluru", ...profile },
  });
  const { token } = (await res.json()) as { token: string };
  return {
    token,
    get: (path) => api.call("GET", path, { bearer: token }),
    post: (path, json = {}) => api.call("POST", path, { bearer: token, json }),
    patch: (path, json = {}) => api.call("PATCH", path, { bearer: token, json }),
    del: (path) => api.call("DELETE", path, { bearer: token }),
  };
}

/** Adds dishes, previews and places: the shortest honest path to an order. Returns the placed order. */
export async function placeOrderOf(
  session: Session,
  items: Array<[dishId: string, quantity?: number]>,
): Promise<{ order_id: string; total: number; status: string }> {
  await session.del("/api/cart");
  for (const [dish_id, quantity = 1] of items) {
    const added = await session.post("/api/cart/items", { dish_id, quantity });
    if (!added.ok) throw new Error(`could not add ${dish_id}: ${await added.text()}`);
  }
  const preview = (await (await session.post("/api/orders/preview", {})).json()) as { confirmation_id: string };
  let res = await session.post("/api/orders", { confirmation_id: preview.confirmation_id });
  if (res.status === 409) {
    const body = (await res.json()) as { error: { details: { reconfirmation_code: string } } };
    res = await session.post("/api/orders", {
      confirmation_id: preview.confirmation_id,
      reconfirmation_code: body.error.details.reconfirmation_code,
    });
  }
  if (res.status !== 201) throw new Error(`could not place: ${await res.text()}`);
  return (await res.json()) as { order_id: string; total: number; status: string };
}
