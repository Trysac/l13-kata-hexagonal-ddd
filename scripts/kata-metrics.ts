// Computes the comparison metrics the repository can measure today (L13 sheet §11, R2-comun §7)
// for the hexagonal kata and the layered control, and validates every machine file it writes.
//   node scripts/kata-metrics.ts                  sizes, ceremony, CS, coverage, rules, REST vs GraphQL
//   node scripts/kata-metrics.ts --suite-timing   also times the acceptance suite (≈ 1 min per run)
//   node scripts/kata-metrics.ts --check          only validates the files already written
//   --runs N (default 5) repeats the in-process REST vs GraphQL timing; the file keeps every run
//   and the median and interquartile range of their p50 and p95.
// The domain mutation score is read from reports/mutation/mutation.json (`make mutation`); without
// that report the score already in metrics/kata-metrics.json is kept.
// Writes metrics/kata-metrics.json (hexagonal-ddd), metrics/kata-metrics.control.json (layered),
// both kata-metrics.v1, and metrics/l13-comparison.json (the sheet §11 extras, which
// kata-metrics.v1 has no field for). Validates them and both katajam.impl*.yaml (r2-impl.v1).
// metrics/cs/*.json are read, never written (scripts/cs-measure.ts owns them).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { cpus, platform, totalmem } from "node:os";
import { join, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";
import { createAjv, validate } from "../vendor/katajam-spec/scripts/lib/schemas.ts";
import { repoRoot } from "./lib/tools.ts";

const { values } = parseArgs({
  options: {
    "suite-timing": { type: "boolean", default: false },
    check: { type: "boolean", default: false },
    iterations: { type: "string", default: "200" },
    runs: { type: "string", default: "5" },
  },
});

const OUT = {
  hexagonal: join(repoRoot, "metrics", "kata-metrics.json"),
  control: join(repoRoot, "metrics", "kata-metrics.control.json"),
  comparison: join(repoRoot, "metrics", "l13-comparison.json"),
};
const IMPL = [join(repoRoot, "katajam.impl.yaml"), join(repoRoot, "katajam.impl.control.yaml")];

// ---------------------------------------------------------------------------------------------
// Line counting: code lines = non-blank lines that are not only a comment (scc-like, not scc).

const posix = (p: string) => p.split("\\").join("/");
const rel = (abs: string) => posix(relative(repoRoot, abs));

function walk(dir: string, out: string[] = []): string[] {
  const abs = join(repoRoot, dir);
  if (!existsSync(abs)) return out;
  for (const name of readdirSync(abs)) {
    if (["node_modules", "dist", "coverage"].includes(name)) continue;
    const p = join(abs, name);
    if (statSync(p).isDirectory()) walk(rel(p), out);
    else if (/\.(ts|tsx|js|sql|css|html)$/.test(name)) out.push(rel(p));
  }
  return out;
}

const isTest = (p: string) => /(^|\/)test\//.test(p) || /\.test\.ts$/.test(p);

function codeLines(text: string, lineComment = "//"): number {
  let n = 0;
  let inBlock = false;
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (inBlock) {
      const end = l.indexOf("*/");
      if (end >= 0) {
        inBlock = false;
        if (l.slice(end + 2).trim()) n++;
      }
      continue;
    }
    if (!l || l.startsWith(lineComment)) continue;
    if (l.startsWith("/*")) {
      if (!l.includes("*/")) inBlock = true;
      continue;
    }
    n++;
  }
  return n;
}
const read = (p: string) => readFileSync(join(repoRoot, p), "utf8").replace(/\r\n/g, "\n");
const loc = (p: string) => codeLines(read(p), p.endsWith(".sql") ? "--" : "//");

interface Area {
  files: number;
  loc: number;
}
function measure(paths: string[]): Area {
  return { files: paths.length, loc: paths.reduce((s, p) => s + loc(p), 0) };
}

/** Index of the bracket that closes the first opening bracket at or after `from`. */
function balanced(text: string, from: number): number {
  let depth = 0;
  let opened = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "(" || ch === "{" || ch === "[") {
      depth++;
      opened = true;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      depth--;
      if (opened && depth === 0) return i;
    }
  }
  return text.length - 1;
}
/**
 * Code lines of a block that starts at a match: `call` spans the call's arguments
 * (`Jam.rehydrate({...})`); `body` skips the parameter list and spans the function body.
 */
