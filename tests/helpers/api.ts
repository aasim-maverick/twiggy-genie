import { createApi } from "@/api/app";
import { createTestDb, type TestDb } from "./db";

export interface TestApi {
  t: TestDb;
  /** Mutable clock: tests move time forward by assigning `clock.now`. */
  clock: { now: Date };
  call: (method: string, path: string, opts?: CallOptions) => Promise<Response>;
  close: () => Promise<void>;
}

export interface CallOptions {
  json?: unknown;
  body?: string;
  cookie?: string;
  bearer?: string;
  headers?: Record<string, string>;
}

/** The real API on a fresh in-memory database. Requests go through `app.request`, no network. */
export async function createTestApi(): Promise<TestApi> {
  const t = await createTestDb();
  const clock = { now: new Date("2026-12-21T12:00:00Z") };
  const app = createApi({ db: async () => t.db, now: () => clock.now });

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

  return { t, clock, call, close: () => t.close() };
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
