# ADR-0008: An own linear PhasePolicy instead of the factory status-workflow library

- Status: accepted
- Date: 2026-11-20
- Deciders: L13 principal engineer (agent) · `revisable-por-miguel` (library reuse)

## Context and problem statement

The sheet puts the jam phases (I1: `draft → registration → running → submissions_closed →
judging → results → archived`) behind a `PhasePolicy` port, implemented with the factory's
`u094-status-workflow`, which must not leak into the domain. That library is not published, and
the domain may import nothing outside itself (ADR-0002).

## Decision drivers

- I1 is strictly linear: one next phase, organizer-only manual transitions, scheduled
  transitions advance on their own.
- No dependency the core cannot see.

## Considered options

1. Wait for `u094-status-workflow` and wrap it in an adapter.
2. An own `PhasePolicy` interface with one linear implementation in the domain.

## Decision

Option 2. `packages/domain/src/jams/phase.ts` defines `PhasePolicy` (`next`,
`assertManualTransition`) and `linearPhasePolicy`; `Jam` takes the policy as a parameter with the
linear one as default. Because the policy is pure and needs no infrastructure, it lives in the
domain rather than among the application's driven ports.

## Consequences

- Good: 40 lines, no dependency, covered by the aggregate tests.
- Good: CS4 (deadline extension shifting later phases) needed no change to the policy.
- Neutral: when the library is published, an adapter implementing `PhasePolicy` can replace the
  default without touching `Jam`. If overruled, do that and record the library version.

## Validation

`make ci` (`packages/domain/test/aggregates.test.ts`).
