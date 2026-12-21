import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { config } from "@/config";
import * as schema from "./schema";

/**
 * One database type for the whole app, whichever driver is underneath.
 * Services take a `Db` argument, so tests hand them an in-memory database and
 * production hands them a pooled Postgres connection, with no code changes.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  driver: "pglite" | "postgres";
  close: () => Promise<void>;
}

export interface CreateDbOptions {
  /** Postgres URL. Overrides DATABASE_URL. */
  url?: string | null;
  /** PGlite data directory, or "memory". Used only when there is no URL. */
  pgliteDir?: string;
}

/**
 * Opens a database connection. No migrations, no seeding: see `bootstrap.ts`.
 *
 * Two drivers, one SQL dialect:
 *  - hosted Postgres (Neon, Supabase, anything) through node-postgres;
 *  - PGlite, real Postgres compiled to WebAssembly, running inside this process.
 * PGlite is why `pnpm dev` and `pnpm test` need no Docker and no setup, while
 * still exercising the same enums, arrays and transactions as production.
 */
export async function createDb(options: CreateDbOptions = {}): Promise<DbHandle> {
  const url = options.url === undefined ? config.databaseUrl() : options.url;

  if (url) {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pool = new Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 5) });
    return {
      db: drizzle(pool, { schema }) as unknown as Db,
      driver: "postgres",
      close: () => pool.end(),
    };
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const dir = options.pgliteDir ?? config.pgliteDir();
  if (dir !== "memory") {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true });
  }
  const client = dir === "memory" ? new PGlite() : new PGlite(dir);
  await client.waitReady;
  return {
    db: drizzle(client, { schema }) as unknown as Db,
    driver: "pglite",
    close: () => client.close(),
  };
}

/** The handle a transaction callback receives. Queries work on it exactly as on `Db`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;
