/**
 * Runs before `next build` on every deployment (see vercel.json).
 *
 * When a DATABASE_URL is present it brings the hosted database up to date:
 * pending migrations are applied and the catalogue is (re)seeded. Both steps
 * are idempotent, so running this on every deploy is safe, and a schema change
 * can never be forgotten: the code and the database it needs ship together.
 *
 * Without a DATABASE_URL (a local build) there is nothing to prepare.
 */
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { seedCatalogue } from "@/db/seed";

async function main() {
  if (!process.env.DATABASE_URL?.trim()) {
    console.log("[deploy-db] No DATABASE_URL: skipping (the app will use embedded Postgres locally).");
    return;
  }
  const started = Date.now();
  const handle = await createDb();
  try {
    await runMigrations(handle);
    const report = await seedCatalogue(handle.db);
    console.log(
      `[deploy-db] Database ready in ${Date.now() - started} ms: ${report.restaurants} restaurants, ${report.dishes} dishes, ` +
        `${report.quarantined.length} descriptions quarantined, ${report.closedRestaurants.length} closed.`,
    );
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error("[deploy-db] FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
