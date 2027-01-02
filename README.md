# Kata hexagonal + DDD — one KataJam core, measured against a layered control

> **Thesis:** ports let the delivery (REST, GraphQL, the browser) and the persistence (PGlite,
> memory, PostgreSQL) change without touching the domain, and that has a cost in lines and files.
> This repository builds the same contract twice, hexagonal + tactical DDD and a plain layered
> control, applies the same five business changes to both and publishes what each one cost.

[Español](README.es.md) · License: MIT · Spec `spec-v1.0.0` · Local gate: `make ci` (no CI minutes are used)

KataJam is a platform to run game jams: phases with deadlines, a hidden theme, teams, versioned
submissions with an AI-use declaration, weighted ratings with conflicts of interest and a
Bayesian ranking that is published once. The contract (OpenAPI, AsyncAPI, GraphQL SDL, 46 Hurl
scenarios, change scenarios CS1-CS5) is vendored read-only from
[`r2-katajam-spec`](vendor/katajam-spec/) at `spec-v1.0.0`.

> The figures below are valid for this domain, this volume and one local development PC
> (Intel Core Ultra 7 258V, 8 vCPU, 32 GB, shared with other work). They are single runs; no
> variance is published yet.

## How to verify

```sh
make setup       # pinned dependencies, vendored Hurl, pre-push hook
make ci          # format, lint, types, dependency rules, tests + coverage, KataJam suite on both apps, gitleaks, audit, osv, semgrep
```

Closure notes: `docs/security-notes.md`. Evidence of each run: `devlog/ci.jsonl`.

## Browser demo

The same domain and use cases run inside your browser tab: a service worker adapter
(`adapters/sw`) answers `/api/v1/*` of its own origin from the core on the memory store, seeded
with one jam. Nothing leaves the tab; a reload resets it. 41.7 KB gzip in total (measured 2026-12-26); the seed
replays in about 1.2 s. Why memory and not PGlite: [ADR-0006](docs/adr/0006-pglite-instead-of-docker-postgres.md).

Run it locally: `make demo` then `make demo-serve`, open `http://127.0.0.1:21320/`, sign in as a
judge, open a submission and cast a rating. Requires Chrome/Edge 144+ or Firefox 139+ (Temporal).
Public demo: <https://kata-hexagonal-ddd.josemiguelgomez.dev>.

## Run it

| Command | What it does |
|---|---|
| `make setup` | Installs dependencies, the pinned Hurl binary and the `pre-push` hook |
| `make ci` | Format, lint, types, both dependency rule sets, unit/property/contract tests with coverage, the full acceptance suite on both implementations, gitleaks, audit, OSV, Semgrep |
| `make server` | Hexagonal server on `127.0.0.1:21300` in test mode (`STORE=memory` for the in-memory adapter) |
| `make control` | Layered control on `127.0.0.1:21310` in test mode |
| `make conformance APP=hexagonal` · `APP=control` | The 46 base scenarios plus the prod-mode check against one implementation |
| `node scripts/conformance.ts --app hexagonal --suite all` | Base suite and the 13 change-scenario files, every event validated |
| `node scripts/kata-metrics.ts [--suite-timing]` | Recomputes `metrics/kata-metrics*.json` and `metrics/l13-comparison.json` |

Ports: 21300 (kata), 21310 (control), 21320 (browser demo), all on `127.0.0.1`. Node 26 or later is
required (the domain uses the global `Temporal`). `make ci` needs no Docker; its database is PGlite
(PostgreSQL compiled to WASM, ADR-0006).

## Architecture

```mermaid
flowchart LR
  subgraph Primary adapters
    REST[REST · Fastify 5] --> UC
    GQL[GraphQL · Yoga 6] --> UC
    SW[Service worker · browser] --> UC
  end
  subgraph Core
    UC[application · use cases, ports, permissions, views] --> DOM[domain · aggregates, invariants, events]
  end
  subgraph Secondary adapters
    UC --> SQL[(SQL · Kysely on PGlite / PostgreSQL)]
    UC --> MEM[(Memory)]
    UC --> OUT[Outbox dispatcher] --> NOTI[Webhook HMAC · e-mail log · cache pseudonymizer]
  end
  CTRL[apps/control-layered · routes → services → repositories] -.same contract, same schema.-> SQL
  SHARED[packages/shared · chassis, tokens, schema] -.technical only.-> REST
  SHARED -.-> CTRL
```

| Path | Role |
|---|---|
| `packages/domain` | Aggregates Jam, Team, Submission, Ballot, ResultSheet, WebhookSubscription, User; imports nothing but itself |
| `packages/application` | Use cases, driven ports, permission table, views; imports only the domain |
| `adapters/{rest,graphql,sw}` | Primary adapters |
| `adapters/{sql,memory,notifications}` | Secondary adapters; `sql` and `memory` pass the same port contract suite |
| `apps/server` | Composition root of the hexagonal server |
| `apps/control-layered` | The control: routes, services, Kysely repositories, no ports |
| `packages/shared` | Technical platform used by both (ADR-0007) |

