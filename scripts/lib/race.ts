// Verdict of the first-vote race (load.ts): 50 concurrent PUTs of one (rater, submission) pair.
export interface RaceOutcome {
  /** Ratings the race left in the database. */
  stored: number;
  /** Answers per HTTP status. */
  statuses: Record<string, number>;
}

export function tally(statuses: number[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const s of statuses) counts[s] = (counts[s] ?? 0) + 1;
  return counts;
}

/** Exact: every run kept one rating and answered no request with a server error. */
export const raceExact = (runs: RaceOutcome[]): boolean =>
  runs.length > 0 &&
  runs.every((r) => r.stored === 1 && Object.keys(r.statuses).every((s) => Number(s) < 500));
