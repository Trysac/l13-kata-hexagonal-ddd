# Resolution of the 2026-11-21 reviews

How each finding of the three final reviews was resolved or justified (protocol §9.5). Fixed
findings name the commit and the regression test, which failed before the fix unless marked.
Reviews: [code](2026-11-21-code.md) · [security](2026-11-21-security.md) ·
[architecture + spec](2026-11-21-architecture-spec.md).

## Code review

| Id | Resolution | Evidence |
|---|---|---|
| B1 reserved handle re-claimed | Fixed: `assertClaimableHandle` runs in `claimHandle` before the lookup result is used; judgeType, then handle, then role, as the control | `97582e6`; `test/core-review-fixes.test.ts` "code-B1" (both roles, all three apps), `aggregates.test.ts` |
| M1 dispatcher poisoned by one failure | Fixed: the chain continues on a settled promise; a failed run stops before marking, the next dispatch retries | `97582e6`; `adapters/notifications/test/dispatcher.test.ts` |
| M2 sw adapter copy without validation or parity | Fixed: request bodies validated against the vendored schemas by a small eval-free interpreter (same pointers as Ajv, 45 cases); a parity test compares the 21 routes with REST (method, path, auth, schema) | `da62a9d`; `adapters/sw/test/schema.test.ts`, `apps/browser-demo/test/sw-adapter.test.ts` |
| m1 memory outbox reads outside the queue | Fixed: `after`, `undispatched`, `markDispatched` go through the unit-of-work queue | `97582e6`; `adapters/memory/test/memory-store.test.ts` |
| m2 SQL ballot without version | Fixed: `ballots.version` and the `versioned()` helper; contract stale-save cases for teams, submissions and ballots, which also exposed a dropped stale submission revision in SQL (fixed) | `97582e6`; `unit-of-work.contract.ts` |
| m3 hexagonal idempotency in memory | Justified: the hexagonal server keeps the in-memory store on both stores; a restart forgets keys. Recorded in ADR-0007 as a known asymmetry with the control | ADR-0007 |
| m4 409 concurrent-modification cached | Fixed: never stored under a key | `97582e6`; "code-m4" test |
| m5 failed demo seed memoized | Fixed: a rejected fetch is forgotten; `restart()` recovers | `da62a9d`; `apps/browser-demo/test/runtime.test.ts` |
| m6 publishResults reads teams one by one | Fixed: one `teams.byIds` | `97582e6`; `packages/application/test/review-fixes.test.ts` |
| n1 bytes vs characters | Fixed: the limit counts bytes | `da62a9d` |
| n2 sw tokens never expire | Fixed: they expire after `expiresIn` | `da62a9d` |
| n3 GraphQL decides by message text | Fixed: `NotFoundError` with a `subject` | `97582e6` |
| n4 `JamRepository.byId` throws | Kept: every caller needs the jam; documented in the port | — |
| n5 32-bit pseudonym collisions | Justified: the spec fixes the pseudonym format; recorded in SECURITY known limits | SECURITY.md |
| n6 webhook delivery ids restart | Kept: ids are unique per process run and only used in the test-mode capture | — |

## Security review

| Id | Resolution | Evidence |
|---|---|---|
| M1 exponential GraphQL validation | Fixed: per-fragment memoization, walk stops at limit + 1, parser `maxTokens` 2,000; a 30-fragment doubling chain is rejected in about 18 ms (before: did not finish in 2 min). The error text no longer carries the measured value | `97582e6`; `test/core-review-fixes.test.ts` "sec-M1" |
| M2 GraphQL replays keep a deleted handle | Fixed: GraphQL reads are not stored under a key (mutations still are, except those failing with concurrent-modification); the `handle-taken` detail no longer echoes the handle (both implementations); the CS5 test flags the handle alone, JWT payloads included, with a GraphQL `members { handle }` case | `97582e6`; `test/cs5-idempotency-cache.test.ts` |
| m1 erasure behind webhook delivery | Fixed: the cache pseudonymizer runs first; webhook deliveries are queued off the dispatcher chain (4 in flight, 1,000 waiting, overflow counted); a slow target no longer delays the 2 s window | `97582e6`; "sec-m1" test, `webhook.test.ts` |
| m2 test mode accepts cross-site requests | Fixed: in test mode only a local `Host` and `Origin` are served (403 otherwise) and test POST bodies must be JSON; production mode unchanged | `97582e6`; "sec-m2" tests |
| m3 webhook redirects followed | Fixed: `redirect: "manual"`, a 3xx is a failed attempt, both implementations | `97582e6`; "sec-m3" test (local 307, zero hits on the target) |
| m4 idempotency cache bounded by count only | Fixed for the hexagonal store (32 MiB and 10,000 entries); the control's SQL table stays bounded by the 24 h TTL (recorded in SECURITY) | `97582e6`; "sec-m4" test |
| n1 owner identity in file contents | For Miguel before any visibility change: listed in the handoff checklist | handoff |
| n2 dispatcher poisoned | Same fix as code M1 | `97582e6` |
| n3 traceparent echoed unvalidated | Fixed | `97582e6` |
| n4 pre-push reads the wrong refs | Fixed: decides from the refs on stdin; unknown or empty input runs the gate | `97582e6`; hook test against a temporary repository |
| n5 supply chain (pnpm hash, dead installers, missing script) | Fixed: `packageManager` pins pnpm 10.34.9 with its registry sha512; unused installers removed from `scripts/lib/tools.ts`; `CLAUDE.md` describes how the spec is vendored | `06528ac` |
| n6 no headers for the static demo | Fixed: `_headers` with a strict CSP (no eval, no inline), nosniff, no-referrer, restrictive Permissions-Policy | `da62a9d`; `apps/browser-demo/test/headers.test.ts` |
| n7 SECURITY overstates validation | Fixed in SECURITY.md | SECURITY.md |