The rules are enforced in `make ci` by [`.dependency-cruiser.cjs`](.dependency-cruiser.cjs)
(hexagonal names) and [`.dependency-cruiser.clean.cjs`](.dependency-cruiser.clean.cjs) (Clean
Architecture names, ADR-0003). Decisions: [`docs/adr/`](docs/adr/).

## Hexagonal vs control

Sources: `metrics/l13-comparison.json` and `metrics/kata-metrics*.json` (written by
`node scripts/kata-metrics.ts`; the commit is printed under each generated table),
`metrics/cs/cs1.json`…`cs5.json` (written by
`scripts/cs-measure.ts` from each change diff). LOC = code lines without blanks or comment-only
lines, tests excluded.

### Size

<!-- readme-tables:size:start (generated by scripts/readme-tables.ts; do not edit) -->

|  | Hexagonal | Control |
|---|---|---|
| Code LOC, same features as the control (REST, SQL, memory, outbox, webhooks) | 3,501 in 21 files | 2,204 in 11 files |
| Same, without the in-memory adapter (the control has no memory store) | 3,192 in 20 files | 2,204 in 11 files |
| of which domain / application | 1,124 / 756 | — (rules live in 8 service files, 1,145) |
| of which adapters / composition | 1,508 / 113 | routes 385 · repositories 606 · composition 68 |
| GraphQL adapter (the control has none) | 304 | — |
| "Ceremony": ports + mappers + views + wiring | **432** (101 + 126 + 92 + 113) | **162** (0 + 0 + 94 + 68) |
| Test code | 2,929 lines in 13 files | 0 (acceptance suite only) |
| Shared technical platform (both use it) | 983 TS + 151 SQL | same |
| Dependency-rule violations, both rule sets | 0 | 0 |

<sub>Generated from the metrics files measured at commit `73c0465` (2026-11-21T08:34:55Z).</sub>

<!-- readme-tables:size:end -->

The browser adapter and demo are counted apart in `metrics/l13-comparison.json`.

### Change scenarios

<!-- readme-tables:change-scenarios:start (generated by scripts/readme-tables.ts; do not edit) -->

| CS | Change | Hexagonal files (+/−) | Control files (+/−) | Tests broken (hex / control) | Contexts (hex / control) |
|---|---|---|---|---|---|
| CS1 | AI-usage criterion | 6 (+38/−8) | 3 (+25/−3) | 0 / 0 | evaluation, jams, submissions / evaluation, jams |
| CS2 | Judge weight by judge type | 9 (+88/−27) | 4 (+52/−9) | 2 / 0 | evaluation, identity, jams / evaluation, jams |
| CS3 | HMAC-signed webhook | 9 (+352/−4) | 6 (+217/−3) | 0 / 0 | notifications / notifications |
| CS4 | Deadline extension across time zones | 7 (+116/−3) | 3 (+93/−2) | 0 / 0 | jams / jams |
| CS5 | Participant deletion (I9) | 9 (+177/−19) | 4 (+168/−12) | 2 / 0 | identity, teams / teams |
| **Total** |  | **40 (+771/−61)** | **20 (+555/−29)** | **4 / 0** |  |

Hexagonal files by layer over the 5 scenarios: domain 12, application 13, adapters 13, composition 2.

<sub>Generated from the metrics files measured at commit `73c0465` (2026-11-21T08:34:55Z).</sub>

<!-- readme-tables:change-scenarios:end -->

Shared-platform changes (schema, chassis) are counted apart in each
`metrics/cs/*.json` and charged to neither side. Each scenario was applied by one writer agent,
hexagonal side first, and passed `make ci` on the first attempt except CS5 (2 attempts).

### Other measurements

<!-- readme-tables:other:start (generated by scripts/readme-tables.ts; do not edit) -->

| Measurement | Result | Source |
|---|---|---|
| Full acceptance suite (59 files, test and prod mode), hexagonal on memory | 3.8 s | `metrics/l13-comparison.json` `acceptanceSuite` |
| Same, hexagonal on PGlite / control on PGlite | 12.7 s / 11.9 s | same |
| "Submission detail" screen, REST | 2 requests, 1,271 response bytes (555 of them the generated cover SVG) | `submissionDetailScreen` |
| Same screen, GraphQL | 1 request, 415 response bytes, 242 request bytes | same |
| In-process p50 / p95 in ms, REST vs GraphQL: median (IQR) of 5 runs of 200 sequential screens, no network | 8.9 (IQR 0.5) / 12.6 (IQR 3.2) vs 6.8 (IQR 0.3) / 10.3 (IQR 0.4) | same; not a load figure |
| SQL data statements: submission detail / jam page with N submissions | 4 / 6 for N = 2 and 8 | `test/graphql-on-sql.test.ts` |
| Line coverage: domain / application / whole hexagonal side | 100.00 % / 91.67 % / 93.65 % | `metrics/l13-comparison.json` `coverage` |
| Domain mutation score (StrykerJS) | 93.44 % (784 detected, 54 survived, 1 without coverage) | `metrics/l13-comparison.json` `mutation` |
| CloudEvents validated over the full suite | 473 per implementation, 14 of 14 types, 0 invalid | `metrics/kata-metrics.json` `r2.conformance` |

