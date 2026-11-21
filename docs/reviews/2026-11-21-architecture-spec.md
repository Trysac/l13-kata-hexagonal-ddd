# Architecture + spec review — l13-kata-hexagonal-ddd, 2026-11-21

Independent reviewer (subagent, read-only). Resolution of each finding: see
[2026-11-21-resolution.md](2026-11-21-resolution.md).

## Scope

- `main` @ `00e684a` ("merge: feat/demo-and-docs"); probes in a scratch clone outside the
  repository (removed afterwards).
- Architecture (dependency rules hexagonal and Clean, where business rules live, control
  isolation, ADRs vs code); metrics (reproducibility of `metrics/` and the README tables, support
  for the README conclusions); requirements: the L13 sheet and `R2-comun.md`, protocol
  `00-protocolo-comun.md` §9 and `40-ola2-maestra.md`, `odd/tasks/l13.md` S1-S12, the vendored
  contract (spec-v1.0.0). Precedence: protocol > wave-2 > sheets; the owner's later decisions
  (repositories private during development; git identity per repository) override them.

## Method

| Command | Observed |
|---|---|
| depcruise with `.dependency-cruiser.cjs` | no dependency violations (81 modules, 284 dependencies) |
| depcruise with `.dependency-cruiser.clean.cjs` | no dependency violations (81 modules, 284 dependencies) |
| Planted `adapters/rest → adapters/sql` and `packages/application → kysely` in a scratch clone | hexagonal set: 2 errors; Clean set: no violations |
| Graph extraction | domain → domain only; application → domain/application; control → itself and `packages/shared`; adapters → application, domain, `packages/shared`, npm |
| `node scripts/kata-metrics.ts --check` | 4 × ok, exit 0 |
| `node scripts/conformance.ts --app control --suite all` | conformance OK (59 scenarios + prod-mode); 473 CloudEvents, 0 invalid, 14/14 types; 15.7 s |
| `scripts/cs-measure.ts` for CS1-CS5 (base = first parent of each merge) | files, lines and contexts identical to `metrics/cs/*.json`; only the manual inputs differ |
| `scripts/kata-metrics.ts` at `00e684a` | LOC, files, ceremony (430 vs 162) and REST/GraphQL bytes (1,271 / 415) reproduce; in-process p50/p95 vary run to run |
| Coverage from `coverage/coverage-summary.json` | domain 98.05 %, application 90.87 %, hexagonal 91.18 %, control 41.24 % (equals the metrics file, not the README) |
| git | 28 commits with an institutional author address and 9 with the configured personal one; 0 `Co-Authored-By`; branches `main`, `origin/main`; no tag |

Not verified: GitHub metadata (no remote call); `make ci` end to end (last recorded run at
`00e684a` succeeded).

## Requirements traceability

### L13 sheet and odd specs

