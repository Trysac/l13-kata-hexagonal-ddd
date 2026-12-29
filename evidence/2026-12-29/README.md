# judging-rush, 2026-12-29

## v1.1.0 (`8c563b2`), full D4 run (`judging-rush-v1.1.0.json`)

`make docker-load`: 200 VUs, 5 runs of 5 minutes per implementation, PostgreSQL 17, medians. 0 % errors.

| Implementation | requests/s | p95 | 50 identical first votes at once |
| --- | --- | --- | --- |
| Layered control | 142 | 1.79 s | 201 and 200 |
| Hexagonal | 26.5 | 13.2 s | one 201, about 6 of 200, about 43 of 409 |

## Before and after the two fixes, short runs

Same laptop, 200 VUs, 40 s, one run each, alternating, fresh database, another job running on the machine.
These are comparisons, not replacements for the full run: with fewer stored ratings a short run is faster.

| Code | Run 1 | Run 2 | Race |
| --- | --- | --- | --- |
| Hexagonal before | 46.9 req/s, p95 6.68 s | 43.6 req/s, p95 7.41 s | 200: 6, 201: 1, 409: 43 |
| Hexagonal after | 143.9 req/s, p95 1.83 s | 117.1 req/s, p95 2.25 s | 200: 49, 201: 1 |
| Layered control | | 87.8 req/s, p95 2.91 s | 200 and 201 |

The full D4 run has not been repeated on the fixed code. The load profile's gate (p95 < 500 ms) was not
met by either implementation, in the full run or in the short ones.

The control figures above are one or two short runs: they do not show which implementation is faster.

## Cost of the locks that close the review findings

The fixes above (`66efa8a`) against the same code plus the rating locks, same conditions, alternating, two
runs each.

| Code | Run 1 | Run 2 | 50 identical first votes |
| --- | --- | --- | --- |
| Hexagonal without locks | 147.3 req/s, p95 1.84 s | 123.3 req/s, p95 2.57 s | 201 once, 200 for 49 |
| Hexagonal with locks | 123.0 req/s, p95 2.57 s | 140.1 req/s, p95 2.24 s | 201 once, 200 for 49 |
| Control without locks | 109.6 req/s, p95 2.40 s | 93.2 req/s, p95 3.08 s | 201 six and eight times |
| Control with locks | 95.1 req/s, p95 2.69 s | 90.3 req/s, p95 3.09 s | 201 once, 200 for 49 |

The spread between two runs of the same code is as large as the difference between the codes: no cost can be
told apart from the noise at this size. The locks are per (submission, rater) pair, plus a shared one per
jam that only the close takes exclusively, so votes of different raters do not wait for each other.
`test-docker/races-postgres.test.ts` covers, on both implementations: 25 bursts of identical first votes, a
vote queued behind a conflict, 40 votes sent with a conflict, and a vote in flight when judging ends.

## Causes

- The provisional leaderboard loaded every ballot of the jam, with its scores, to count them: in one
  40 s run that statement returned 4.6 million rows and was the largest item of `pg_stat_statements`.
  It now asks for one count per submission (`BallotRepository.countsOfJam`).
- Simultaneous votes of one rater read the same ballot version and the losers got `409
  concurrent-modification`, a code that is not in the contract's catalogue. `PUT ratings/me` casts
  (201) or replaces (200) (`vendor/katajam-spec/docs/spec/domain.md` §6); the contract allows 409 for
  concurrent requests only when they share an `Idempotency-Key` (§8). The rating commands of one
  (submission, rater) pair now take turns, with an advisory lock taken before anything is read.
