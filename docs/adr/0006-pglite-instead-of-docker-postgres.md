# ADR-0006: PGlite instead of Docker PostgreSQL for this phase

- Status: accepted
- Date: 2026-11-20
- Deciders: L13 principal engineer (agent) · `revisable-por-miguel` (database for the Docker phase)

## Context and problem statement

The sheet's stack is PostgreSQL 17 with Testcontainers, and a browser demo on PGlite. The
protocol (§3.0) forbids Docker until Miguel authorizes it, and asks for an embedded database
"without replacing the design for PostgreSQL".

## Decision drivers

- Real PostgreSQL SQL (jsonb, `ON CONFLICT`, transactions), not a dialect translation.
- The same SQL adapter must later run on PostgreSQL 17 unchanged.
- Kysely 0.29 is the query builder of the family stack.

## Considered options

1. SQLite as a stand-in.
2. PGlite (PostgreSQL compiled to WASM) in process, through Kysely.
3. Wait for Docker.

## Decision

Option 2. `kysely-pglite` does not support Kysely 0.29 (it imports a `Migrator` that moved;
devlog E101), so `packages/shared/src/pglite-dialect.ts` is an own minimal dialect: one PGlite
connection behind a mutex so a transaction never interleaves with another query; multi-statement
migrations go through `pg.exec`. The schema (`packages/shared/src/schema.sql`) is plain
PostgreSQL.

## Consequences

- Good: both implementations pass the full suite on PGlite with no service running.
- Good: PGlite behaves like PostgreSQL where it matters; it returned `bigserial` as JS numbers,
  which broke cursor keys in the control until they were normalized (devlog E102).
- Bad: a single connection serializes all queries; concurrency figures from PGlite say nothing
  about PostgreSQL. Load runs wait for D4.
- Bad: PGlite keeps dead tuples until `VACUUM`, which matters for CS5 erasure (see SECURITY.md).
- Real PostgreSQL 17, Testcontainers for the contract suite and Mailpit are listed in
  [`odd/tasks/docker-phase.md`](../../odd/tasks/docker-phase.md) as `needs-miguel`.

## Browser demo store

To be completed with the demo measurements.

## Validation

`make ci`; Docker phase D1 and D2 when authorized.