| Item | Status | Evidence |
|---|---|---|
| S1 six contexts as modules, I1-I10 | Partial | domain folders per context (+identity); one `usecases.ts` for all contexts (ADR-0001); I1-I10 pass on both |
| S1 primary adapters REST, GraphQL, SW | Met | `adapters/rest`, `adapters/graphql`, `adapters/sw` |
| S1 secondary adapters Postgres, memory, PGlite, clock, SMTP, webhook HMAC | Partial / deviation documented | SQL on PGlite only (Postgres in docker-phase D1/D2); SMTP is an e-mail log (D3); clock in `packages/shared` |
| S2 layered control, built first | Met | `apps/control-layered`; `2888b26` before `7181bc6` |
| S3 CS1-CS5 on both | Met | `metrics/cs/*.json` |
| S4 in-process outbox | Met | ADR-0004 |
| S4 `PhasePolicy` wrapping u094 | Deviation documented | ADR-0008 |
| S4 `X-Consistency: strong` | Deviation undocumented (nit) | no header; only `/meta` |
| S4 Clean ADR + second rule set | Partial | the Clean set is weaker than the ADR claims (M1) |
| S4 GraphQL Yoga + DataLoader, depth 6, cost 1,000 | Met / deviation documented | ADR-0005 |
| S5 aggregates incl. Conflict; value objects | Partial / undocumented | `Conflict` is a record; several value objects are primitives |
| S5 optimistic version on each root | Partial / undocumented | ballots unversioned in SQL (M2) |
| S6 contract suites for every port | Partial | one UnitOfWork suite; none for Clock, Notifier, EventLog |
| S7 hard dependency rules | Met | 0 violations; planted probe caught |
| S8 property tests | Partial | vote order not shuffled (m7) |
| S8 acceptance 46 + CS on both | Met | 59 + prod-mode |
| S8 GraphQL ≤ 4 SQL, cost rejection | Partial / documented | jam page 6 (ADR-0005) |
| S8 core coverage ≥ 90 % | Met, not gated | no threshold in the gate |
| S8 domain mutation ≥ 80 % | Unmet | StrykerJS not run, no ADR |
| S8 zero dependency violations | Met | — |
| S9 authorization in the application | Met | `authorization.ts` |
| S9 introspection off outside test mode | Met | tested |
| S9 SW only `/api/v1/*` of its origin | Met | tested |
| S10 impl manifests, kata-metrics, §11 extras | Met / Partial | valid; Postgres timing pending |
| S11 README table, "When NOT", ADRs | Met | ADR-0001..0009 |
| Sheet §2 demo on PGlite with the seed | Deviation documented (questionable) | M6 |
| Sheet §6 folder layout | Deviation undocumented (nit) | `adapters/{sql,memory,notifications}` |
| Sheet §13 control same quality, reviewed separately | Partial | no control tests of its own |
| S12 devlog from minute one | Partial | `sessions.jsonl`, `phases.jsonl` empty |
| S12 gate, no Docker, ports | Met | — |
| S12 seguimiento-v2 | Partial | `STATE.md` "Waiting on Miguel: none" (M8) |
| S12 reviews, v1.0.0, fork archive | Pending | — |
| S12 public at §9 | Superseded | owner decision 2026-11-21 |

### R2-comun, protocol and owner decisions

| Item | Status | Evidence |
|---|---|---|
| R2 §5 shared suite, test-mode endpoints | Met | prod-mode check |
| R2 §7 kata-metrics groups | Partial / documented | placeholders declared in `pending` |
| R2 §9 rate limiter, SBOM, Dependabot | Undocumented | m9 |
| R2 §10 ARCHITECTURE (C4), CHANGE-SCENARIOS, RUNBOOK, readme score, panel link | Unmet / undocumented | m8 |
| Protocol §2.4 no AI attribution | Met | 0 `Co-Authored-By` |
| Protocol §2.5 small commits | Partial | T3-T6 in one commit |
| Protocol §9.1 evidence | Unmet | `evidence/` empty |
| Protocol §9.3 development report | Unmet | absent |
| Protocol §9.4 odd without in-progress, needs-miguel rows | Unmet | T11 in-progress |
| Protocol §9.6 tag v1.0.0 | Partial | no tag; `package.json` 0.1.0 |
| Owner: repositories private | Partial | `portfolio.yaml` says public |
| Owner: git identity per repository | Partial / undocumented | M7 |
| Wave-2 §2.8 framework versions in an ADR | Undocumented (minor) | m11 |

## Findings

### Blocker

**B1 — Protocol §9 closure items are open**: empty `devlog/sessions.jsonl` and `phases.jsonl`,
no `docs/development-report.md`, empty `evidence/`, empty `docs/reviews/`, no `v1.0.0` tag, T11
in-progress. Expected while the reviews run; they block declaring §9. Fix: backfill sessions from
ccusage (or `token_source: "unavailable"`, never invented), add the phases, copy a clean `make ci`
to `evidence/2026-11-21/`, regenerate the report, commit the reviews, tag v1.0.0.

### Major

- **M1 — The Clean rule set is weaker than ADR-0003 says.** `.dependency-cruiser.clean.cjs:12-31`
  has three rules and reuses only the base `options`; a planted adapter→adapter import and an
  application→npm import pass it. It also tolerates adapters → `packages/shared`, which ADR-0003
  classifies as Frameworks & Drivers. Fix: add the missing rules and reclassify the shared
  platform in the ADR (or forbid and document the exception); a planted-violation test.
