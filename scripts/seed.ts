/** `pnpm db:seed` migrates, then loads data/*.json into the catalogue. Idempotent. */
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { seedCatalogue } from "@/db/seed";

async function main() {
  const handle = await createDb();
  try {
    await runMigrations(handle);
    const report = await seedCatalogue(handle.db);

    console.log(`Seeded ${report.restaurants} restaurants and ${report.dishes} dishes (${handle.driver}).`);
    console.log(`Closed, will refuse orders: ${report.closedRestaurants.join(", ") || "none"}`);
    console.log(`Descriptions quarantined: ${report.quarantined.length}`);
    for (const q of report.quarantined) {
      console.log(`  ${q.id} ${q.name}  [${q.reasons.join(", ")}]`);
      console.log(`    removed: "${q.removed}"`);
    }
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