## Architecture + spec review

| Id | Resolution | Evidence |
|---|---|---|
| B1 §9 items open | Closed at release: devlog sessions and phases, evidence, development report, reviews, tag v1.0.0 | release commit |
| M1 Clean rule set weaker than ADR-0003 | Fixed: the Clean set has its own nine rules (entities import nothing, use cases only entities, independent interface adapters pointing inwards, the platform as a driver library, control isolation, no cycles); `packages/shared` is classified as a project-local driver library in Frameworks & Drivers | `06528ac`; `test/dependency-rules.test.ts` (12 planted violations reported by both sets) |
| M2 ballot versions in SQL | Same fix as code m2 | `97582e6` |
| M3 README tables drift from their sources | Fixed: `scripts/readme-tables.ts` generates the measurement tables from the metrics files with their commit; `make ci` fails when they are stale; latency as median and IQR over 5 runs | `06528ac` |
| M4 benefit not measured against the control | Justified: the README states that the delivery and persistence benefit is shown on the hexagonal side only and not measured against the control; a delivery change on both is a follow-up | README, ADR-0009 |
| M5 mutation score and coverage gate | Core line coverage >= 90 % gated in `make ci` (95.66 % today); StrykerJS on the domain (`make mutation`, ~4 min); first score 78.80 %, then domain tests added | `06528ac`; score in `metrics/kata-metrics.json` |
| M6 ADR-0006 rationale (gzip vs brotli) | ADR-0006 corrected: PGlite fits under 4 MB with brotli; the memory store stays because of the seed replay and startup cost, `revisable-por-miguel` | ADR-0006 |
| M7 two author identities | Recorded in the handoff checklist without spelling the addresses; rewriting history is for the end of the programme (owner's decision) | handoff |
| M8 tracking does not show owner items | Fixed in `STATE.md` and `odd/tasks/l13.md` | release commit |
| m1 LOC with the memory adapter | Fixed: the size table reports the hexagonal side with and without the memory adapter | `06528ac` |
| m2 context attribution asymmetric | Recorded in ADR-0009 | ADR-0009 |
| m3 `base: "main"` in CS metrics | Fixed: resolved base and head SHAs stored; CS1-CS5 re-measured with identical numbers | `06528ac` |
| m4 cycle claim overstated | README rephrased | README |
| m5 ownership rules in use cases | Fixed: `Team.assertMayAdd`, `Submission.assertMayChange`; behaviour unchanged | `97582e6` |
| m6 sw drops I10 | Decided and documented: the tab has no network hop to retry over and its memory store dies with the worker; a test pins that the key is ignored | `da62a9d` |
| m7 vote-order property | Added (it already held: no RED) | `97582e6`; `scoring.test.ts` |
| m8 R2-comun §10 documents | `docs/ARCHITECTURE.md`, `docs/CHANGE-SCENARIOS.md`, `docs/RUNBOOK.md` added | docs |
| m9 rate limiter, SBOM, Dependabot | Recorded in SECURITY known limits (local demo; for the Docker phase) | SECURITY.md |
| m10 `portfolio.yaml` public | Set to private, status in progress | `portfolio.yaml` |
| m11 framework versions without an ADR | ADR-0010 framework versions | ADR-0010 |
| nits | `X-Consistency` (not required for strong reads), ADR-0004 wording ("same number and types"), `mirador.yaml` phase updated | docs |