- **M2 — Ballot optimistic concurrency exists in memory but not in SQL**
  (`adapters/memory/memory-store.ts:282` vs `schema.sql:104-112`, `sql-store.ts:657,664`); the
  contract suite tests 409 only for jams. Fix: a `version` column, the `versioned()` helper and a
  stale-save contract case; document why `Conflict` and `User` need none.
- **M3 — The README "Other measurements" table does not match its sources**: commit `ea7afb3` vs
  `bb7fb47` in the metrics; coverage 87.55 / 89.94 % vs 90.87 / 91.18 %; latencies from another
  run. Fix: generate the table from `metrics/l13-comparison.json`; drop single-run in-process
  latency or report a median over several runs.
- **M4 — The comparison does not measure the counterfactual**: all five CS are business-rule
  changes; the delivery and persistence benefit was built only on the hexagonal side. Fix: measure
  one delivery/persistence change on both, or state that the benefit is shown but not measured.
- **M5 — Mutation score (S8) unmet without a documented reason; coverage not gated.** Fix: run
  StrykerJS on the domain or write an ADR; add coverage thresholds.
- **M6 — ADR-0006 rejected PGlite on gzip size while the target host serves brotli (3.7 MB, under
  4 MB), and the sheet's fallback threshold is 6 MB.** Fix: re-decide on the real driver.
- **M7 — The history mixes two author identities and the handoff misstates it.** Fix: state both
  addresses and the switch in the handoff and devlog; include both in the mailmap option.
- **M8 — Tracking does not show the pending owner items** (`STATE.md` "Waiting on Miguel: none";
  no needs-miguel rows in `odd/tasks/l13.md`; S12 still says public; empty Commit column).

### Minor

- m1 — "same features as the control" counts the memory adapter (298 LOC) the control lacks:
  3,129 vs 2,203 (1.42×) instead of 1.56×.
- m2 — context attribution is asymmetric: the control counts only `services/*.ts`, so CS2's rule
  in `routes.ts` adds no context; the README shows raw `identity` while kata-metrics maps it.
- m3 — `metrics/cs/*.json` record `base: "main"`, unreproducible after the merge.
- m4 — "the hexagonal core cannot form that cycle" is overstated: the application is one module.
- m5 — two ownership rules live in use cases (`usecases.ts:287`, `:331`), contradicting the
  comment in `authorization.ts:2`.
- m6 — the SW adapter silently drops I10 (`Idempotency-Key`).
- m7 — the vote-order property only reverses the submission order.
- m8 — R2-comun §10 documents missing with no deviation note.
- m9 — R2-comun §9 controls (rate limiter, SBOM, Dependabot) missing and undocumented.
- m10 — `portfolio.yaml` says `visibility: public` and `status: production-ready`.
- m11 — framework versions differ from the sheets without an ADR.

### Nit

- No `X-Consistency: strong` header.
- GraphQL `withdrawRating` decides by regex on the error message.
- ADR-0004 says "the same 473 CloudEvents": only counts and types were compared.
- The core landed in one 3,859-line commit.
- `mirador.yaml` still says `phase: F1`.

## What holds

- The thesis holds for the domain: adding GraphQL changed 0 domain files (2 port methods and 2 use
  cases); adding the browser demo changed none of domain, application, rest, sql or memory.
- The dependency rules are real and enforced in `make ci`; the hexagonal set catches planted
  violations; nothing imports the control.
- Both implementations pass the same black-box contract (59 + prod-mode, 473 valid events).
- Change-scenario diffs reproduce from git with `scripts/cs-measure.ts`; size and ceremony figures
  reproduce exactly.
- Most deviations are documented in ADRs with `revisable-por-miguel` where needed; placeholders in
  `kata-metrics*.json` are declared in `pending`.
- Authorization is centralized; introspection off outside test mode; the SW scope is tested.
- No AI attribution; only `main`; ports in 21300-21399; Docker-phase work listed with RAM.
