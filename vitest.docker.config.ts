import { defineConfig } from "vitest/config";
import base from "./vitest.config.ts";

// Tests that need containers (odd/tasks/docker-phase.md D2, D3); `make docker-phase` runs them.
export default defineConfig({
  resolve: base.resolve!,
  test: {
    include: ["test-docker/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    reporters: ["default", ["junit", { outputFile: "reports/junit-docker.xml" }]],
  },
});
