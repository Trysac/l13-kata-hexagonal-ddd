// Loads the spec's seed snapshot (vendor/katajam-spec/seed/snapshot/katajam-seed-v1.ndjson) into
// the demo by replaying every record as a REST request through the service-worker adapter, the
// way seed/load-via-api.ts does over the network. The clock follows each record's `at`.
import type { Demo } from "./compose.ts";

interface Rec {
  kind: string;
  at?: string;
  [k: string]: unknown;
}

export interface SeedResult {
  records: number;
  requests: number;
  ms: number;
  failures: string[];
  finalClock: string;
  /** Handles of a few seeded users the UI offers as demo users. */
  people: { judges: { handle: string; judgeType: string }[]; participants: string[] };
}

/** Seed reference of the jam the demo shows: `tiny-worlds-2027`, in judging at the final clock. */
export const DEMO_JAM_REF = "jam-judging";
/** Accepted ratings replayed for the demo jam (of 1,501): keeps the seed under 3 s in a tab. */
export const DEMO_MAX_RATINGS = 300;

/**
 * The records of one jam only: its organizer, teams and their members, submissions (rejected
 * attempts included), the judges and the first `maxRatings` accepted ratings plus every expected
 * rejection. The whole snapshot is too slow for the in-memory store (see the README of the demo).
 */
export function selectJam(ndjson: string, jamRef: string, maxRatings: number): string {
  const all = ndjson
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Rec);
  const ofJam = (r: Rec) => (r.kind === "jam" ? r.ref : r.jam) === jamRef;
  const subs = new Set(all.filter((r) => r.kind === "submission" && ofJam(r)).map((r) => r.ref));
  let accepted = 0;
  const kept = all.filter((r) => {
    if (r.kind === "meta" || r.kind === "clock" || r.kind === "user") return true;
    if (r.kind !== "rating") return ofJam(r);
    if (!subs.has(r.submission)) return false;
    if (r.expect !== "accepted") return true;
    accepted++;
    return accepted <= maxRatings;
  });
  const used = new Set<unknown>();
  for (const r of kept) {
    for (const k of ["organizer", "captain", "by", "rater"]) if (r[k]) used.add(r[k]);
    for (const m of (r.members as string[] | undefined) ?? []) used.add(m);
  }
  return kept
    .filter((r) => r.kind !== "user" || r.role === "judge" || used.has(r.ref))
    .map((r) => JSON.stringify(r))
    .join("\n");
}

export async function loadSeed(demo: Demo, ndjson: string): Promise<SeedResult> {
  const started = performance.now();
  const records = ndjson
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Rec);
  const meta = records[0]!;
  const users = new Map<string, { token: string; id: string }>();
  const jams = new Map<string, { slug: string; organizer: string }>();
  const teams = new Map<string, string>();
  const subs = new Map<string, string>();
  const failures: string[] = [];
  const judges: { handle: string; judgeType: string }[] = [];
  const participants: string[] = [];
  let requests = 0;
  let clock = "";
  const root = demo.api.apiRoot;

  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    requests++;
    const res = await demo.handle(
      new Request(new URL(path, root), {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
    const text = res ? await res.text() : "";
    return {
      status: res?.status ?? 0,
      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    };
  };
  const expect = (what: string, status: number, ok: number, body: unknown) => {
    if (status !== ok)
      failures.push(`${what}: HTTP ${status} ${JSON.stringify(body).slice(0, 160)}`);
  };
  const tok = (ref: unknown) => users.get(ref as string)!.token;

  for (const r of records.slice(1)) {
    if (typeof r.at === "string" && r.at !== clock) {
      demo.clock.set(Temporal.Instant.from(r.at));
      clock = r.at;
    }
    switch (r.kind) {
      case "user": {
        const res = await call("POST", "auth/demo-token", {
          role: r.role,
          handle: r.handle,
          ...(r.judgeType ? { judgeType: r.judgeType } : {}),
        });
        expect(`user ${String(r.ref)}`, res.status, 200, res.body);
        const user = res.body.user as { id: string };
        users.set(r.ref as string, { token: res.body.accessToken as string, id: user.id });
        if (r.role === "judge")
          judges.push({ handle: r.handle as string, judgeType: r.judgeType as string });
        if (r.role === "participant" && participants.length < 3)
          participants.push(r.handle as string);
        break;
      }
      case "jam": {
        const res = await call("POST", "jams", r.body, tok(r.organizer));
        expect(`jam ${String(r.ref)}`, res.status, 201, res.body);
        jams.set(r.ref as string, {
          slug: (r.body as { slug: string }).slug,
          organizer: r.organizer as string,
        });
        break;
      }
      case "transition": {
        const jam = jams.get(r.jam as string)!;
        const res = await call(
          "POST",
          `jams/${jam.slug}/phase-transitions`,
          { to: r.to },
          tok(jam.organizer),
        );
        expect(`transition ${String(r.jam)} -> ${String(r.to)}`, res.status, 200, res.body);
        break;
      }
      case "team": {
        const slug = jams.get(r.jam as string)!.slug;
        const res = await call("POST", `jams/${slug}/teams`, { name: r.name }, tok(r.captain));
        expect(`team ${String(r.ref)}`, res.status, 201, res.body);
        const id = res.body.id as string;
        teams.set(r.ref as string, id);
        for (const m of r.members as string[]) {
          const j = await call(
            "POST",
            `teams/${id}/members`,
            { participantId: users.get(m)!.id },
            tok(m),
          );
          expect(`member ${m}`, j.status, 200, j.body);
        }
        break;
      }
      case "submission": {
        const slug = jams.get(r.jam as string)!.slug;
        const res = await call(
          "PUT",
          `jams/${slug}/teams/${teams.get(r.team as string)}/submission`,
          r.body,
          tok(r.by),
        );
        if (r.expect === "accepted") {
          expect(`submission ${String(r.ref)}`, res.status, 201, res.body);
          subs.set(r.ref as string, res.body.id as string);
        } else if (res.status !== r.expectStatus || res.body.code !== r.expectCode) {
          failures.push(`submission ${String(r.ref)}: got ${res.status} ${String(res.body.code)}`);
        }
        break;
      }
      case "rating": {
        const res = await call(
          "PUT",
          `submissions/${subs.get(r.submission as string)}/ratings/me`,
          { scores: r.scores },
          tok(r.rater),
        );
        if (r.expect === "accepted") expect(`rating ${String(r.ref)}`, res.status, 201, res.body);
        else if (res.status !== r.expectStatus || res.body.code !== r.expectCode)
          failures.push(`rating ${String(r.ref)}: got ${res.status} ${String(res.body.code)}`);
        break;
      }
      case "clock":
        break;
      default:
        failures.push(`unknown record kind ${r.kind}`);
    }
    if (failures.length > 20) break;
  }
  for (const { slug } of jams.values()) await call("GET", `jams/${slug}/leaderboard`);
  return {
    records: records.length,
    requests,
    ms: Math.round(performance.now() - started),
    failures,
    finalClock: (meta.finalClock as string | undefined) ?? clock,
    people: { judges, participants },
  };
}
