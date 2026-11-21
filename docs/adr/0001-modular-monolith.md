# ADR-0001: One deployable, six contexts as modules (modular monolith)

- Status: accepted
- Date: 2026-11-20
- Deciders: L13 principal engineer (agent)

## Context and problem statement

KataJam has six bounded contexts (R2-comun §3.1: jams, teams, submissions, evaluation, results,
notifications). The L13 sheet asks for them as **modules of one monolith**; distribution is what
L15 (event-driven microservices) measures. L13 is the baseline the other katas compute their
overhead against, so it must not pay for a network it does not need.

## Decision drivers

- One process, one database, strong consistency on every read (sheet §3, `X-Consistency: strong`).
- Context boundaries visible in the code, so a change scenario can be attributed to contexts.
- No Docker in this phase (protocol §3.0): everything runs in one Node process with PGlite.

## Considered options

1. Modular monolith: one deployable, one folder per context inside each layer.
2. One package per context (workspace packages with their own `package.json`).
3. Services per context (that is L15).

## Decision

Option 1. Each context is a folder inside `packages/domain/src/` (`jams`, `teams`, `submissions`,
`judging`, `results`, `notifications`, plus `identity` for participants and `shared`), and the
use cases of all contexts share one application layer and one unit of work. The contexts talk
through domain events and the outbox (ADR-0004), or through ports when a use case needs data of
another context (evaluation asks teams for membership to detect conflicts).

## Consequences

- Good: a change scenario is attributed to contexts from its file list
  (`scripts/cs-measure.ts`, `metrics/cs/*.json`): CS3 touched only `notifications`, CS4 only `jams`.
- Good: one transaction covers an aggregate and its events; there is no eventual window to test.
- Bad: nothing but review keeps one context from importing another context's aggregate; the
  dependency rules enforce layers (ADR-0002), not contexts. Accepted for a kata of this size.
- `identity` is not one of the six spec contexts; the metrics file maps it to `teams`
  (participants belong to the Teams context, R2-comun §3.1).

## Validation

`make ci` (dependency rules and the acceptance suite on both implementations).
