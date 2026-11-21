// Mutation testing of the domain (L13 sheet S8: domain mutation score >= 80 %). `make mutation`
// runs it; it is not part of `make ci` because of its run time. The score is read back by
// `node scripts/kata-metrics.ts` from reports/mutation/mutation.json (r2.quality.mutationScoreCorePct).
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  // pnpm's isolated node_modules hides the runner from Stryker's plugin glob: name it.
  plugins: ["@stryker-mutator/vitest-runner"],
  // only the core's own tests (packages/domain/test, packages/application/test): the score is what
  // the unit tests of the core kill. The full suite includes PGlite contract tests (35 s per run),
  // which made the 464 static mutants take about two hours.
  // `make mutation` sets VITEST_SCOPE=core, which vitest.config.ts reads.
  vitest: { configFile: "vitest.config.ts" },
  mutate: ["packages/domain/src/**/*.ts"],
  // build output and run artefacts are not copied into the sandbox (a demo build can rewrite
  // apps/browser-demo/dist while the sandbox is being copied)
  ignorePatterns: ["apps/browser-demo/dist", "coverage", "reports", "evidence"],
  coverageAnalysis: "perTest",
  concurrency: 2,
  reporters: ["clear-text", "progress", "json", "html"],
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  htmlReporter: { fileName: "reports/mutation/mutation.html" },
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
  thresholds: { high: 90, low: 80, break: null },
  timeoutMS: 10000,
};
