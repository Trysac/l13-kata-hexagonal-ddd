# Kata hexagonal + DDD — state

Last update: 2026-11-21 (browser demo, docs, ADRs and metrics in; reviews and release pending)
Phase: F1 — Layered control and hexagonal core passing the KataJam suite, CS1-CS5 measured

## Waiting on Miguel
- none

## Blocked
- none

## Next step
- Three independent reviews, then the v1.0.0 release and the §9 check (odd/tasks/l13.md T11).

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | in-progress | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, full load) | needs-miguel (authorize Docker; RAM estimated: 1 GB) | `make docker-phase` |
