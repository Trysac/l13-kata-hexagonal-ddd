# ADR-0010: Framework versions differ from the sheets

- Status: accepted
- Date: 2026-11-21
- Deciders: L13 principal engineer (agent) · `revisable-por-miguel` (family stack versions)

## Context and problem statement

The L13 sheet fixes the stack as "TypeScript 5 · Node.js 24 · Fastify 5 · GraphQL Yoga 5 · Kysely
· PostgreSQL 17 · PGlite · Vite", and R2-comun §8 fixes the family stack ("TypeScript 5.x sobre
Node.js 24 LTS", `pnpm` 10, Fastify 5, Kysely, PostgreSQL 17, Vitest 3; Vite 7 for frontends),
adding that every major version is confirmed at build time ("por verificar"). R2-comun §7 names
`dependency-cruiser` 16.x, Vitest 3 and StrykerJS 9 for the metrics. Wave-2 §2.8 asks for the
versions actually used to be recorded in an ADR (architecture review m11).

## Decision drivers

- Use the current major of each tool when the kata starts, as the sheets' "por verificar" allows.
- Keep the measured variable the architecture: both implementations share one lockfile, so a
  version never differs between them.
- Record each difference with its reason when the journal or the lockfile gives one.

## Decision

The versions in use, read from `package.json` and `pnpm-lock.yaml` (resolved versions) and from
`node --version` on the build machine, on 2026-11-21:

| Tool | Sheets | Used | Reason |
|---|---|---|---|
| Node.js | 24 LTS | 26.13.0 at run time; `engines` `>=24`, `@types/node` 24 | The build machine runs Node 26; the code targets 24 and later (`engines`). Not given in the journal. |
| TypeScript | 5 / 5.x | `typescript` 6.0.3 for tooling; `typescript7` (`npm:typescript@7.0.2`) as the type checker (`make typecheck`, `scripts/ci.sh`) | `typescript-eslint` 8.73.0 accepts only `typescript >=4.8.4 <6.1.0` (peer range in `pnpm-lock.yaml`), so the linter needs TypeScript 6; type checking runs on TypeScript 7. |
| Fastify | 5 | 5.12.8 | Same major. |
| GraphQL Yoga | 5 | 6.1.0 (graphql-js 16.15.0, DataLoader 2.2.3) | The current major when the adapter was written (ADR-0005; devlog journal, T7). |
| Kysely | unversioned | 0.29.9 | Current release; `kysely-pglite` does not support it, hence the own dialect (ADR-0006, devlog E101). |
| PGlite | unversioned | `@electric-sql/pglite` 0.5.17 | Current release (ADR-0006). |
| PostgreSQL | 17 | not run yet | Docker phase D1 (`odd/tasks/docker-phase.md`); PGlite stands in. |
| Vite | 7 (frontends) | 8.3.8 | Current major for the browser demo build. Not given in the journal. |
| Vitest | 3 | 5.1.1 (`@vitest/coverage-v8` 5.1.1) | Current major. Not given in the journal. |
| dependency-cruiser | 16.x | 18.8.0 | Current major. Not given in the journal. |
| StrykerJS | 9 | `@stryker-mutator/core` and `vitest-runner` 10.1.1 | Added after the reviews (architecture review M5) at the current major. Not given in the journal. |
| pnpm | 10 | 10.34.9 (`packageManager`) | Same major. |
| Hurl | — | 8.1.0, pinned by the vendored spec (`vendor/katajam-spec/scripts/lib/tools.ts`) | The contract owns it. |

Where the reason says "Not given in the journal", the journal records no reason beyond taking the
current major; nothing is inferred here.

## Consequences

- Good: one lockfile for both implementations, so no comparison figure mixes versions.
- Bad: the family's other R2 katas may pin the sheet versions; cross-kata comparisons of build
  time or bundle size must check the versions first.
- Bad: two TypeScript packages are installed (6 for the linter's parser, 7 for the checker); if
  `typescript-eslint` accepts TypeScript 7, the `typescript` 6 entry can go.
- If Miguel overrules this, pin the sheet majors in `package.json`, regenerate the lockfile and
  re-run `make ci` and the metrics (`scripts/kata-metrics.ts`).

## Validation

`node -e "console.log(require('./package.json').devDependencies)"`, `pnpm-lock.yaml`, `make ci`.
