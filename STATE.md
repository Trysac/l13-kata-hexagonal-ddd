# Kata hexagonal + DDD — state

Last update: 2026-11-20 (hexagonal core green on the base suite, PGlite and memory)
Phase: F1 — Layered control and hexagonal core passing the KataJam suite, CS1-CS5 measured

## Waiting on Miguel
- none

## Blocked
- none

## Next step
- Dependency rules and the GraphQL adapter (odd/tasks/l13.md T7-T8).

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | in-progress | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, full load) | needs-miguel (authorize Docker; RAM estimated: 1 GB) | `make docker-phase` |
