# ADR-0004: Domain events through an in-process transactional outbox

- Status: accepted
- Date: 2026-11-20 (CS3 and CS5 consequences added 2026-11-21)
- Deciders: L13 principal engineer (agent)

## Context and problem statement

Aggregates record domain events (`JamPhaseChanged`, `RatingCast`, `ParticipantDeleted`…) that
must become CloudEvents (spec AsyncAPI) and reach notifiers (e-mail, webhooks, caches) without
losing one when a request fails halfway. The sheet asks for a transactional outbox with an
in-process dispatcher, synchronous after the commit on memory and PGlite.

## Decision drivers

- An event exists if and only if its state change committed.
- Phase consequences (publishing results when judging ends) must be atomic with the transition.
- No broker in a monolith (ADR-0001); no Docker in this phase.

## Considered options

1. Publish events directly after saving (dual write).
2. Transactional outbox in the same database, dispatched in process after the commit.
3. A broker (that is L15).

## Decision

Option 2.

- The unit of work saves aggregates and their events (as CloudEvents built by
  `packages/application/src/events.ts`) in **one transaction**; the memory adapter restores its
  snapshot when the work fails, like the SQL adapter rolls back.
- **Phase consequences in the same unit:** the use case that advances a jam settles what the new
  phase implies (results sheet, leaderboard) inside the same unit of work. This is also why the
  hexagonal core could not form the service cycle the layered control had (devlog E105).
- `adapters/notifications/dispatcher.ts` runs after each response, serialized, and hands each
  undispatched event to the notifiers in order before marking it. With PostgreSQL several
  instances may dispatch; `SKIP LOCKED` is added in the Docker phase.

## Consequences

- Good: both implementations emit the same 473 CloudEvents over the full suite, 14 of 14 types,
  0 invalid (`reports/*/conformance-summary.json`).
- **CS3 webhooks** reuse the dispatcher: a `WebhookNotifier` is one more notifier. Retry policy:
  500 ms, 1 s, 2 s (4 attempts), then the delivery is dropped. In the hexagonal kata the retries run
  in process, so one dead endpoint can delay the dispatcher by about 3.5 s per event. The control
  persists its deliveries in the event transaction and retries them, but only when a later
  response triggers the delivery loop. Neither has a dead-letter store. Revisit with a job queue
  in the Docker phase.
- **CS5 erasure:** the idempotency cache is a projection that holds response bodies. Under I9 it
  must be pseudonymized too, so a cache pseudonymizer is one more notifier on
  `ParticipantDeleted`, and entries that hand out a token for the deleted user are forgotten. The
  independent verifier found this gap (devlog E112), in both implementations.
- Bad: the dispatcher shares the process with requests; a slow notifier slows the next response.

## Validation

`make ci` (acceptance suite validates every emitted event; `adapters/notifications/test`,
`test/cs5-idempotency-cache.test.ts`).
