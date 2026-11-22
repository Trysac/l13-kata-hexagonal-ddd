# Kata hexagonal + DDD — state

Last update: 2026-11-22 (v1.0.2: demo CSP allows Cloudflare Web Analytics; v1.0.1: browser demo live at https://kata-hexagonal-ddd.josemiguelgomez.dev)
Phase: F6 — Released v1.0.0; publication and the Docker phase wait on Miguel

## Waiting on Miguel
- Git history: earlier commits carry an institutional author address; rewrite at the end of the programme (handoff item 0).
- Demo GIF in the READMEs (handoff items 1-4; the demo is live at https://kata-hexagonal-ddd.josemiguelgomez.dev).
- Authorize the Docker phase (handoff item 5, odd/tasks/docker-phase.md D1-D4).
- Archive the fork `backend-hexagonal_architecture_base` (handoff item 6).
- Confirm or overrule the `revisable-por-miguel` ADRs (handoff item 7); review portfolio.yaml texts (item 8).
- Visibility: repositories stay private until Miguel decides otherwise (rule of 2026-11-21).

## Blocked
- none

## Next step
- None in this line: the remaining items wait on Miguel (above). Per Miguel (2026-11-21), the line stops after L13.

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | done (v1.0.0) | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, full load) | needs-miguel (authorize Docker; RAM estimated: 1 GB) | `make docker-phase` |
