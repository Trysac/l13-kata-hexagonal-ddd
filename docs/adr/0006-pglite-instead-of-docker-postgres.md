# ADR-0006: PGlite instead of Docker PostgreSQL for this phase

- Status: accepted
- Date: 2026-11-20 (browser demo rationale corrected 2026-11-21, architecture review M6)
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

The browser demo (`apps/browser-demo`, adapter `adapters/sw`) runs on the **memory store**, not
PGlite. The first version of this section rejected PGlite on its gzip size; the architecture
review (M6) showed that the target host serves brotli, so size is not the deciding reason.
Corrected rationale:

- **Size fits.** PGlite 0.5.17 needs about 5.4 MB gzip and **3.7 MB brotli** for `pglite.wasm`,
  `pglite.data` and `initdb.wasm` (measured with `make demo`, 2026-11-21). Cloudflare Pages
  serves brotli, so PGlite fits under the sheet's 4 MB budget, and the sheet's fallback threshold
  ("si la demo supera 6 MB se sirve solo la consola de API") is 6 MB. Size alone would allow it.
- **Seed replay cost.** The demo replays the KataJam seed through the use cases. With the memory
  store, every unit of work deep-copies the whole state (`adapters/memory/memory-store.ts`
  `copy()`, outbox included), so the full seed takes about 26 s (devlog E113); the demo seeds one
  jam (`tiny-worlds-2027`, 691 records, 300 of its ratings) and replays it in 1.1-1.3 s in
  headless Chrome. On PGlite the same replay would add the WASM start-up and `initdb` on first
  load, and its time was not measured.
- **Not proven in a service worker.** PGlite's start-up and `initdb` inside a service worker
  (where the demo's API lives) were not tried here; the memory store is known to work there.

The memory store therefore stays for the demo, **`revisable-por-miguel`**: switching to PGlite
needs a measured first-load time in a service worker, not a size exception.

Other facts of the demo:

- It weighs **41.6 KB gzip** in total after the review fixes (rebuilt with `make demo` on
  2026-11-21; Node zlib level 9, 1 KB = 1,000 bytes): `sw.js` 19.5 KB, seed 14.7 KB, the rest
  page, script, stylesheet and `_headers`. It was 36.6 KB before; the increase is the service
  worker's request-body validation against the vendored schemas (`adapters/sw/schema.ts`) and
  the `_headers` file with the security headers (`apps/browser-demo/public/_headers`).
- The domain and application needed no change to run in the browser; Node-only imports in the
  technical platform (`node:crypto`) are replaced by a small shim at build time, tested against
  Node's output. The domain requires the global `Temporal` (Chrome/Edge 144+, Firefox 139+).
- The tab ignores `Idempotency-Key` (I10): there is no network hop to retry over and its memory
  store dies with the worker; a test pins that the key is ignored (architecture review m6).

Consequence: "the same core runs on Postgres, in memory and in your browser tab" holds for the
core; in the tab it runs on the memory adapter. The memory store's copy-per-unit is a known cost
of the simple snapshot rollback, acceptable for tests and the demo, not for bulk loads.

## Validation

`make ci`; Docker phase D1 and D2 when authorized.
