# Changelog

All notable changes to this kata. Versions follow semver; the KataJam contract it implements is
pinned in `kata.config.json` (`spec-v1.0.0`).

## [Unreleased]

### Documentation
- Full `judging-rush` run of 1.1.2: control 154.5 requests/s, p95 1.62 s; hexagonal 202.6 requests/s, p95 1.16 s (`evidence/2027-01-01/`).

## [1.1.2] — 2026-12-30

### Fixed
- The hexagonal server ran out of heap under sustained load and exited. Every request queued one more pass of the outbox dispatcher, each pass read the whole backlog, and the backlog grew because the dispatcher shared the connection pool with the requests. Now requests that arrive during a pass add at most one more, the backlog is read in batches of 100, events are marked and webhook targets read once per batch, and on PostgreSQL the dispatcher has its own connection. New partial index `outbox_pending`.

- The outbox grew with the traffic and was never emptied. Delivered events are now removed, a batch of 1,000 at a time, once they are older than `KATAJAM_OUTBOX_RETENTION_SECONDS` (one day; 900 s in `compose.yaml`), in both implementations. `GET /__test__/events` lists what is still kept.
- Layered control: the passes that post the pending webhook deliveries overlapped, so one delivery could be posted once per concurrent request, and each pass read the whole backlog. One pass runs at a time, in batches of 100.
- Hexagonal webhooks waited in a queue of 1,000 in memory while their event was already marked dispatched: the rest of a backlog was dropped without a trace and a close lost what was queued. Deliveries are now saved in the database in the transaction that marks the event, and posted from there.
- A failed dispatch or delivery run followed by no request, or a restart, left work pending: both implementations now run one pass at start-up and one every 500 ms.
- A dead webhook receiver no longer delays the others while at most 32 receivers have pending deliveries (see the known limits); closing waits at most 5 s for the posts in hand (the control waited for the whole backlog).
- `webhook_deliveries` has partial indexes and its finished rows are removed with the same retention as the outbox. Each request carries `KataJam-Delivery-Id`, the same when it is repeated.
- The load profile renews its tokens (they last an hour) and counts errors by operation and status.

### Added
- `make docker-load` keeps the end state and the log of each server when a run fails (`<app>-failure.log`); `scripts/load.ts --only <app>`.

### Known limits
- The sender works for 32 webhooks at a time. With more dead receivers than that, a healthy one waits: 40 s with 40 dead receivers, 30 ms with 10.
- The order of the deliveries of one webhook is not guaranteed; the control posted each pass in order before.
- Mail still waits in a queue of 1,000 in memory: what does not fit, or is queued at a restart, is lost without a record.
- The pending deliveries of a dead receiver under heavy traffic can grow without a limit in the database.

## [1.1.1] — 2026-12-29

### Fixed
- The provisional leaderboard of the hexagonal core counts ratings in the database instead of loading every ballot with its scores. Short load runs: 45 to 117-144 requests/s, p95 6.7-7.4 s to 1.8-2.2 s (`evidence/2026-12-29/`).
- Simultaneous votes of one rater on one submission answer 201 once and 200 for the rest, as the contract says, instead of `409 concurrent-modification` for most of them. The control had the same fault in another shape: several 201 for one rating.
- Voting, withdrawing and declaring a conflict of interest on one submission take turns, in both implementations: a conflict never ends with the rating still stored. In the control a first vote sent with the declaration kept both.
- A rating that is being written when judging ends is included in the final results: the close waits for it.
- Requests in parallel with one `Idempotency-Key` perform the side effect once (`domain.md` §8); in 1.1.0 several of them could perform it.
- On PostgreSQL a request waits at most 5 s for a lock, then answers 500 `internal` and can be repeated; it waited without limit before.

### Known limits
- The idempotency store is in memory in the hexagonal core, and in both implementations the response is stored after the unit of work commits: if the process dies in between, repeating the key performs the side effect again.

## [1.1.0] — 2026-12-27

### Added
- Docker phase D1-D3: PostgreSQL 17 (`STORE=postgres`, `DATABASE_URL`), compose file, port contract on Testcontainers, SMTP notifier (`SMTP_URL`) checked against Mailpit, HTTP traces over OTLP checked against Jaeger, and the `judging-rush` load runner (D4, not run at full size yet).
- Race tests on PostgreSQL for both implementations (`test-docker/races-postgres.test.ts`), and a port contract in which eight units compete for each unique key.

