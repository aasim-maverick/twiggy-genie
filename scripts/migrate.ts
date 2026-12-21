/** `pnpm db:migrate` applies pending migrations to DATABASE_URL (or to local PGlite). */
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";

async function main() {
  const handle = await createDb();
  try {
    await runMigrations(handle);
    console.log(`Migrations applied (${handle.driver}).`);
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
