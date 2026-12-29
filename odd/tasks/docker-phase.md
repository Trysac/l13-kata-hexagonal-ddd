# Docker phase

Objective: run every task that needs containers once Miguel authorizes Docker for this project.
Branch: `fix/cierre-57` (not merged)
Delivery: evidence in `evidence/YYYY-MM-DD/`
Runner: `make docker-phase` (D1-D3), `make docker-load` (D4)

## Specs
- S1 Protocol §3.0: no Docker until Miguel authorizes it; every container task is listed here with its RAM estimate.

## Tasks
| ID | Task | Specs | Route | Status | Commit |
|---|---|---|---|---|---|
| D1 | Run both implementations and the acceptance suite on PostgreSQL 17 (compose: server, control, postgres) | S1 | agent | done 2026-12-26 (`make docker-phase`) | |
| D2 | Port contract suites against PostgreSQL with Testcontainers | S1 | agent | done 2026-12-26; since 2026-12-27 22 contract tests plus 8 race tests over HTTP on both implementations | |
| D3 | SMTP notifier against Mailpit; Jaeger traces | S1 | agent | done 2026-12-26 (2 tests) | |
| D4 | judging-rush 200 VU x 5 min, 5 runs, on both implementations (`make docker-load`) | S1 | agent | done 2026-12-29 on v1.1.0 (`evidence/2026-12-29/`); the fix that followed was measured with 40 s runs only | |

## ADR-0006

ADR-0006 keeps two choices `revisable-por-miguel`: PostgreSQL 17 as the database of this phase (used
here as the sheet says) and the memory store for the browser demo (unchanged: nothing in D1-D4
touches it). If the database choice changes, D1, D2 and D4 are repeated.
