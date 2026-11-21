# Kata hexagonal + DDD — state

Last update: 2026-11-20 (GraphQL adapter in; batch ports remove the N+1 for REST too)
Phase: F1 — Layered control and hexagonal core passing the KataJam suite, CS1-CS5 measured

## Waiting on Miguel
- none

## Blocked
- none

## Next step
- Change scenarios CS1-CS5 on both implementations, measured (odd/tasks/l13.md T9).

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | in-progress | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, full load) | needs-miguel (authorize Docker; RAM estimated: 1 GB) | `make docker-phase` |