### Changed
- `engines` asks for Node 26: the domain needs the global `Temporal`, which Node 24 does not have.
- The load runner calls the first-vote race exact only when one rating is stored and no request got a 5xx; it keeps the answers per status. It also waits for `/healthz` before it starts.
- ADR-0004 and the dispatcher no longer announce `SKIP LOCKED`, which was never added: one instance dispatches.

### Fixed
- A mail server that is down no longer stops the other notifiers. Mail has its own bounded queue with retries, so webhooks and the CS5 cache erasure go on.
- Simultaneous requests for one unique key (first vote, handle, slug, team name, membership, submission, conflict) no longer answer 500 in either implementation: one wins, the others get a 409. A login that loses the race finds the user the other one created and answers 200.
- Reads that arrive together when a scheduled transition is due all answer 200, and the transition and its results are published once. The control locks the jam row; the hexagonal core repeats a query that lost the race.
- The servers survive a restart of PostgreSQL: a lost connection was an unhandled `error` event that ended the process.
- Publishing results twice no longer raises a unique violation inside the unit of work (on PostgreSQL it aborted the whole transaction).

## [1.0.3] — 2026-12-16

### Security
- Overrides for three transitive packages of the development chain (`qs`, `minimatch`, `cross-spawn`), explained in `docs/security-notes.md`. The runtime dependencies did not change.

## [1.0.2] — 2026-11-22

### Fixed
- The demo's Content-Security-Policy (`apps/browser-demo/public/_headers`) allows Cloudflare Web Analytics, the cookieless beacon that Cloudflare Pages injects into every page: `script-src` adds `https://static.cloudflareinsights.com` and `connect-src` adds `https://cloudflareinsights.com`. Nothing else is loosened; `apps/browser-demo/test/headers.test.ts` pins both hosts.

## [1.0.1] — 2026-11-22

### Added
- Public browser demo on Cloudflare Pages: https://kata-hexagonal-ddd.josemiguelgomez.dev (`make demo` output; the service worker runs the core on the in-memory store, no server).
- `portfolio.yaml` `links.demo` points to it.

## [1.0.0] — 2026-11-21

### Added
- Browser demo: a service worker adapter (`adapters/sw`) serves `/api/v1/*` of its origin from the
  unchanged core on the memory store, seeded with one jam (36.6 KB gzip; PGlite exceeds the 4 MB
  budget, ADR-0006).
- Hexagonal + tactical DDD modular monolith: six KataJam contexts as modules; aggregates Jam,
  Team, Submission, Ballot, ResultSheet, WebhookSubscription and User with optimistic versions;
  domain property tests (ranking invariant to vote order, Bayesian bounds, CS4 time-zone shifts).
- Application layer with use cases, driven ports, one permission table for REST and GraphQL,
  and views; a port contract suite run against the memory and the SQL adapters.
- Adapters: REST (spec OpenAPI), GraphQL Yoga 6 with batch loads and own depth (6) and cost
  (1,000) rules, SQL on PGlite through an own Kysely dialect, memory, an in-process transactional
  outbox with notifiers (webhook HMAC, e-mail log, idempotency-cache pseudonymizer).
- Layered control (`apps/control-layered`): the same routes and rules in routes, services and
  Kysely repositories, built first.
- Change scenarios CS1-CS5 applied to both implementations and measured from their diffs
  (`metrics/cs/`).
- Both implementations pass the vendored suite: 46 base scenarios, 13 change-scenario files and
  the prod-mode check, with 473 valid CloudEvents of 14 types.
- Dependency rules with hexagonal names and with Clean Architecture names, both in `make ci`.
- `scripts/kata-metrics.ts`: `metrics/kata-metrics.json` and `metrics/kata-metrics.control.json`
  (kata-metrics.v1) and `metrics/l13-comparison.json` (size, ceremony, per-CS layers, coverage,
  acceptance-suite timing, REST vs GraphQL on the submission detail screen).
- Manifests `katajam.impl.yaml` and `katajam.impl.control.yaml` (r2-impl.v1) and `portfolio.yaml`.
- ADRs 0001-0009, README in English and Spanish, security policy, deploy notes and the handoff
  checklist.

### Not included (Docker phase, `needs-miguel`)
- PostgreSQL 17, Testcontainers, Mailpit, Jaeger and the `judging-rush` load runs
  (`odd/tasks/docker-phase.md`).
