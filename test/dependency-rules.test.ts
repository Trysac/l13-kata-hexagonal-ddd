// Both dependency rule sets (hexagonal `.dependency-cruiser.cjs` and Clean
// `.dependency-cruiser.clean.cjs`, ADR-0003) must catch every planted violation on their own.
// The violations are planted in a scratch tree under the OS temp directory, never in the repo.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { repoRoot } from "../scripts/lib/tools.ts";

interface Violation {
  from: string;
  to: string;
  rule: { name: string };
}

// path -> source; every import is relative so the scratch tree needs no package.json imports map
const TREE: Record<string, string> = {
  "node_modules/fake-npm/package.json":
    '{ "name": "fake-npm", "version": "1.0.0", "main": "index.js" }',
  "node_modules/fake-npm/index.js": "module.exports = 1;",
  "packages/domain/src/ok.ts": "export const ok = 1;",
  "packages/application/src/ok.ts":
    'import { ok } from "../../domain/src/ok.ts";\nexport const app = ok;',
  "packages/shared/src/platform.ts": "export const platform = 1;",
  "adapters/sql/store.ts": "export const store = 1;",
  "apps/server/main.ts": "export const main = 1;",
  "apps/control-layered/routes.ts": "export const routes = 1;",
  // allowed: an interface adapter uses the use cases and the shared driver library
  "adapters/rest/allowed.ts":
    'import { app } from "../../packages/application/src/ok.ts";\nimport { platform } from "../../packages/shared/src/platform.ts";\nexport const a = app + platform;',
  // violations, one per file
  "adapters/rest/adapter-to-adapter.ts":
    'import { store } from "../sql/store.ts";\nexport const v = store;',
  "adapters/rest/adapter-to-app.ts":
    'import { main } from "../../apps/server/main.ts";\nexport const v = main;',
  "packages/application/src/to-npm.ts": 'import x from "fake-npm";\nexport const v = x;',
  "packages/application/src/to-node.ts":
    'import { readFileSync } from "node:fs";\nexport const v = readFileSync;',
  "packages/application/src/to-adapter.ts":
    'import { store } from "../../../adapters/sql/store.ts";\nexport const v = store;',
  "packages/domain/src/to-application.ts":
    'import { app } from "../../application/src/ok.ts";\nexport const v = app;',
  "packages/domain/src/to-node.ts":
    'import { createHash } from "node:crypto";\nexport const v = createHash;',
  "packages/domain/src/to-shared.ts":
    'import { platform } from "../../shared/src/platform.ts";\nexport const v = platform;',
  "packages/shared/src/to-domain.ts":
    'import { ok } from "../../domain/src/ok.ts";\nexport const v = ok;',
  "apps/control-layered/to-domain.ts":
    'import { ok } from "../../packages/domain/src/ok.ts";\nexport const v = ok;',
  "apps/server/to-control.ts":
    'import { routes } from "../control-layered/routes.ts";\nexport const v = routes;',
  "packages/domain/src/cycle-a.ts": 'import { b } from "./cycle-b.ts";\nexport const a = () => b;',
  "packages/domain/src/cycle-b.ts": 'import { a } from "./cycle-a.ts";\nexport const b = () => a;',
};

// planted file -> [hexagonal rule, Clean rule] expected to report it
const EXPECTED: Record<string, [string, string]> = {
  "adapters/rest/adapter-to-adapter.ts": [
    "adapters-do-not-know-each-other",
    "clean-interface-adapters-are-independent",
  ],
  "adapters/rest/adapter-to-app.ts": [
    "core-does-not-know-the-apps",
    "clean-interface-adapters-point-inwards",
  ],
  "packages/application/src/to-npm.ts": [
    "application-only-domain",
    "clean-use-cases-import-only-entities",
  ],
  "packages/application/src/to-node.ts": [
    "application-only-domain",
    "clean-use-cases-import-only-entities",
  ],
  "packages/application/src/to-adapter.ts": [
    "application-only-domain",
    "clean-use-cases-import-only-entities",
  ],
  "packages/domain/src/to-application.ts": ["domain-is-pure", "clean-entities-import-nothing"],
  "packages/domain/src/to-node.ts": ["domain-is-pure", "clean-entities-import-nothing"],
  "packages/domain/src/to-shared.ts": ["domain-is-pure", "clean-entities-import-nothing"],
  "packages/shared/src/to-domain.ts": ["shared-is-technical", "clean-platform-is-a-driver-library"],
  "apps/control-layered/to-domain.ts": ["control-is-isolated", "clean-control-is-isolated"],
  "apps/server/to-control.ts": [
    "hexagonal-ignores-the-control",
    "clean-nothing-imports-the-control",
  ],
  "packages/domain/src/cycle-a.ts": ["no-circular", "clean-no-circular"],
};

let scratch = "";
const reports: Record<"hexagonal" | "clean", Violation[]> = { hexagonal: [], clean: [] };

function cruise(config: string): Violation[] {
  const bin = join(repoRoot, "node_modules", "dependency-cruiser", "bin", "dependency-cruiser.mjs");
  let out: string;
  try {
    out = execFileSync(
      process.execPath,
      [
        bin,
        "packages",
        "adapters",
        "apps",
        "--config",
        join(repoRoot, config),
        "--output-type",
        "json",
      ],
      { cwd: scratch, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
  } catch (e) {
    // violations make the CLI exit non-zero; the JSON report is still on stdout
    out = (e as { stdout?: string }).stdout ?? "";
  }
  const report = JSON.parse(out) as { summary: { violations: Violation[] } };
  return report.summary.violations.map((v) => ({ ...v, from: v.from.split("\\").join("/") }));
}

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "l13-dependency-rules-"));
  for (const [path, source] of Object.entries(TREE)) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    writeFileSync(join(scratch, path), source + "\n");
  }
  reports.hexagonal = cruise(".dependency-cruiser.cjs");
  reports.clean = cruise(".dependency-cruiser.clean.cjs");
}, 120_000);

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe("dependency rule sets catch planted violations", () => {
  for (const [file, [hexRule, cleanRule]] of Object.entries(EXPECTED)) {
    it(`${file}: hexagonal ${hexRule}, Clean ${cleanRule}`, () => {
      const rulesFor = (set: Violation[]) =>
        set.filter((v) => v.from === file).map((v) => v.rule.name);
      expect(rulesFor(reports.hexagonal)).toContain(hexRule);
      expect(rulesFor(reports.clean)).toContain(cleanRule);
    });
  }

  it("an interface adapter may use the use cases and the shared driver library in both sets", () => {
    const from = "adapters/rest/allowed.ts";
    expect(reports.hexagonal.filter((v) => v.from === from)).toEqual([]);
    expect(reports.clean.filter((v) => v.from === from)).toEqual([]);
  });

  it("nothing outside the planted files is reported", () => {
    const planted = new Set([...Object.keys(EXPECTED), "packages/domain/src/cycle-b.ts"]);
    for (const set of [reports.hexagonal, reports.clean])
      expect(set.filter((v) => !planted.has(v.from))).toEqual([]);
  });
});
