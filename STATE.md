# Kata hexagonal + DDD — state

Last update: 2026-11-20 (repo created; layered control green on the base suite)
Phase: F1 — Layered control and hexagonal core passing the KataJam suite, CS1-CS5 measured

## Waiting on Miguel
- none

## Blocked
- none

## Next step
- Domain aggregates, application ports and the hexagonal server (odd/tasks/l13.md T3-T6).

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | in-progress | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, full load) | needs-miguel (authorize Docker; RAM estimated: 1 GB) | `make docker-phase` |
