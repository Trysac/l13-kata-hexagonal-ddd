# Security policy

## Scope

This repository contains two implementations of the KataJam contract (a hexagonal kata and a
layered control) and a browser demo. Nothing is deployed as a service: both servers are local
test harnesses bound to `127.0.0.1`. There are no secrets in the repository and no real data;
the seed is synthetic (`@example.test`).

## Reporting

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security
advisories) on this repository. Do not open a public issue for a vulnerability.

## Controls in `make ci`

gitleaks (secrets), `pnpm audit` and OSV-Scanner (dependencies), Semgrep (`p/typescript`,
`p/nodejs`), signed opaque cursors, a 256 KiB body limit counted in bytes, JSON-only bodies on
schema routes, authorization in the application layer with one permission table for REST,
GraphQL and the service worker, GraphQL depth (6) and cost (1,000) limits with introspection off
outside test mode, and dependency rules that keep the core free of infrastructure.

**Schema validation.** Every REST request body that has a schema in the vendored spec is
validated with Ajv (415 for a non-JSON body, 400 with pointers for an invalid one). The
service-worker adapter of the browser demo validates the same bodies against the same vendored
schemas with a small eval-free interpreter (`adapters/sw/schema.ts`, checked against Ajv by
`adapters/sw/test/schema.test.ts`), and a parity test compares its 21 routes with REST (method,
path, auth, schema; `apps/browser-demo/test/sw-adapter.test.ts`). **Not schema-validated:**
`POST /graphql` (the GraphQL schema and the depth, cost and parser-token limits check it
instead) and the test-mode endpoints `/__test__/*` (which require a JSON body, see below).

## Fixes from the 2026-11-21 reviews

Each finding of the [code](docs/reviews/2026-11-21-code.md) and
[security](docs/reviews/2026-11-21-security.md) reviews with a security effect, and its fix
(commits `97582e6` and `da62a9d`; the full table is in
[the resolution](docs/reviews/2026-11-21-resolution.md)). Quoted test names are in
`test/core-review-fixes.test.ts`.

| Finding | Fix | Regression test |
|---|---|---|
| Security M1: exponential GraphQL validation (a 1 KB request blocked the server) | Per-fragment memoization, the walk stops at limit + 1, parser `maxTokens` 2,000; the error no longer carries the measured value ([ADR-0005](docs/adr/0005-graphql-as-an-adapter.md)) | "sec-M1" |
| Security M2: stored GraphQL replays kept a deleted handle | GraphQL reads are not stored under an `Idempotency-Key`; the `handle-taken` problem no longer echoes the handle (both implementations); the CS5 test flags the handle alone, JWT payloads included | "sec-M2", `test/cs5-idempotency-cache.test.ts` |
| Security m1: the CS5 erasure waited behind webhook delivery | The cache pseudonymizer is the first notifier; webhook deliveries leave the dispatcher chain (4 in flight, 1,000 waiting, overflow dropped and counted) ([ADR-0004](docs/adr/0004-in-process-outbox.md)) | "sec-m1", `adapters/notifications/test/webhook.test.ts` |
| Security m2: test mode accepted cross-site and DNS-rebinding requests | In test mode only a loopback `Host` and, when present, a loopback `Origin` are served (403 otherwise); test POST bodies must be JSON; production mode unchanged | "sec-m2" |
| Security m3: webhook redirects were followed | `redirect: "manual"`; a 3xx is a failed attempt, in both implementations | "sec-m3" |
| Security m4: the idempotency cache was bounded by entry count only | The hexagonal in-memory store is capped at 32 MiB and 10,000 entries; the control's SQL table stays bounded by the 24 h TTL (known limit below) | "sec-m4" |
| Security n2 and code M1: one failing notifier stopped the dispatcher for good | The chain continues on a settled promise; a failed run leaves its event undispatched for the next run | `adapters/notifications/test/dispatcher.test.ts` |
| Security n3: `traceparent` was echoed unvalidated | Echoed only when it matches the W3C format | "sec-n3" |
| Security n4: the pre-push hook read the wrong refs | It decides from the refs git passes on stdin; unknown or empty input runs the gate | "sec-n4" |
| Security n6: no headers for the static demo | `apps/browser-demo/public/_headers`: strict CSP (no eval, no inline), `nosniff`, `no-referrer`, a restrictive `Permissions-Policy` | `apps/browser-demo/test/headers.test.ts` |
| Security n7: this file overstated validation | Corrected above | — |
| Code B1: a reserved `deleted-` handle could be re-claimed | `assertClaimableHandle` runs before the lookup result is used, for every role | "code-B1" |
| Code M2: the service-worker adapter had no body validation or route parity | Validation against the vendored schemas and the parity test described above | `adapters/sw/test/schema.test.ts`, `apps/browser-demo/test/sw-adapter.test.ts` |
| Code n1 and n2: the service-worker body limit counted characters; its tokens never expired | The limit counts UTF-8 bytes; tokens expire after `expiresIn` (3,600 s) | `apps/browser-demo/test/sw-adapter.test.ts` |
| Code m4: a 409 `concurrent-modification` was replayed | Never stored under a key | "code-m4" |

