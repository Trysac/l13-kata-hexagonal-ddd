import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

export default defineConfig({
  // graphql has no exports map: Vite would pick index.mjs for our code while Node loads index.js
  // for graphql-yoga (two realms). Use the entry Node uses at runtime.
  resolve: { alias: [{ find: /^graphql$/, replacement: require.resolve("graphql") }] },
  test: {
    include: [
      "packages/**/test/**/*.test.ts",
      "adapters/**/test/**/*.test.ts",
      "apps/**/test/**/*.test.ts",
      "test/**/*.test.ts",
    ],
    maxWorkers: 2,
    reporters: ["default", ["junit", { outputFile: "reports/junit-unit.xml" }]],
    coverage: {
      provider: "v8",
      include: ["packages/**/src/**/*.ts", "adapters/**/*.ts", "apps/**/*.ts"],
      exclude: ["**/test/**", "apps/browser-demo/**"],
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage",
    },
  },
});