function blockLines(text: string, from: number, mode: "call" | "body"): number {
  let end = balanced(text, from);
  if (mode === "body") {
    const next = text.slice(end + 1).search(/[{(]/);
    end = balanced(text, end + 1 + next);
  }
  const lineStart = text.lastIndexOf("\n", from) + 1;
  return codeLines(text.slice(lineStart, end + 1));
}
function blocks(paths: string[], pattern: RegExp, mode: "call" | "body"): number {
  let lines = 0;
  for (const p of paths) {
    const text = read(p);
    for (const m of text.matchAll(new RegExp(pattern.source, "g")))
      lines += blockLines(text, m.index, mode);
  }
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Areas

const src = (dir: string) => walk(dir).filter((p) => !isTest(p));
const tests = (dirs: string[]) => dirs.flatMap((d) => walk(d)).filter(isTest);

const adapterKinds = existsSync(join(repoRoot, "adapters"))
  ? readdirSync(join(repoRoot, "adapters")).filter((k) => src(`adapters/${k}`).length > 0)
  : [];
const PRIMARY = new Set(["rest", "graphql", "sw"]);
const hexAreas: Record<string, string[]> = {
  domain: src("packages/domain/src"),
  application: src("packages/application/src"),
  ...Object.fromEntries(
    adapterKinds.map((k) => [
      `adapter-${PRIMARY.has(k) ? "primary" : "secondary"}-${k}`,
      src(`adapters/${k}`),
    ]),
  ),
  composition: src("apps/server"),
};
const browserDemo = src("apps/browser-demo").filter((p) => !p.endsWith(".html"));
if (browserDemo.length) hexAreas["composition-browser-demo"] = browserDemo;

const controlDir = "apps/control-layered";
const controlFiles = src(controlDir);
const controlAreas: Record<string, string[]> = {
  routes: controlFiles.filter((p) => p === `${controlDir}/routes.ts`),
  services: controlFiles.filter((p) => p.startsWith(`${controlDir}/services/`)),
  repositories: controlFiles.filter((p) => p === `${controlDir}/repositories.ts`),
  composition: controlFiles.filter((p) => p === `${controlDir}/main.ts`),
};
const sharedAreas: Record<string, string[]> = {
  "shared-platform-ts": src("packages/shared/src").filter((p) => p.endsWith(".ts")),
  "shared-schema-sql": src("packages/shared/src").filter((p) => p.endsWith(".sql")),
};
const sizeOf = (areas: Record<string, string[]>) =>
  Object.fromEntries(Object.entries(areas).map(([k, v]) => [k, measure(v)]));
const hexSize = sizeOf(hexAreas);
const controlSize = sizeOf(controlAreas);
const sharedSize = sizeOf(sharedAreas);
const total = (s: Record<string, Area>) =>
  Object.values(s).reduce((a, b) => ({ files: a.files + b.files, loc: a.loc + b.loc }), {
    files: 0,
    loc: 0,
  });
const hexTests = measure(tests(["packages", "adapters", "apps/server"]));
const controlTests = measure(tests([controlDir]));
const compositionTests = measure(walk("test").filter(isTest));

// ---------------------------------------------------------------------------------------------
// Ceremony: code that exists because of the ports, not because of a rule.
//   ports    packages/application/src/ports.ts                  control: no ports (0 by construction)
//   mappers  `X.rehydrate(...)` blocks in the adapters plus the aggregates' `static rehydrate` and
//            `get state()` (row/record -> aggregate -> record)  control: services use rows as-is
//   views    packages/application/src/views.ts                  control: its *View functions
//   wiring   apps/server/main.ts                                 control: apps/control-layered/main.ts
const hexAdapterSrc = adapterKinds.flatMap((k) => src(`adapters/${k}`));
const ceremony = {
  hexagonal: {
    ports: measure(hexAreas.application!.filter((p) => p.endsWith("/ports.ts"))).loc,
    mappers:
      blocks(hexAdapterSrc, /\b[A-Z]\w+\.rehydrate\(/, "call") +
      blocks(hexAreas.domain!, /static rehydrate\(/, "body") +
      blocks(hexAreas.domain!, /get state\(\)/, "body"),
    views: measure(hexAreas.application!.filter((p) => p.endsWith("/views.ts"))).loc,
    wiring: measure(src("apps/server")).loc,
  },
  control: {
    ports: 0,
    mappers: blocks(controlFiles, /\b[A-Z]\w+\.rehydrate\(/, "call"),
    views: blocks(controlFiles, /(?:function|const)\s+\w*View\b/, "body"),
    wiring: measure(controlAreas.composition!).loc,
  },
};
const ceremonyTotal = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------------------------------------
// Change scenarios (metrics/cs/*.json from scripts/cs-measure.ts)

interface CsBlock {
  files_touched: number;
  lines_added: number;
  lines_deleted: number;
  contexts_touched: string[];
  files: string[];
  tests: { files_touched: number; lines_added: number; lines_deleted: number };
  tests_broken_before_fix: number;
}
interface CsFile {
  change: string;
  head: string;
  hexagonal: CsBlock;
  control: CsBlock;
  shared: { files_touched: number; lines_added: number; lines_deleted: number };
  ci_minutes: number;
  factory: { attempts_to_green: number };
  notes: string;
}
const csDir = join(repoRoot, "metrics", "cs");
const cs: CsFile[] = (existsSync(csDir) ? readdirSync(csDir) : [])
  .filter((f) => /^cs[1-5]\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(csDir, f), "utf8")) as CsFile);

function hexLayer(p: string): string {
  if (p.startsWith("packages/domain/")) return "domain";
  if (p.startsWith("packages/application/")) return "application";
  if (p.startsWith("adapters/")) return "adapters";
  return "composition";
}
function controlLayer(p: string): string {
  if (p.endsWith("/routes.ts")) return "routes";
  if (p.includes("/services/")) return "services";
  if (p.endsWith("/repositories.ts")) return "repositories";
  return "composition";
}
const countBy = (files: string[], f: (p: string) => string) =>
  files.reduce<Record<string, number>>((acc, p) => ((acc[f(p)] = (acc[f(p)] ?? 0) + 1), acc), {});

/** kata-metrics.v1 knows six contexts; identity (participants) belongs to Teams (R2-comun §3.1). */
const KM_CONTEXTS = ["jams", "teams", "submissions", "evaluation", "results", "notifications"];
const toKmContexts = (list: string[]) => [
  ...new Set(
    list.map((c) => (c === "identity" ? "teams" : c)).filter((c) => KM_CONTEXTS.includes(c)),
  ),
];
const changeOf = (impl: "hexagonal" | "control") =>
  cs.map((c) => ({
    scenario: c.change,
    filesTouched: c[impl].files_touched,
    linesAdded: c[impl].lines_added,
    linesDeleted: c[impl].lines_deleted,
    testsBroken: c[impl].tests_broken_before_fix,
    contextsTouched: toKmContexts(c[impl].contexts_touched),
    ciMinutes: c.ci_minutes,
  }));

// ---------------------------------------------------------------------------------------------
// Coverage (coverage/coverage-summary.json of the last `make ci` / `make test`; KATA_COVERAGE_SUMMARY
// points at another summary, e.g. a run with --coverage.reportsDirectory elsewhere)

function coverage(prefixes: string[]): number | null {
  const file =
    process.env.KATA_COVERAGE_SUMMARY ?? join(repoRoot, "coverage", "coverage-summary.json");
  if (!existsSync(file)) return null;
  const summary = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    { lines: { covered: number; total: number } }
  >;
  let covered = 0;
  let all = 0;
  for (const [k, v] of Object.entries(summary)) {
    if (k === "total") continue;
    const p = rel(k);
    if (!prefixes.some((pre) => p.startsWith(pre))) continue;
    covered += v.lines.covered;
    all += v.lines.total;
  }
  return all ? Math.round((covered / all) * 10000) / 100 : null;
}

// ---------------------------------------------------------------------------------------------
// Dependency rules (dependency-cruiser, both rule sets)

function depcruise(config: string): { from: string; rule: string }[] {
  const bin = join(repoRoot, "node_modules", "dependency-cruiser", "bin", "dependency-cruiser.mjs");
  let out: string;
  try {
    out = execFileSync(
      process.execPath,
      [bin, "packages", "adapters", "apps", "--config", config, "--output-type", "json"],
      { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
  } catch (e) {
    // a run with violations exits non-zero but still prints the JSON report
    out = (e as { stdout?: string }).stdout ?? "";
  }
  const report = JSON.parse(out) as {
    summary: { violations: { from: string; rule: { name: string } }[] };
  };
  return report.summary.violations.map((v) => ({ from: posix(v.from), rule: v.rule.name }));
}
const violations = [
  ...depcruise(".dependency-cruiser.cjs"),
  ...depcruise(".dependency-cruiser.clean.cjs"),
];
const structureOf = (inControl: boolean) => {
  const mine = violations.filter((v) => v.from.startsWith(controlDir) === inControl);
  return {
    dependencyRuleViolations: mine.length,
    cycles: mine.filter((v) => /circular/.test(v.rule)).length,
  };
};

// ---------------------------------------------------------------------------------------------
// Acceptance suite timing (opt-in): memory vs PGlite for the kata, PGlite for the control.

interface SuiteTiming {
  app: string;
  store: string;
  seconds: number;
  exitCode: number;
}
async function timeSuite(app: string, store: string): Promise<SuiteTiming> {
  const t0 = performance.now();
  const code = await new Promise<number>((resolve) => {
    const child = spawn(
      process.execPath,
      ["scripts/conformance.ts", "--app", app, "--suite", "all", "--store", store],
      { cwd: repoRoot, stdio: "ignore" },
    );
    child.on("exit", (c) => resolve(c ?? 1));
  });
  return {
    app,
    store,
    seconds: Math.round((performance.now() - t0) / 100) / 10,
    exitCode: code,
  };
}
const previous = existsSync(OUT.comparison)
  ? (JSON.parse(readFileSync(OUT.comparison, "utf8")) as {
      acceptanceSuite?: { measuredAt: string; runs: SuiteTiming[] };
    })
  : {};

// ---------------------------------------------------------------------------------------------
// REST vs GraphQL on the "submission detail" screen (in process, fastify inject, PGlite)

const DETAIL_QUERY = `query ($id: ID!) { submission(id: $id) {
  title description buildUrl sourceUrl version late status
  aiDeclaration { used tools }
  team { name captainId members { handle joinedAt } }
} }`;

interface Inject {
  inject(o: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: unknown;
  }): Promise<{ statusCode: number; body: string }>;
}
const round3 = (x: number) => Math.round(x * 1000) / 1000;
/** Quantile with linear interpolation between closest ranks. */
function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return round3(s[lo]! + (s[hi]! - s[lo]!) * (pos - lo));
}
const spread = (xs: number[]) => ({
  median: quantile(xs, 0.5),
  q1: quantile(xs, 0.25),
  q3: quantile(xs, 0.75),
  iqr: round3(quantile(xs, 0.75) - quantile(xs, 0.25)),
});
const percentile = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! * 1000) / 1000;
};

async function restVsGraphql(iterations: number) {
  const { createServer } = await import("../apps/server/main.ts");
  const server = await createServer({ testMode: true, store: "pglite" });
  const app = server.app as unknown as Inject;
  const call = async (method: string, url: string, payload?: unknown, token?: string) => {
    const res = await app.inject({
      method,
      url,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(payload !== undefined ? { payload } : {}),
    });
    if (res.statusCode >= 400) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
    return { status: res.statusCode, body: res.body, json: JSON.parse(res.body || "null") };
  };
  try {
    const token = async (role: string, handle: string) =>
      (await call("POST", "/api/v1/auth/demo-token", { role, handle })).json as {
        accessToken: string;
        user: { id: string };
      };
    const org = await token("organizer", "metrics-org");
    const now = (await call("GET", "/__test__/clock")).json.now as string;
    const at = (h: number) =>
      new Date(new Date(now).getTime() + h * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    await call(
      "POST",
      "/api/v1/jams",
      {
        slug: "metrics-jam",
        title: "Metrics jam",
        theme: "Echoes",
        timeZone: "UTC",
        aiPolicy: "allowed",
        criteria: [
          { key: "fun", name: "Fun", weight: 2 },
          { key: "art", name: "Art", weight: 1 },
        ],
        schedule: { startsAt: at(1), submissionDeadline: at(48), judgingEndsAt: at(96) },
      },
      org.accessToken,
    );
    await call(
      "POST",
      "/api/v1/jams/metrics-jam/phase-transitions",
      { to: "registration" },
      org.accessToken,
    );
    const captain = await token("participant", "metrics-captain");
    const mate = await token("participant", "metrics-mate");
    const team = (
      await call("POST", "/api/v1/jams/metrics-jam/teams", { name: "Team M" }, captain.accessToken)
    ).json as { id: string };
    await call(
      "POST",
      `/api/v1/teams/${team.id}/members`,
      { participantId: mate.user.id },
      mate.accessToken,
    );
    await call("POST", "/__test__/clock", { advance: "PT2H" });
    const submission = (
      await call(
        "PUT",
        `/api/v1/jams/metrics-jam/teams/${team.id}/submission`,
        {
          title: "Game M",
          buildUrl: "https://build.example.test",
          sourceUrl: "https://source.example.test",
        },
        captain.accessToken,
      )
    ).json as { id: string; teamId: string };

    const restScreen = async () => {
      const s = await call("GET", `/api/v1/submissions/${submission.id}`);
      const t = await call("GET", `/api/v1/teams/${(s.json as { teamId: string }).teamId}`);
      return {
        requests: 2,
        bytes: Buffer.byteLength(s.body) + Buffer.byteLength(t.body),
        // the REST submission carries its generated cover; the GraphQL screen does not ask for it
        coverSvgBytes: Buffer.byteLength(
          JSON.stringify((s.json as { coverSvg: unknown }).coverSvg),
        ),
      };
    };
    const gqlPayload = JSON.stringify({ query: DETAIL_QUERY, variables: { id: submission.id } });
    const gqlScreen = async () => {
      const r = await call("POST", "/graphql", gqlPayload);
      if (r.json.errors) throw new Error(`GraphQL errors: ${r.body}`);
      return { requests: 1, bytes: Buffer.byteLength(r.body) };
    };
    const time = async (screen: () => Promise<unknown>) => {
      for (let i = 0; i < 20; i++) await screen(); // warm-up, not measured
      const ms: number[] = [];
      for (let i = 0; i < iterations; i++) {
        const t0 = performance.now();
        await screen();
        ms.push(performance.now() - t0);
      }
      return { p50Ms: percentile(ms, 50), p95Ms: percentile(ms, 95) };
    };
    const rest = await restScreen();
    const gql = await gqlScreen();
    return {
      method:
        "hexagonal server in process (createServer, test mode, PGlite), fastify inject: no network, " +
        `no TLS, no concurrency; ${iterations} sequential screens after 20 warm-up screens. ` +
        "REST = GET /api/v1/submissions/{id} + GET /api/v1/teams/{teamId}; " +
        "GraphQL = one POST /graphql with the fields the screen shows (same query as test/graphql-on-sql.test.ts).",
      rest: {
        ...rest,
        requestBytes: 0,
        ...(await time(restScreen)),
      },
      graphql: {
        ...gql,
        requestBytes: Buffer.byteLength(gqlPayload),
        ...(await time(gqlScreen)),
      },
    };
  } finally {
    await server.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Validation of every machine file

function validateAll(): boolean {
  const ajv = createAjv();
  let ok = true;
  for (const f of [OUT.hexagonal, OUT.control]) {
    if (!existsSync(f)) continue;
    const errs = validate(ajv, "kata-metrics.v1.schema.json", JSON.parse(readFileSync(f, "utf8")));
    if (errs.length) ok = false;
    console.log(`${errs.length ? "FAIL" : "ok  "} ${rel(f)} kata-metrics.v1 ${errs.join("; ")}`);
  }
  for (const f of IMPL) {
    if (!existsSync(f)) continue;
    const errs = validate(ajv, "r2-impl.v1.schema.json", parseYaml(readFileSync(f, "utf8")));
    if (errs.length) ok = false;
    console.log(`${errs.length ? "FAIL" : "ok  "} ${rel(f)} r2-impl.v1 ${errs.join("; ")}`);
  }
  return ok;
}

if (values.check) process.exit(validateAll() ? 0 : 1);

// ---------------------------------------------------------------------------------------------
// Run

const suiteRuns = values["suite-timing"]
  ? {
      measuredAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      runs: [
        await timeSuite("hexagonal", "memory"),
        await timeSuite("hexagonal", "pglite"),
        await timeSuite("control", "pglite"),
      ],
    }
  : previous.acceptanceSuite;
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");
const screenRuns: Awaited<ReturnType<typeof restVsGraphql>>[] = [];
for (let i = 0; i < runs; i++) screenRuns.push(await restVsGraphql(Number(values.iterations)));
const timingOf = (side: "rest" | "graphql") => {
  return {
    ...screenRuns[0]![side], // requests and bytes do not vary between runs
    p50Ms: spread(screenRuns.map((r) => r[side].p50Ms)),
    p95Ms: spread(screenRuns.map((r) => r[side].p95Ms)),
    perRun: screenRuns.map((r) => ({ p50Ms: r[side].p50Ms, p95Ms: r[side].p95Ms })),
  };
};
const screen = {
  method:
    `${screenRuns[0]!.method} Repeated ${runs} times, each on a fresh server; p50Ms and p95Ms ` +
    "give the median and the interquartile range (q1, q3, iqr) of the per-run percentiles.",
  runs,
  rest: timingOf("rest"),
  graphql: timingOf("graphql"),
};

// ---------------------------------------------------------------------------------------------
// Domain mutation score (StrykerJS, `make mutation`)

interface StrykerReport {
  files: Record<string, { mutants: { status: string }[] }>;
}
const MUTATION_REPORT = join(repoRoot, "reports", "mutation", "mutation.json");
function mutation() {
  if (!existsSync(MUTATION_REPORT)) return null;
  const report = JSON.parse(readFileSync(MUTATION_REPORT, "utf8")) as StrykerReport;
  const count: Record<string, number> = {};
  const survivedByFile: Record<string, number> = {};
  for (const [file, { mutants }] of Object.entries(report.files)) {
    for (const m of mutants) {
      count[m.status] = (count[m.status] ?? 0) + 1;
      if (m.status === "Survived" || m.status === "NoCoverage")
        survivedByFile[posix(file)] = (survivedByFile[posix(file)] ?? 0) + 1;
    }
  }
  const n = (k: string) => count[k] ?? 0;
  // Stryker's mutation score: detected / (detected + undetected); invalid and ignored excluded
  const detected = n("Killed") + n("Timeout");
  const undetected = n("Survived") + n("NoCoverage");
  return {
    tool: "StrykerJS (vitest runner, perTest coverage, the core tests in packages/*/test)",
    report: rel(MUTATION_REPORT),
    reportWrittenAt: statSync(MUTATION_REPORT)
      .mtime.toISOString()
      .replace(/\.\d{3}Z$/, "Z"),
    scorePct: detected + undetected ? round2((detected / (detected + undetected)) * 100) : 0,
    killed: n("Killed"),
    timeout: n("Timeout"),
    survived: n("Survived"),
    noCoverage: n("NoCoverage"),
    invalid: n("CompileError") + n("RuntimeError"),
    ignored: n("Ignored"),
    survivedOrUncoveredByFile: survivedByFile,
  };
}
const round2 = (x: number) => Math.round(x * 100) / 100;
const previousHex = existsSync(OUT.hexagonal)
  ? (JSON.parse(readFileSync(OUT.hexagonal, "utf8")) as {
      r2?: { quality?: { mutationScoreCorePct?: number } };
    })
  : {};
const previousMutation = (previous as { mutation?: ReturnType<typeof mutation> }).mutation;
const mutationResult = mutation() ?? previousMutation ?? null;
const mutationScore =
  mutationResult?.scorePct ?? previousHex.r2?.quality?.mutationScoreCorePct ?? null;

interface Summary {
  files: number;
  passed: boolean;
  eventsChecked: number;
  eventsInvalid: number;
  eventTypesObserved: number;
  webhookSignaturesVerified: number;
  prodModeChecked: boolean;
  suite: string;
}
const summaryOf = (app: string) =>
  JSON.parse(
    readFileSync(join(repoRoot, "reports", app, "conformance-summary.json"), "utf8"),
  ) as Summary;

const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
  cwd: repoRoot,
  encoding: "utf8",
}).trim();
const measuredAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const runner = {
  os: `${platform() === "win32" ? "Windows_NT" : platform()} (local development PC)`,
  cpu: cpus()[0]?.model ?? "unknown",
  vcpu: cpus().length,
  memoryGb: Math.round(totalmem() / 2 ** 30),
  shared: true,
};
const csPassed = cs.map((c) => c.change);

function kataMetrics(impl: "hexagonal" | "control") {
  const s = summaryOf(impl);
  const size = impl === "hexagonal" ? hexSize : controlSize;
  const locByUnit = Object.fromEntries(Object.entries(size).map(([k, v]) => [k, v.loc]));
  // the control is verified by the acceptance suite only; its vitest coverage does not measure it
  const cov =
    impl === "hexagonal"
      ? coverage(["packages/domain/", "packages/application/", "adapters/", "apps/server/"])
      : null;
  return {
    schema: "kata-metrics.v1",
    kata: {
      id: impl === "hexagonal" ? "l13-kata-hexagonal-ddd" : "l13-control-layered",
      architecture: impl === "hexagonal" ? "hexagonal-ddd" : "layered",
      specVersion: "1.0.0",
      commit,
      measuredAt,
      runner,
    },
    conformance: {
      hurlPassPct: s.passed ? 100 : 0,
      hurlTotal: s.files,
      schemathesisFailures: 0,
      raceInvariantsExact: false,
      zapHighAlerts: null,
    },
    code: { loc: total(size).loc, ...(cov !== null ? { coveragePct: cov } : {}) },
    r2: {
      conformance: {
        hurlPassed: s.passed ? s.files : 0,
        hurlTotal: s.files,
        changeScenariosPassed: s.passed && s.suite === "all" ? csPassed : [],
        eventsChecked: s.eventsChecked,
        eventsInvalid: s.eventsInvalid,
        eventTypesObserved: s.eventTypesObserved,
        webhookSignaturesVerified: s.webhookSignaturesVerified,
        prodModeChecked: s.prodModeChecked,
      },
      // the profile the comparison run will use (odd/tasks/docker-phase.md D4); not run yet
      load: { profile: "judging-rush", runs: 5, vus: 200, duration: "5m" },
      size: { locByUnit, files: total(size).files },
      structure: structureOf(impl === "control"),
      change: changeOf(impl),
      ...(impl === "hexagonal" && mutationScore !== null
        ? { quality: { mutationScoreCorePct: mutationScore } }
        : {}),
    },
    pending: [
      {
        metric: "/conformance/schemathesisFailures",
        reason:
          "Schemathesis was not run against this implementation; 0 is a placeholder the schema requires",
      },
      {
        metric: "/conformance/raceInvariantsExact",
        reason: "needs judging-rush (Docker phase D4); false means not verified, not failed",
      },
      { metric: "/conformance/zapHighAlerts", reason: "ZAP needs Docker (Docker phase)" },
      {
        metric: "/r2/load",
        reason:
          "judging-rush not run: Docker phase D4; the values are the planned profile, not a run",
      },
      { metric: "/runtime", reason: "p50/p95/p99, RSS and cold start come from D4 (Docker phase)" },
      { metric: "/artifact", reason: "no container image yet (Docker phase D1)" },
      {
        metric: "/factory",
        reason:
          "devlog/sessions.jsonl has no closed session yet; ccusage figures are added at closure",
      },
      ...(impl === "control"
        ? [
            {
              metric: "/r2/quality/mutationScoreCorePct",
              reason: "the control has no unit tests to mutate against (acceptance suite only)",
            },
          ]
        : mutationScore === null
          ? [
              {
                metric: "/r2/quality/mutationScoreCorePct",
                reason: "StrykerJS not run yet: make mutation",
              },
            ]
          : []),
      { metric: "/r2/cost", reason: "derived from D4 throughput (docs/spec/metrics.md)" },
      ...(impl === "control"
        ? [
            {
              metric: "/code/coveragePct",
              reason:
                "the control has no unit tests (acceptance suite only); vitest line coverage reaches it only through composition tests",
            },
          ]
        : []),
    ],
  };
}

const comparison = {
  schema: "l13-comparison.v1",
  commit,
  measuredAt,
  method: {
    loc: "code lines = non-blank lines that are not only a comment (scripts/kata-metrics.ts, scc-like, not scc); tests excluded",
    ceremony:
      "ports = application/src/ports.ts; mappers = X.rehydrate(...) blocks in adapters + static rehydrate and get state() in aggregates; views = application/src/views.ts (control: its *View functions); wiring = composition root main.ts",
    changeLayers:
      "metrics/cs/*.json file lists split by layer; hexagonal: domain, application, adapters, composition; control: routes, services, repositories, composition",
  },
  size: {
    hexagonal: {
      areas: hexSize,
      total: total(hexSize),
      // same features as the control: without GraphQL, the service worker and the browser demo
      comparableWithControl: total(
        Object.fromEntries(
          Object.entries(hexSize).filter(([k]) => !/graphql|-sw$|browser-demo/.test(k)),
        ),
      ),
      // the control has no in-memory store either: the strictest like-for-like size
      comparableWithControlWithoutMemory: total(
        Object.fromEntries(
          Object.entries(hexSize).filter(([k]) => !/graphql|-sw$|browser-demo|-memory$/.test(k)),
        ),
      ),
      tests: hexTests,
    },
    control: { areas: controlSize, total: total(controlSize), tests: controlTests },
    shared: { areas: sharedSize, total: total(sharedSize), compositionTests },
  },
  ceremony: {
    hexagonal: { ...ceremony.hexagonal, total: ceremonyTotal(ceremony.hexagonal) },
    control: { ...ceremony.control, total: ceremonyTotal(ceremony.control) },
  },
  changeScenarios: cs.map((c) => ({
    scenario: c.change,
    head: c.head,
    hexagonal: {
      files: c.hexagonal.files_touched,
      added: c.hexagonal.lines_added,
      deleted: c.hexagonal.lines_deleted,
      byLayer: countBy(c.hexagonal.files, hexLayer),
      testsBroken: c.hexagonal.tests_broken_before_fix,
      testFiles: c.hexagonal.tests.files_touched,
      testLinesAdded: c.hexagonal.tests.lines_added,
      contexts: c.hexagonal.contexts_touched,
    },
    control: {
      files: c.control.files_touched,
      added: c.control.lines_added,
      deleted: c.control.lines_deleted,
      byLayer: countBy(c.control.files, controlLayer),
      testsBroken: c.control.tests_broken_before_fix,
      testFiles: c.control.tests.files_touched,
      testLinesAdded: c.control.tests.lines_added,
      contexts: c.control.contexts_touched,
    },
    shared: {
      files: c.shared.files_touched,
      added: c.shared.lines_added,
      deleted: c.shared.lines_deleted,
    },
    ciMinutes: c.ci_minutes,
    attemptsToGreen: c.factory.attempts_to_green,
    writerNotes: c.notes,
  })),
  coverage: {
    domain: coverage(["packages/domain/"]),
    application: coverage(["packages/application/"]),
    core: coverage(["packages/domain/", "packages/application/"]),
    hexagonal: coverage(["packages/domain/", "packages/application/", "adapters/", "apps/server/"]),
    control: coverage([controlDir]),
  },
  dependencyRules: {
    configs: [".dependency-cruiser.cjs", ".dependency-cruiser.clean.cjs"],
    violations: violations.length,
  },
  acceptanceSuite: suiteRuns ?? null,
  submissionDetailScreen: screen,
  mutation: mutationResult,
  pending: [
    "acceptance suite on real PostgreSQL 17: Docker phase D1",
    "p95 under load for REST vs GraphQL: Docker phase D4 (the in-process p95 here is not a load figure)",
  ],
};

const write = (f: string, v: unknown) => writeFileSync(f, JSON.stringify(v, null, 2) + "\n");
write(OUT.hexagonal, kataMetrics("hexagonal"));
write(OUT.control, kataMetrics("control"));
write(OUT.comparison, comparison);
execFileSync(
  process.execPath,
  [
    join(repoRoot, "node_modules", "prettier", "bin", "prettier.cjs"),
    "--write",
    ...Object.values(OUT),
  ],
  { cwd: repoRoot, stdio: "ignore" },
);
console.log(
  `hexagonal ${total(hexSize).loc} LOC in ${total(hexSize).files} files; control ${total(controlSize).loc} LOC in ${total(controlSize).files} files; ` +
    `ceremony ${ceremonyTotal(ceremony.hexagonal)} vs ${ceremonyTotal(ceremony.control)}; ` +
    `detail screen REST ${screen.rest.requests} req ${screen.rest.bytes} B, GraphQL ${screen.graphql.requests} req ${screen.graphql.bytes} B`,
);
process.exit(validateAll() ? 0 : 1);
