# ADR-0005: GraphQL is one more primary adapter over the same use cases

- Status: accepted
- Date: 2026-11-20
- Deciders: L13 principal engineer (agent) · `revisable-por-miguel` (statement budget of the jam page)

## Context and problem statement

L13 absorbs L20 (GraphQL). The sheet asks for GraphQL Yoga over Fastify with the spec SDL,
DataLoader, depth limit 6, cost limit 1,000 (GraphQL Armor "to verify") and at most 4 SQL
statements per operation. Authorization must be the same as REST (sheet §8).

## Decision drivers

- No rule may live in the GraphQL adapter; it calls the use cases REST calls.
- The limits must not pin the Yoga version.
- The N+1 budget is measured, not assumed.

## Considered options

1. GraphQL Armor plugins for depth and cost.
2. Own graphql-js validation rules (the sheet's alternative).
3. A separate read model for GraphQL.

## Decision

Option 2 on GraphQL Yoga 6 (the current major; the sheet said 5). `adapters/graphql/limits.ts`
implements depth (longest field chain, fragments inlined) and cost (1 per field, connections
multiply by `first`); introspection is off outside test mode. Resolvers call the same use cases
and the same permission table as REST, so errors carry the same codes.

## Consequences

- Cost on the core: 2 port methods (`users.byIds`, `teams.byIds`), 1 page field and 2 use cases
  (`submissionDetail`, `teamsByIds`). The domain was not touched (devlog, T7).
- **The N+1 was in the shared use cases**, not in GraphQL: REST already loaded one team per
  submission, one user per member and one jam per page row. It was fixed in the ports (batch
  loads, per-item page keys, one query per aggregate load with JSON subqueries), so REST
  benefits too.
- Measured on PGlite (`test/graphql-on-sql.test.ts`, data statements only; transaction control is
  not counted, devlog E108): submission detail **4** (budget 4); a jam page with its submissions
  and teams **6**, constant for 2 and 8 submissions.
- **Deviation, `revisable-por-miguel`:** the jam page stays at 6, above the sheet's 4, because each
  use case reloads the jam (strong consistency per unit of work). Going lower needs
  screen-specific use cases or a request-scoped cache of aggregates. If overruled, add a
  `jamPage` use case and lower the test budget to 4.
- The "submission detail" screen costs 1 request in GraphQL and 2 in REST; bytes and an
  in-process p95 are in `metrics/l13-comparison.json` (`submissionDetailScreen`). p95 under load
  waits for the Docker phase (D4).
- Two copies of graphql-js loaded under Vitest broke every test (devlog E107); Vitest aliases
  `graphql` to the entry Node uses.

## Validation

`make ci` (`test/graphql-on-sql.test.ts`, `test/server-graphql.test.ts`).
