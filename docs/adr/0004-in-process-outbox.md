# ADR-0004: Domain events through an in-process transactional outbox

- Status: accepted
- Date: 2026-11-20 (CS3 and CS5 consequences added 2026-11-21; review fixes recorded 2026-11-21; mail queue and
  one dispatching instance recorded 2026-12-26)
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
  undispatched event to the notifiers in order before marking it. Nothing locks those rows across
  processes (there is no `SKIP LOCKED`): run **one** dispatching instance per database, because two
  would hand the same event over twice. Locking the rows is the change to make before scaling out.
- **A failing notifier does not stop the dispatcher.** A run that fails stops before marking its
  event, so the event stays undispatched and the next dispatch retries it (at least once); the
  chain continues from a settled promise, so one rejected run never rejects the later ones
  (code review M1, security review n2; `adapters/notifications/test/dispatcher.test.ts`).
- **Notifier order** in `apps/server/main.ts`: the cache pseudonymizer (CS5) first, then the
  e-mail log, webhooks and SMTP, so an erasure is never queued behind a slow webhook target
  (security review m1). Webhooks and SMTP only queue inside `notify`; a notifier that threw while its
  server was down would hold back every later event, not only its own (found 2026-12-26 with SMTP).

## Consequences

- Good: both implementations emit the same number and types of CloudEvents over the full suite
  (473 events, 14 of 14 types, 0 invalid; `reports/*/conformance-summary.json`). Only counts and
  types were compared, not the events one by one.
- **CS3 webhooks** reuse the dispatcher: a `WebhookNotifier` is one more notifier. Retry policy:
  500 ms, 1 s, 2 s (4 attempts, 5 s timeout each), then the delivery is dropped. Redirects are not
  followed in either implementation (`redirect: "manual"`; a 3xx is a failed attempt; security
  review m3). In the hexagonal kata the `WebhookNotifier` only enqueues: deliveries run **off the
  dispatcher chain** in an in-process queue with at most 4 in flight and 1,000 waiting; beyond
  that a new delivery is dropped and counted (`dropped`), so a dead or slow endpoint no longer
  delays the next event or notifier (`adapters/notifications/webhook.ts`, `webhook.test.ts`). The
  control persists its deliveries in the event transaction and retries them, but only when a
  later response triggers the delivery loop. Neither has a dead-letter store, and the hexagonal
  queue is lost on restart. Revisit with a job queue in the Docker phase.
- **E-mail** (`SMTP_URL`, `adapters/notifications/smtp.ts`) also runs off the chain: one message at a
  time, in order, retried from 1 s up to every 60 s until the server takes it or refuses it with a 5xx.
  At most 1,000 wait; beyond that a message is dropped and counted. The event is marked dispatched
  once its mail is queued, so a restart loses the mails still waiting.
- **CS5 erasure:** the idempotency cache is a projection that holds response bodies. Under I9 it
  must be pseudonymized too, so a cache pseudonymizer is one more notifier on
  `ParticipantDeleted`, and entries that hand out a token for the deleted user are forgotten. The
  independent verifier found this gap (devlog E112), in both implementations. The pseudonymizer
  runs first among the notifiers; GraphQL reads are not stored under a key at all (ADR-0005).
- Bad: the dispatcher shares the process with requests; a slow notifier slows the next response.
  Webhooks no longer do (they run off the chain), but a full webhook queue drops deliveries
  silently apart from the counter.

## Validation

`make ci` (acceptance suite validates every emitted event; `adapters/notifications/test`,
`test/cs5-idempotency-cache.test.ts`, `test/smtp-down.test.ts`, `test/core-review-fixes.test.ts`
"sec-m1" and "sec-m3"). `make docker-phase` delivers a mail to Mailpit.
