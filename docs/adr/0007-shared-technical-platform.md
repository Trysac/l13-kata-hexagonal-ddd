# ADR-0007: A shared technical platform so the measured variable is the architecture

- Status: accepted
- Date: 2026-11-20
- Deciders: L13 principal engineer (agent)

## Context and problem statement

The hexagonal kata is compared with a layered control in the same repository. If each one wrote
its own HTTP plumbing, token issuer, idempotency store and schema, the line counts and the change
costs would measure that plumbing, not the architecture. The family sheet also fixes the
cross-cutting protocol (RFC 9457, cursors, idempotency, demo tokens) for every kata.

## Decision drivers

- Same protocol behaviour in both implementations, byte for byte where the suite checks it.
- The change metrics must not count plumbing twice.
- The control must not import the hexagonal code, nor the reverse.

## Considered options

1. Each implementation owns everything.
2. A shared technical platform with no domain behaviour, used by both.

## Decision

Option 2. `packages/shared` holds only technical pieces: the Fastify chassis (request ids,
traceparent, problems, 415 and size limits, idempotency, metrics, JWKS, test-mode endpoints),
the demo token issuer, cursor and HTTP helpers, the PGlite dialect, the Kysely types and one SQL
schema, the cover SVG, the HMAC signature helper (CS3) and the kata configuration. Domain rules
live in each implementation. The dependency rules forbid the control and the hexagonal code
from importing each other.

## Consequences

- Good: sizes and change costs compare the architectures only; shared changes are counted apart
  in every `metrics/cs/*.json` (`shared` block) and are not attributed to either side.
- Good: one schema means both implementations persist the same data, so the suite's fingerprint
  checks compare like with like.
- Bad: one SQL schema means the hexagonal adapter maps aggregates to tables the control also
  reads as rows; the mapping cost appears as ceremony (`metrics/l13-comparison.json`).
- Bad: a fix in the chassis fixes both, so a defect found in one implementation can hide in the
  other's numbers. CS5's idempotency fix (devlog E112) is counted in the shared block.

## Validation

`make ci` (dependency rules; acceptance suite on both implementations).
