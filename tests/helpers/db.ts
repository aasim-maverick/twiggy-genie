import { createDb, type DbHandle } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { seedCatalogue, type SeedReport } from "@/db/seed";

export interface TestDb extends DbHandle {
  seedReport: SeedReport;
}

/**
 * A fresh, fully migrated and seeded Postgres living in memory.
 * Each test file gets its own, so files cannot leak state into each other.
 */
export async function createTestDb(): Promise<TestDb> {
  const handle = await createDb({ url: null, pgliteDir: "memory" });
  await runMigrations(handle);
  const seedReport = await seedCatalogue(handle.db);
  return { ...handle, seedReport };
}