<sub>Generated from the metrics files measured at commit `73c0465` (2026-11-21T08:34:55Z).</sub>

<!-- readme-tables:other:end -->

p95 under load, RSS, cold start and image size wait for the Docker phase (see below); they are
listed under `pending` in `metrics/kata-metrics.json`.

## What the numbers say

- **The rules found a real defect in the control on day one.** dependency-cruiser reported a
  service cycle (`jam-service` ↔ `results-service`): in layers, nothing stops services from
  calling each other (devlog E105). The hexagonal side did not form it, partly by construction:
  its application layer is a single use-case module that settles the phase consequences, and the
  domain has no outward imports; the rules forbid outward arrows, not cycles between contexts
  inside the domain.
- **The benefit side is shown, not measured against the control.** CS1-CS5 are business-rule
  changes, so they measure the cost of the ports. Changing the delivery (GraphQL, the browser) and
  the persistence (memory, PGlite) was done on the hexagonal side only, without touching the
  domain; the control never received those adapters, so their cost there is not measured
  (ADR-0009).
- **The N+1 was not GraphQL's.** Adding GraphQL exposed one team per submission, one user per
  member and one jam per row, but those loops were in the use cases REST already used. The fix
  went into the ports (batch loads), so both adapters got it (ADR-0005). The jam page stays at 6
  statements, above the sheet's 4, because each use case reloads the jam.
- **Each business change cost the hexagonal side about twice the files and 1.4 times the lines.**
  The rule lives where its data lives (CS1: the jam knows the criteria, the submission knows the
  AI use, the ballot asks both), and every new field crosses domain, application and the SQL
  mapping. The control put CS2's judge-type rule in `routes.ts`, next to the demo-token rule,
  because there was no user service: layers let a rule land in the controller.
- **The only broken tests were the hexagonal port contracts**, when a value object gained a field
  (CS2 `judgeType`, CS5 `deleted`). The control broke none because it has no tests of its own; it
  relies on the acceptance suite, which both pass. The hexagonal side also added 1,032 lines of
  tests across the five scenarios; the control added none.
- **CS5 showed that a cache is a projection.** Erasing a participant left the handle inside the
  stored idempotent responses, JWT payloads included, in both implementations; an independent
  verifier found it (devlog E112). The hexagonal fix is one more notifier on `ParticipantDeleted`;
  the control does it in the same transaction.
- **Ceremony is real and bounded:** 430 code lines of ports, mappers, views and wiring against
  162 in the control; in exchange, the same core runs on memory (3.8 s for the whole suite) and on
  PGlite (12.7 s) without a line of domain change.

## When NOT to use hexagonal

- **CRUD without rules.** If the requests map to tables and back, the ports and mappers are pure
  cost: here they are 430 code lines before any rule.
- **One person with a short deadline.** The control reached green with half the files per
  change. Its weakness (rules landing in controllers, services calling each other) shows up over
  time and with more people, not in the first weeks.
- **When nothing will change the delivery or the persistence.** The measured benefit here is that
  the same core runs on REST, GraphQL, memory, PGlite and the browser. If you will only ever have
  one REST API on one database, you pay the ceremony and the broken contract tests (4 in five
  changes) without using what they buy.
- What the numbers do **not** show yet: the cost of a change made by someone new to the code,
  and the runtime cost under load. Both are open.

## Docker phase

`make docker-phase` (2026-12-26, Linux): the whole acceptance suite passes on both implementations
over PostgreSQL 17 (compose), the port contract passes on PostgreSQL with Testcontainers, the SMTP
notifier delivers to Mailpit and the HTTP traces reach Jaeger. `make docker-load` runs the
`judging-rush` load (D4). Run at full size on v1.1.2 (2027-01-01, 200 users, median of five 5-minute runs each, no
errors): layered control 154.5 requests/s, p95 1.62 s; hexagonal 202.6 requests/s, p95 1.16 s. Neither side meets
the latency thresholds of the profile on this laptop ([`evidence/2027-01-01/`](evidence/2027-01-01/README.md)).
It was not so at first: on v1.1.0 the hexagonal side gave 26.5 requests/s with p95 13.2 s
([`evidence/2026-12-29/`](evidence/2026-12-29/README.md)), fixed in 1.1.1, and a night run of 1.1.1 then lost its server
to a memory leak under load, fixed in 1.1.2 ([`evidence/2026-12-30/`](evidence/2026-12-30/README.md)).
Delivered outbox events are removed after `KATAJAM_OUTBOX_RETENTION_SECONDS` (one day by default, 900 s
in `compose.yaml`).
Status:
[`odd/tasks/docker-phase.md`](odd/tasks/docker-phase.md).

## More

[ADRs](docs/adr/) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) ·
[Deploy](docs/deploy.md) · [Development log](devlog/journal.md) · Manifests
[`katajam.impl.yaml`](katajam.impl.yaml), [`katajam.impl.control.yaml`](katajam.impl.control.yaml)
