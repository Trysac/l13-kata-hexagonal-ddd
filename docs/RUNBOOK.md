# Runbook

How to run, test, measure and build this repository on a developer machine. There is no
deployed service (see [`deploy.md`](deploy.md)); everything below is local. Targets come from the
`Makefile` (`make help` lists them); the gate steps come from `scripts/ci.sh`.

## Prerequisites

- Node.js 24 or later (`engines` in `package.json`; the build machine runs 26.13.0, ADR-0010).
- No global pnpm needed: the `Makefile` runs `npx -y pnpm@10.34.9` (`PNPM` variable).
- For the full gate: `gitleaks`, `osv-scanner` and `semgrep` on the `PATH`. Hurl is installed by
  `make setup` at the version the vendored spec pins (8.1.0).
- `make ci` needs no Docker: PGlite runs in process (ADR-0006). `make docker-phase` (D1-D3) and
  `make docker-load` (D4) use containers with memory limits and remove them.

## Run

| What | Command | Where |
|---|---|---|
| Install dependencies, Hurl and the pre-push hook | `make setup` | — |
| Hexagonal server, test mode, PGlite | `make server` | `http://127.0.0.1:21300` |
| Hexagonal server on the memory store | `make server STORE=memory` | `http://127.0.0.1:21300` |
| Layered control, test mode | `make control` | `http://127.0.0.1:21310` |
| Browser demo build | `make demo` | `apps/browser-demo/dist` |
| Serve the built demo | `make demo-serve` | `http://127.0.0.1:21320/` |

Test mode serves only loopback clients: a request with a non-local `Host` or `Origin` gets 403,
and test-endpoint bodies must be JSON ([SECURITY.md](../SECURITY.md)). Use `127.0.0.1` or
`localhost` in the URL.

## Test

| What | Command |
|---|---|
| Full local gate (format, lint, types, dependency rules, unit + coverage, README tables, demo build, both conformance suites, secrets, audit, OSV, Semgrep); logs to `devlog/ci.jsonl` | `make ci` |
| Unit, property and port contract tests with coverage | `make test` |
| Black-box suite against one implementation | `make conformance APP=hexagonal` or `APP=control` |
| ESLint and Prettier | `make lint` |
| Type check (TypeScript 7) | `make typecheck` |
| Mutation testing of the domain (several minutes; not in `make ci`) | `make mutation` (report in `reports/mutation/`) |

The pre-push hook runs the gate unless the pushed commits only touch `devlog/`; it reads the refs
git passes on stdin (security review n4).

## Measure

| What | Command | Output |
|---|---|---|
| One change scenario from its diff | `node scripts/cs-measure.ts --cs CSn --base <merge>^1 --head <merge>^2` (plus the manual inputs) | `metrics/cs/csN.json` ([CHANGE-SCENARIOS.md](CHANGE-SCENARIOS.md)) |
| Kata metrics (size, ceremony, coverage, bytes) | `node scripts/kata-metrics.ts`; `--check` validates only | `metrics/kata-metrics.json`, `kata-metrics.control.json`, `l13-comparison.json` |
| Development report from the devlog | `make report` | `docs/development-report.md` |
| Portfolio manifest against the hub schema | `make validate-manifest` (`HUB_DIR` defaults to `../portfolio-hub`) | exit code |

In-process latencies vary from run to run; load figures wait for the Docker phase (D4).

## Common failures

From `devlog/errors.jsonl` and the sessions that produced it.

| Symptom | Cause | What to do |
|---|---|---|
| `kysely-pglite` fails to import (E101) | It does not support Kysely 0.29 | Do not add it; the own dialect is `packages/shared/src/pglite-dialect.ts` (ADR-0006) |
| Every GraphQL test fails with "Cannot use GraphQLNonNull … from another module or realm" (E107) | Two copies of graphql-js loaded under Vitest | Keep the `graphql` alias in `vitest.config.ts`; under plain Node both load the same entry |
| dependency-cruiser cannot resolve `kysely/helpers/postgres` (E110) | No condition names for package exports | Keep `exportsFields` and `conditionNames` in the config; composition-level tests live in `test/` |
| A planted npm or Node import in the domain passes the rules (E106) | `node_modules` excluded from the graph | Keep `node_modules` as `doNotFollow`, never `exclude` |
| git warns that CRLF will be replaced by LF (E111) | Scripted edits on Windows wrote CRLF; Prettier ignores `.sql` and `.md` | Edit with the editor tools, or open files with `newline=""` |
| The full seed takes about 26 s in the demo (E113) | The memory store deep-copies its state per unit of work | Expected; the demo seeds one jam (ADR-0006) |
| The desktop app's browser pane cannot register the service worker (E114) | Limitation of the embedded browser | Use a normal browser window or headless Chrome |
| A cross-origin request to a test-mode server returns 403 | Loopback-only test mode (security review m2) | Call it on `127.0.0.1` or `localhost` |
| `pnpm` fails with "Cannot find module … corepack/dist/pnpm.js" | No working global pnpm on the machine (observed 2026-11-21) | Use the `make` targets (they run pnpm through `npx`) or `node_modules/.bin/<tool>` |
