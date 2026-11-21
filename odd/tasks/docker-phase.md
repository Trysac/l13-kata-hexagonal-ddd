# Docker phase

Objective: run every task that needs containers once Miguel authorizes Docker for this project.
Branch: `main`
Delivery: one branch `chore/docker-phase`, evidence in `evidence/YYYY-MM-DD/`
Runner: `make docker-phase`

## Specs
- S1 Protocol §3.0: no Docker until Miguel authorizes it; every container task is listed here with its RAM estimate.

## Tasks
| ID | Task | Specs | Route | Status | Commit |
|---|---|---|---|---|---|
| D1 | Run both implementations and the acceptance suite on PostgreSQL 17 (compose: server, control, postgres) | S1 | user | needs-miguel (authorize Docker; RAM estimated: 0.6 GB) | |
| D2 | Port contract suites against PostgreSQL with Testcontainers | S1 | user | needs-miguel (authorize Docker; RAM estimated: 0.5 GB) | |
| D3 | SMTP notifier against Mailpit; Jaeger traces | S1 | user | needs-miguel (authorize Docker; RAM estimated: 0.3 GB) | |
| D4 | judging-rush 200 VU x 5 min, 5 runs, on both implementations | S1 | user | needs-miguel (authorize Docker and a quiet machine; RAM estimated: 1 GB) | |
