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

  /**
   * How much faster than real time the order simulator runs. At 10, one
   * simulated minute takes six seconds, so a 40-minute delivery completes in 4.
   */
  simSpeed: () => positiveNumber(process.env.SIM_SPEED, 10),

  /** How long a confirmation id from preview_order stays valid. */
  confirmationTtlSeconds: () => positiveNumber(process.env.CONFIRMATION_TTL_SECONDS, 600),

  /**
   * Off by default: the dataset's is_open flag alone decides whether a
   * restaurant takes orders. Turn on to also enforce open_hours against IST.
   */
  enforceOpenHours: () => process.env.ENFORCE_OPEN_HOURS === "1",

  /** Seconds the in-memory copy of the (static) catalogue is reused before re-reading the database. */
  catalogueCacheSeconds: () => positiveNumber(process.env.CATALOGUE_CACHE_SECONDS, 60),

  /**
   * How long one live-tracking connection is held before it ends and the browser reconnects.
   * Kept under the host's function time limit (see maxDuration in src/app/api/[[...route]]/route.ts).
   */
  trackingWindowSeconds: () => positiveNumber(process.env.TRACKING_WINDOW_SECONDS, 50),

  /** Weather for suggestions comes from Open-Meteo unless this is switched off. Suggestions then use the time of day alone. */
  weatherEnabled: () => process.env.WEATHER_DISABLED !== "1",

  isProduction: () => process.env.NODE_ENV === "production",

  /** Escape hatch for load tests and local eval runs. Never set in production. */
  rateLimitDisabled: () => process.env.RATE_LIMIT_DISABLED === "1",
};

function positiveNumber(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw != null && raw.trim() !== "" && Number.isFinite(n) && n > 0 ? n : fallback;
}
