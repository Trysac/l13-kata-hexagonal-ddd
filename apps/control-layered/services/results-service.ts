// Layered control — results: weighted Bayesian ranking (I7), tie-breaks and immutability (I8).
import { Problem } from "#shared/http.ts";
import { fromDate, iso, toDate } from "#shared/time.ts";
import {
  ballots,
  jams,
  resultSheets,
  submissions,
  teams,
  type JamRow,
  type Tx,
} from "../repositories.ts";
import { emit, type RequestContext, type Services } from "./context.ts";
import { loadJam } from "./jam-service.ts";

const M = 5;
const EPS = 1e-9;

function round4(x: number): number {
  const r = Math.round(Number((Math.abs(x) * 10_000).toPrecision(12)));
  return (Math.sign(x) * r) / 10_000 || 0;
}

export async function publishResults(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  jam: JamRow,
  at: Temporal.Instant,
) {
  const criteria = await jams.criteria(tx, jam.id);
  const ballotsBySub = await ballots.ofJamWithScores(tx, jam.id);
  interface Row {
    sub: { id: string; seq: string; team_id: string };
    teamName: string;
    count: number;
    v: number;
    R: number;
    means: Record<string, number>;
    createdMs: number;
  }
  const rows: Row[] = [];
  for (const sub of await submissions.ofJam(tx, jam.id)) {
    const team = await teams.byId(tx, sub.team_id);
    const bs = [...(ballotsBySub.get(sub.id)?.values() ?? [])];
    let v = 0;
    let acc = 0;
    const cNum: Record<string, number> = {};
    const cDen: Record<string, number> = {};
    for (const b of bs) {
      let num = 0;
      let den = 0;
      for (const c of criteria) {
        const score = b.scores[c.key];
        if (score === undefined) continue;
        num += c.weight * score;
        den += c.weight;
        cNum[c.key] = (cNum[c.key] ?? 0) + b.weight * score;
        cDen[c.key] = (cDen[c.key] ?? 0) + b.weight;
      }
      v += b.weight;
      acc += b.weight * (den ? num / den : 0);
    }
    const means: Record<string, number> = {};
    for (const c of criteria) if (cDen[c.key]) means[c.key] = round4(cNum[c.key]! / cDen[c.key]!);
    rows.push({
      sub,
      teamName: team!.name,
      count: bs.length,
      v,
      R: v ? acc / v : 0,
      means,
      createdMs: sub.created_at.getTime(),
    });
  }
  const ranked = rows.filter((r) => r.count >= jam.min_ratings);
  const unranked = rows.filter((r) => r.count < jam.min_ratings);
  const C = ranked.length ? ranked.reduce((n, r) => n + r.R, 0) / ranked.length : 0;
  const score = (r: Row) => (r.v * r.R + M * C) / (r.v + M);
  const tie = (a: Row, b: Row) =>
    b.count - a.count || a.createdMs - b.createdMs || Number(a.sub.seq) - Number(b.sub.seq);
  ranked.sort((a, b) => {
    const d = score(b) - score(a);
    return Math.abs(d) >= EPS ? d : tie(a, b);
  });
  unranked.sort(tie);
  const entries = [
    ...ranked.map((r, i) => ({
      rank: i + 1,
      ranked: true,
      submissionId: r.sub.id,
      teamId: r.sub.team_id,
      teamName: r.teamName,
      ratingsCount: r.count,
      weightedVotes: r.v,
      rawScore: round4(r.R),
      score: round4(score(r)),
      criteria: r.means,
    })),
    ...unranked.map((r) => ({
      rank: null,
      ranked: false,
      submissionId: r.sub.id,
      teamId: r.sub.team_id,
      teamName: r.teamName,
      ratingsCount: r.count,
      weightedVotes: r.v,
      rawScore: r.v ? round4(r.R) : null,
      score: null,
      criteria: r.means,
    })),
  ];
  await resultSheets.insert(tx, jam.id, toDate(at), entries);
  const winner = entries.find((e) => e.ranked)?.submissionId ?? null;
  await emit(
    tx,
    rc,
    "results",
    "ResultsPublished",
    jam.id,
    {
      jamId: jam.id,
      slug: jam.slug,
      publishedAt: iso(at),
      rankedCount: ranked.length,
      unrankedCount: unranked.length,
      winnerSubmissionId: winner,
    },
    at,
  );
}

export async function leaderboard(s: Services, tx: Tx, rc: RequestContext, slug: string) {
  const jam = await loadJam(s, tx, rc, slug);
  const sheet = await resultSheets.get(tx, jam.id);
  if (sheet)
    return {
      jamSlug: jam.slug,
      status: "final",
      publishedAt: iso(fromDate(sheet.published_at)),
      entries: sheet.entries,
    };
  const counts = await ballots.countBySubmission(tx, jam.id);
  const subs = await submissions.ofJam(tx, jam.id);
  const rows = [];
  for (const sub of subs)
    rows.push({
      sub,
      n: counts.get(sub.id) ?? 0,
      teamName: (await teams.byId(tx, sub.team_id))!.name,
    });
  rows.sort(
    (a, b) =>
      b.n - a.n ||
      a.sub.created_at.getTime() - b.sub.created_at.getTime() ||
      Number(a.sub.seq) - Number(b.sub.seq),
  );
  return {
    jamSlug: jam.slug,
    status: "provisional",
    entries: rows.map(({ sub, n, teamName }) => ({
      submissionId: sub.id,
      teamId: sub.team_id,
      teamName,
      ratingsCount: n,
    })),
  };
}

export const notFound = (what: string) => new Problem(404, "not-found", `${what} not found`);
