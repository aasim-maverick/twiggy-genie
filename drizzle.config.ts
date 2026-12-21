import { defineConfig } from "drizzle-kit";

// Only used to GENERATE SQL migrations from src/db/schema.ts (`pnpm db:generate`).
// Applying them is done by our own runner (src/db/migrate.ts) so the same code
// path works for PGlite in dev/tests and for hosted Postgres in production.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
