import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    // Tests never call the weather service. Those that need weather inject it.
    env: { WEATHER_DISABLED: "1" },
    hookTimeout: 60_000,
  },
});
