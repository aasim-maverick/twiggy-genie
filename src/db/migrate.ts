import { config } from "@/config";
import type { DbHandle } from "./client";

/** Applies every pending SQL migration in `drizzle/`. Safe to run repeatedly. */
export async function runMigrations(handle: DbHandle, migrationsFolder = config.migrationsDir()): Promise<void> {
  if (handle.driver === "postgres") {
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(handle.db as never, { migrationsFolder });
  } else {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(handle.db as never, { migrationsFolder });
  }
}
