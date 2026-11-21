# ADR-0002: Ports and adapters, enforced by rules and verified by contract suites

- Status: accepted
- Date: 2026-11-20
- Deciders: L13 principal engineer (agent)

## Context and problem statement

The thesis of the kata (sheet §1): *ports let the delivery (REST, GraphQL, browser) and the
persistence (Postgres, memory, PGlite) change without touching the domain*. That claim needs two
guarantees: the core cannot depend on an adapter, and every adapter of a port behaves the same.

## Decision drivers

- A violation must fail the gate, not a review.
- Two adapters of one port must be interchangeable in fact, not only in type.
- The core must run without any infrastructure (protocol §3.0: memory adapters first).

## Considered options

1. Conventions and code review only.
2. Dependency rules in the gate plus a contract suite per driven port.
3. Separate packages with `package.json` dependencies as the only fence.

## Decision

Option 2.

- **Layers:** `packages/domain` (aggregates, value objects, events; imports nothing but itself,
  Temporal and the standard library), `packages/application` (use cases, ports, permission
  table, views; imports only the domain), `adapters/*` (primary: `rest`, `graphql`, `sw`;
  secondary: `sql`, `memory`, `notifications`), composition roots in `apps/server` and the
  browser demo.
- **Rules:** `.dependency-cruiser.cjs` runs in `make ci`: domain is pure, application only sees the
  domain, no adapter imports another adapter, no cycles. Each rule was probed with a planted
  violation; the probe exposed that `node_modules` had been excluded instead of only not
  followed, so npm imports were never checked (devlog E106, fixed).
- **Driven ports** (`packages/application/src/ports.ts`): `UnitOfWork` with the repositories
  (`UserRepository`, `JamRepository`, `TeamRepository`, `SubmissionRepository`,
  `BallotRepository`, `ConflictRepository`, `ResultsRepository`, `WebhookRepository`),
  `EventLog`, `Notifier`, `Clock`, `IdGenerator`, `SecretGenerator`, `Hasher`. The sheet's
  `EventPublisher` is the unit of work saving events to the outbox plus `EventLog` and
  `Notifier` (ADR-0004).
- **Contract suite:** `packages/application/test/contracts/unit-of-work.contract.ts` runs the same
  assertions against the memory adapter and the SQL adapter on PGlite; PostgreSQL joins it in
  the Docker phase (D2).

## Consequences

- Good: zero dependency violations in both rule sets at every merge (`metrics/l13-comparison.json`,
  `dependencyRules`).
- Good: the contract suite caught a latent adapter gap in CS4 (the SQL jam update only persisted
  the phase) and pins it now.
- Bad: when a value object of a port gains a field, the contract assertion of every adapter breaks:
  CS2 (`judgeType`) and CS5 (`deleted`) broke 2 tests each (`metrics/cs/cs2.json`, `cs5.json`).
  That is the price of the guarantee, and it shows up in the change metrics.
- Bad: the core may not import `node:crypto`, so hashing and secret generation are ports
  (`Hasher` arrived with CS5, `SecretGenerator` with CS3).

## Validation

`make ci` steps `deps`, `deps-clean` and `unit` (contract suite on two adapters).
