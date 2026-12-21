import { count } from "drizzle-orm";
import { createDb, type Db, type DbHandle } from "./client";
import { runMigrations } from "./migrate";
import { restaurants } from "./schema";
import { seedCatalogue } from "./seed";

/**
 * The process-wide database, created on first use.
 *
 * Embedded PGlite prepares itself: it migrates and, if the catalogue is empty,
 * seeds it, so a fresh clone works with `pnpm dev` and nothing else.
 * Hosted Postgres is prepared once at deploy time (`pnpm db:migrate`,
 * `pnpm db:seed`), never on a request, so cold starts stay fast.
 *
 * The promise is parked on `globalThis` because Next.js re-evaluates modules
 * on hot reload; without that, every edit would open another connection.
 */
const globalForDb = globalThis as typeof globalThis & { __twiggyDb?: Promise<DbHandle> };

async function open(): Promise<DbHandle> {
  const handle = await createDb();
  if (handle.driver === "pglite") {
    await runMigrations(handle);
    const [row] = await handle.db.select({ n: count() }).from(restaurants);
    if (!row || row.n === 0) await seedCatalogue(handle.db);
  }
  return handle;
}

export function getDbHandle(): Promise<DbHandle> {
  if (!globalForDb.__twiggyDb) {
    globalForDb.__twiggyDb = open().catch((err) => {
      globalForDb.__twiggyDb = undefined; // let the next request retry
      throw err;
    });
  }
  return globalForDb.__twiggyDb;
}

export async function getDb(): Promise<Db> {
  return (await getDbHandle()).db;
}
