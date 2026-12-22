import type { ResolvedModel } from "@/agent/model";
import { createApi } from "@/api/app";
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { seedCatalogue } from "@/db/seed";
import type { Target } from "./driver";

/**
 * The whole Twiggy API in this process, on a fresh in-memory database.
 *
 * The eval client still speaks HTTP: its fetch is wired to the Hono app's
 * `request`, so every call goes through the same routing, auth, validation
 * and streaming code a network request would. What is skipped is only the
 * socket. No server to start, no data left behind, and the real database is
 * never touched.
 */
export async function localTarget(options: { genieModel?: () => ResolvedModel } = {}): Promise<Target> {
  const handle = await createDb({ url: null, pgliteDir: "memory" });
  await runMigrations(handle);
  await seedCatalogue(handle.db);
  const app = createApi({ db: async () => handle.db, genieModel: options.genieModel });
  return {
    name: "local",
    baseUrl: "http://twiggy.local",
    fetch: async (url, init) => app.request(url, init),
    close: () => handle.close(),
  };
}
