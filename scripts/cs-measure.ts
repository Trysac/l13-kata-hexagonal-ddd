// Measures a change scenario from its git diff (change-scenarios/README.md measurement block),
// split by implementation, and writes metrics/cs/<cs>.json.
//   node scripts/cs-measure.ts --cs CS1 [--base main] [--head HEAD] [--tests-broken-hexagonal N]
//     [--tests-broken-control N] [--ci-minutes M] [--attempts N] [--notes "..."]
// The diff is `base...head` (from their merge base); the file records the SHAs both refs resolve
// to, so a measurement reproduces after the change is merged (re-measure a merged CS with
// --base <merge>^1 --head <merge>^2).
// Implementation of a path: control = apps/control-layered; hexagonal = packages/domain,
// packages/application, adapters, apps/server; shared = packages/shared (counted apart: both
// implementations use it, ADR-0007); tests and tooling are counted apart too.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { repoRoot } from "./lib/tools.ts";

const { values } = parseArgs({
  options: {
    cs: { type: "string" },
    base: { type: "string", default: "main" },
    head: { type: "string", default: "HEAD" },
    "tests-broken-hexagonal": { type: "string", default: "0" },
    "tests-broken-control": { type: "string", default: "0" },
    "ci-minutes": { type: "string", default: "0" },
    attempts: { type: "string", default: "1" },
    notes: { type: "string", default: "" },
  },
});
if (!values.cs || !/^CS[1-5]$/.test(values.cs)) throw new Error("--cs CS1..CS5 is required");

type Part = "hexagonal" | "control" | "shared" | "tests" | "tooling";
const isTest = (p: string) => /(^|\/)test\//.test(p) || /\.test\.ts$/.test(p);
function partOf(p: string): Part {
  if (isTest(p)) return "tests";
  if (p.startsWith("apps/control-layered/")) return "control";
  if (/^(packages\/(domain|application)|adapters|apps\/server)\//.test(p)) return "hexagonal";
  if (p.startsWith("packages/shared/")) return "shared";
  return "tooling";
}
/** Test files belong to the implementation they exercise. */
function testOwner(p: string): "hexagonal" | "control" | "both" {
  if (p.includes("control")) return "control";
  if (/^(packages|adapters)\//.test(p)) return "hexagonal";
  return "both";
}

const HEX_CONTEXTS: Record<string, string> = {
  jams: "jams",
  teams: "teams",
  submissions: "submissions",
  judging: "evaluation",
  results: "results",
  identity: "identity",
};
const CONTROL_CONTEXTS: Record<string, string> = {
  "jam-service": "jams",
  "team-service": "teams",
  "submission-service": "submissions",
  "evaluation-service": "evaluation",
  "results-service": "results",
};
function contextOf(p: string): string | null {
  const domain = /^packages\/domain\/src\/([^/]+)\//.exec(p);
  if (domain) return HEX_CONTEXTS[domain[1]!] ?? null;
  if (p.startsWith("adapters/notifications/")) return "notifications";
  const service = /^apps\/control-layered\/services\/([^/.]+)\.ts$/.exec(p);
  if (service)
    return (
      CONTROL_CONTEXTS[service[1]!] ??
      (/^(notification|webhook)-/.test(service[1]!) ? "notifications" : null)
    );
  return null;
}

const raw = execFileSync("git", ["diff", "--numstat", `${values.base}...${values.head}`], {
  cwd: repoRoot,
  encoding: "utf8",
});
interface Tally {
  files: string[];
  added: number;
  deleted: number;
  contexts: Set<string>;
}
const empty = (): Tally => ({ files: [], added: 0, deleted: 0, contexts: new Set() });
const tally: Record<"hexagonal" | "control" | "shared" | "tooling", Tally> = {
  hexagonal: empty(),
  control: empty(),
  shared: empty(),
  tooling: empty(),
};
const tests: Record<"hexagonal" | "control" | "both", Tally> = {
  hexagonal: empty(),
  control: empty(),
  both: empty(),
};
for (const line of raw.trim().split("\n").filter(Boolean)) {
  const [a, d, path] = line.split("\t") as [string, string, string];
  if (/^(devlog|metrics|odd|docs)\//.test(path) || /^(STATE|README)/.test(path)) continue;
  const part = partOf(path);
  const t = part === "tests" ? tests[testOwner(path)] : tally[part];
  t.files.push(path);
  t.added += a === "-" ? 0 : Number(a);
  t.deleted += d === "-" ? 0 : Number(d);
  const ctx = contextOf(path);
  if (ctx) t.contexts.add(ctx);
}
const block = (t: Tally) => ({
  files_touched: t.files.length,
  lines_added: t.added,
  lines_deleted: t.deleted,
  contexts_touched: [...t.contexts].sort(),
  files: t.files.sort(),
});

/** Short SHA a ref resolves to now: "main" or "HEAD" would not reproduce after the merge. */
const resolve = (ref: string) =>
  execFileSync("git", ["rev-parse", "--short", `${ref}^{commit}`], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();

const result = {
  schema: "l13-cs-measure.v1",
  change: values.cs,
  base: resolve(values.base!),
  head: resolve(values.head!),
  hexagonal: {
    ...block(tally.hexagonal),
    tests: block(tests.hexagonal),
    tests_broken_before_fix: Number(values["tests-broken-hexagonal"]),
  },
  control: {
    ...block(tally.control),
    tests: block(tests.control),
    tests_broken_before_fix: Number(values["tests-broken-control"]),
  },
  shared: block(tally.shared),
  shared_tests: block(tests.both),
  tooling: block(tally.tooling),
  ci_minutes: Number(values["ci-minutes"]),
  factory: { attempts_to_green: Number(values.attempts), human_interventions: 0 },
  notes: values.notes,
};
mkdirSync(join(repoRoot, "metrics", "cs"), { recursive: true });
const file = join(repoRoot, "metrics", "cs", `${values.cs.toLowerCase()}.json`);
writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
console.log(
  `${values.cs}: hexagonal ${result.hexagonal.files_touched} files +${result.hexagonal.lines_added}/-${result.hexagonal.lines_deleted} ${JSON.stringify(result.hexagonal.contexts_touched)}; ` +
    `control ${result.control.files_touched} files +${result.control.lines_added}/-${result.control.lines_deleted} ${JSON.stringify(result.control.contexts_touched)}; ` +
    `shared ${result.shared.files_touched} files -> ${file}`,
);
