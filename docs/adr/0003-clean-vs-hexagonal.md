# ADR-0003: Clean Architecture is the same graph with other names

- Status: accepted
- Date: 2026-11-20
- Deciders: L13 principal engineer (agent)

## Context and problem statement

L13 absorbs L14 (Clean Architecture). Building a second kata only to rename folders would measure
nothing. The sheet asks instead for an equivalence table and a second dependency rule set with
Clean names, so a reader can see that the dependency graph is identical.

## Decision drivers

- Show the equivalence with something executable, not only prose.
- Keep one codebase.

## Considered options

1. A separate Clean kata.
2. An equivalence table plus a second rule set over the same code.
3. Only the table.

## Decision

Option 2. `.dependency-cruiser.clean.cjs` reuses the hexagonal configuration and adds the Clean
rules: entities point nowhere, use cases point only to entities, interface adapters do not import
each other, and source code points inwards only. Both rule sets run in `make ci`.

| Clean Architecture | This repository | Hexagonal name |
|---|---|---|
| Entities | `packages/domain` | domain (aggregates, value objects, events) |
| Use Cases | `packages/application` | application (use cases and ports) |
| Interface Adapters | `adapters/*` | primary and secondary adapters |
| Frameworks & Drivers | `apps/server`, `apps/browser-demo`, `packages/shared` | composition roots and the technical platform |
| Input/Output boundaries | `packages/application/src/ports.ts`, use case signatures | driving and driven ports |
| Presenters / view models | `packages/application/src/views.ts` | views returned by use cases |

## Consequences

- Good: the second rule set adds no code; the same graph passes both (0 violations in each).
- Good: a reader who knows one vocabulary can map the other in one table.
- Neutral: Clean puts presenters in the adapters ring; here views live in the application so
  REST and GraphQL return the same shapes and the same permission checks (sheet §8). The rule
  sets allow that because views depend only on the domain.

## Validation

`make ci` steps `deps` and `deps-clean`.
