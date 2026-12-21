import path from "node:path";

/**
 * Every environment variable the app reads, in one place.
 * Read lazily (functions, not constants) so tests can change env between cases.
 */
export const config = {
  /** Postgres connection string. When absent we run on embedded PGlite. */
  databaseUrl: () => process.env.DATABASE_URL?.trim() || null,

  /** Where embedded PGlite keeps its files. "memory" means nothing touches disk. */
  pgliteDir: () => process.env.PGLITE_DIR?.trim() || path.join(process.cwd(), ".data", "pglite"),

  /** Folder holding restaurants.json, dishes.json and intents.json. */
  dataDir: () => process.env.TWIGGY_DATA_DIR?.trim() || path.join(process.cwd(), "data"),

  /** Folder holding the generated SQL migrations. */
  migrationsDir: () => path.join(process.cwd(), "drizzle"),
};
