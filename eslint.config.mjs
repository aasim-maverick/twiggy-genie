import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // The domain layer is pure. It may not reach for the database, the network,
    // the framework or the environment, which is what keeps the safety rules
    // trivially testable and reusable by every entry point.
    files: ["src/domain/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/db",
                "@/db/*",
                "@/config",
                "@/app/*",
                "next",
                "next/*",
                "drizzle-orm",
                "drizzle-orm/*",
                "pg",
                "node:*",
              ],
              message: "src/domain must stay pure: no database, framework, env or Node APIs.",
            },
          ],
        },
      ],
      "no-restricted-globals": ["error", { name: "process", message: "src/domain must not read the environment." }],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "drizzle/**", ".data/**"]),
]);

export default eslintConfig;