Not fixed in those commits: security n5 (supply chain: pnpm fetched by version, unused
installers) is handled by the tooling changes of the same review round, and n1 (the owner's
name and organization in file contents) is an owner decision listed in the
[handoff checklist](docs/handoff/miguel-checklist.md).

## Known limits (read before deploying anything)

- **Local demo, not a service.** There is no rate limiter, no SBOM and no Dependabot, which
  R2-comun §9 asks for. Both servers are local test harnesses and the demo is a static site; the
  Docker phase did not add these controls, and they are needed before anything runs as a service.
- **Demo tokens are test-only.** `POST /api/v1/auth/demo-token` issues an ES256 token for any
  role and re-issues one for an existing handle with the same role; it is enabled whether or not
  `KATAJAM_TEST_MODE` is set, as the spec requires. The key pair is generated in memory at
  start-up and on each test reset, never stored. A public deployment must disable the endpoint or
  put it behind a real identity provider.
- **Webhook URLs (CS3) are only checked for `https`.** Redirects are not followed (a 3xx is a
  failed attempt), but private, loopback and link-local addresses are **not blocked** and there
  is no DNS-rebinding protection, so a deployed version would be open to server-side request
  forgery. Advisory for any deployment: resolve and reject private ranges, pin the resolved
  address for the request, and send through an egress proxy.
- **Webhook secrets are stored in plain text** in the `webhooks` table (and in memory), because
  HMAC signing needs the raw secret on every delivery. The secret (given by the caller or
  generated) is returned only in the creation response. A deployment should encrypt the column
  with a key held outside the database.
- **Webhook deliveries** retry 500 ms, 1 s, 2 s (4 attempts) and are then dropped, with a 5 s
  timeout per attempt; there is no dead-letter store (ADR-0004). In the hexagonal server the
  delivery queue holds at most 1,000 waiting deliveries; beyond that a new one is dropped and
  only counted, and the queue is lost on restart.
- **Idempotency stores.** The hexagonal server keeps keys in process memory (32 MiB, 10,000
  entries), so a restart forgets them. The control's `idempotency_keys` table is bounded only by
  the 24 h TTL, with no byte or per-caller cap
  ([ADR-0007](docs/adr/0007-shared-technical-platform.md)).
- **CS5 participant deletion (I9)** pseudonymizes the profile (`deleted-<8 hex>` derived from a
  SHA-256 of the id), removes the participant from teams of open jams, keeps the ratings
  anonymous, leaves published results unchanged, revokes the participant's tokens (an
  authenticated call with an old token answers 401), and rewrites the stored idempotent
  responses that contained the handle, including JWT payloads; entries that hand out a token for
  the deleted user are forgotten (devlog E112), and GraphQL reads are never stored. Known limits:
  - the pseudonym is deterministic from the participant id, so anyone who knows the id can link
    it: this is pseudonymization, not anonymization;
  - the pseudonym carries 32 bits (8 hex characters), the format the spec fixes; by the birthday
    bound two deleted participants share a pseudonym with about 1 % probability at 9,300
    deletions and 50 % at 77,000. Handles starting with `deleted-` cannot be claimed;
  - PGlite (and PostgreSQL) keep dead tuples with the old values until `VACUUM`; a deployment
    must vacuum the affected tables after an erasure and treat backups separately;
  - webhook payloads already delivered cannot be recalled (they carry ids, not handles);
  - deletion refreshes only the jams the user belonged to.
- **PGlite and PostgreSQL differ.** PGlite serializes all queries, so `make ci` says nothing about
  concurrency. The PostgreSQL adapter runs the port contract and the acceptance suite in
  `make docker-phase`; concurrency is exercised by `make docker-load` only.
- **Container phase is local.** `compose.yaml` publishes on `127.0.0.1` only, with a database
  password generated per run; the servers there run in test mode where the suite needs it. It is
  not a deployment recipe.
