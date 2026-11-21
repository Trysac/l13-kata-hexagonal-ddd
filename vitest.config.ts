import { defineConfig } from "vitest/config";

export default defineConfig({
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
