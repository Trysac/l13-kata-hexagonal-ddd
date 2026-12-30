// D4: the judging-rush profile (R2 common §7) against both implementations on PostgreSQL 17, started
// by scripts/docker-load.sh. Each run starts from an empty database, loads the seed through the API,
// moves the test clock into judging and runs k6 in a container; then 50 concurrent PUTs of one
// (rater, submission) pair must store exactly one rating and answer no 5xx. Results and medians go to evidence/.
//   node scripts/load.ts [--vus 200] [--duration 5m] [--runs 5] [--only hexagonal] --out evidence/<date>
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadSeed } from "../vendor/katajam-spec/seed/load-via-api.ts";
import { raceExact, tally, type RaceOutcome } from "./lib/race.ts";
import { repoRoot } from "./lib/tools.ts";

const K6 = "grafana/k6:2.3.0";
const TARGETS = { control: 21310, hexagonal: 21300 } as const;

const { values } = parseArgs({
  options: {
    vus: { type: "string", default: "200" },
    duration: { type: "string", default: "5m" },
    runs: { type: "string", default: "5" },
    out: { type: "string", default: "evidence/local" },
    only: { type: "string" },
  },
});
const out = resolve(repoRoot, values.out!);
mkdirSync(out, { recursive: true });

async function call(base: string, method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function raceProbe(base: string): Promise<RaceOutcome> {
  const count = async () =>
    (await call(base, "GET", "/__test__/fingerprint")).body.counts.ratings as number;
  const login = await call(base, "POST", "/api/v1/auth/demo-token", {
    role: "participant",
    handle: "race-probe",
  });
  const subs = await call(base, "GET", "/api/v1/jams/tiny-worlds-2027/submissions?limit=1");
  const id = subs.body.data[0].id as string;
  const before = await count();
  const scores = { fun: 3, graphics: 3, audio: 3, theme: 3 };
  const results = await Promise.all(
    Array.from({ length: 50 }, () =>
      call(
        base,
        "PUT",
        `/api/v1/submissions/${id}/ratings/me`,
        { scores },
        login.body.accessToken as string,
      ),
    ),
  );
  return { stored: (await count()) - before, statuses: tally(results.map((r) => r.status)) };
}

const median = (list: number[]) => {
  const s = [...list].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

const summary: Record<string, unknown> = {
  profile: "judging-rush",
  vus: Number(values.vus),
  duration: values.duration,
  runs: Number(values.runs),
};
const targets = Object.entries(TARGETS).filter(([app]) => !values.only || app === values.only);
if (targets.length === 0) throw new Error(`--only ${values.only}: hexagonal or control`);
for (const [app, port] of targets) {
  const base = `http://127.0.0.1:${port}`;
  const rows = [];
  for (let run = 1; run <= Number(values.runs); run++) {
    await call(base, "POST", "/__test__/reset");
    const seeded = await loadSeed(base);
    if (!seeded.ok) throw new Error(`seed failed on ${app}`);
    await call(base, "POST", "/__test__/clock", { now: "2027-03-20T12:00:00Z" });
    const file = `${app}-run${run}.json`;
    console.log(`== ${app} run ${run}`);
    let thresholdsFailed = false;
    try {
      execFileSync(
        "docker",
        [
          ...["run", "--rm", "--name", "l13-k6", "--network", "host", "--memory", "1g"],
          ...["--user", `${process.getuid!()}:${process.getgid!()}`],
          ...["-v", `${join(repoRoot, "load")}:/load:ro`, "-v", `${out}:/out`],
          ...[K6, "run", "--quiet", "-e", `BASE_URL=${base}`, "-e", `VUS=${values.vus}`],
          ...["-e", `DURATION=${values.duration}`, "-e", `RESULT_FILE=/out/${file}`],
          // how old a load token gets before its VU renews it (load/k6/judging-rush.js)
          ...(process.env.TOKEN_MAX_AGE_S
            ? ["-e", `TOKEN_MAX_AGE_S=${process.env.TOKEN_MAX_AGE_S}`]
            : []),
          "/load/k6/judging-rush.js",
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
    } catch (e) {
      // 99: k6 ran to the end and a threshold failed; the measured values are still valid
      if ((e as { status?: number }).status !== 99) throw e;
      thresholdsFailed = true;
    }
    const result = JSON.parse(readFileSync(join(out, file), "utf8"));
    const race = await raceProbe(base);
    console.log(
      `   ${result.rps} req/s, p95 ${result.latencyMs.p95} ms, errors ${result.errorRate} ${JSON.stringify(result.errorsByStatus)}, renewals ${result.tokenRenewals}, race ${race.stored} ${JSON.stringify(race.statuses)}`,
    );
    rows.push({ run, thresholdsFailed, race, ...result });
  }
  summary[app] = {
    medianRps: median(rows.map((r) => r.rps)),
    medianP50Ms: median(rows.map((r) => r.latencyMs.p50)),
    medianP95Ms: median(rows.map((r) => r.latencyMs.p95)),
    medianP99Ms: median(rows.map((r) => r.latencyMs.p99)),
    maxErrorRate: Math.max(...rows.map((r) => r.errorRate)),
    raceExact: raceExact(rows.map((r) => r.race)),
    rows,
  };
}
writeFileSync(join(out, "judging-rush.json"), JSON.stringify(summary, null, 2) + "\n");
