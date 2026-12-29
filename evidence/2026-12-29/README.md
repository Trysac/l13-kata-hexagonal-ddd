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

## Causes

- The provisional leaderboard loaded every ballot of the jam, with its scores, to count them: in one
  40 s run that statement returned 4.6 million rows and was the largest item of `pg_stat_statements`.
  It now asks for one count per submission (`BallotRepository.countsOfJam`).
- Simultaneous votes of one rater read the same ballot version and the losers got `409
  concurrent-modification`, a code that is not in the contract's catalogue. `PUT ratings/me` casts
  (201) or replaces (200) (`vendor/katajam-spec/docs/spec/domain.md` §6); the contract allows 409 for
  concurrent requests only when they share an `Idempotency-Key` (§8). The vote now locks the ballot
  row, and the one that loses the race for the first insert runs again and replaces it.
