# Kata hexagonal + DDD — state

Last update: 2026-11-21 (three reviews done; findings being resolved on fix/review-findings)
Phase: F6 — Review findings resolved; v1.0.0 release next, then publication and the Docker phase wait on Miguel

## Waiting on Miguel
- Git history: earlier commits carry an institutional author address; rewrite at the end of the programme (handoff item 0).
- Cloudflare domain, Pages token and first demo deploy; demo link and GIF in the READMEs (handoff items 1-4).
- Authorize the Docker phase (handoff item 5, odd/tasks/docker-phase.md D1-D4).
- Archive the fork `backend-hexagonal_architecture_base` (handoff item 6).
- Confirm or overrule the `revisable-por-miguel` ADRs (handoff item 7); review portfolio.yaml texts (item 8).
- Visibility: repositories stay private until Miguel decides otherwise (rule of 2026-11-21).

## Blocked
- none

## Next step
- Resolve the review findings (docs/reviews/2026-11-21-resolution.md), then the v1.0.0 release and the §9 check (odd/tasks/l13.md T11).

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | in-progress | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, full load) | needs-miguel (authorize Docker; RAM estimated: 1 GB) | `make docker-phase` |
