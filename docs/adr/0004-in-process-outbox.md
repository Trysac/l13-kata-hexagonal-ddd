# ADR-0004: Domain events through an in-process transactional outbox

- Status: accepted
- Date: 2026-11-20 (CS3 and CS5 consequences added 2026-11-21; review fixes recorded 2026-11-21; mail queue and
  one dispatching instance recorded 2026-12-26; batches, own connection, retention and saved webhook
  deliveries recorded 2026-12-30)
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
- `adapters/notifications/dispatcher.ts` runs after each response, at start-up and every 500 ms,
  serialized, and hands each undispatched event to the notifiers in order. It reads and marks them
  in batches of 100 and, on PostgreSQL, has its own connection. Nothing locks those rows across
  processes (there is no `SKIP LOCKED` on dispatch or delivery): run **one** instance per database,
  because two would hand the same event over, and post the same delivery, twice. Locking the rows
  is the change to make before scaling out.
- **A failing notifier does not stop the dispatcher.** A run that fails stops before marking its
  event, so the event stays undispatched and the next dispatch retries it (at least once); the
  chain continues from a settled promise, so one rejected run never rejects the later ones
  (code review M1, security review n2; `adapters/notifications/test/dispatcher.test.ts`).
- **Notifier order** in `apps/server/main.ts`: the cache pseudonymizer (CS5) first, then the
  e-mail log, webhooks and SMTP, so an erasure is never queued behind a slow webhook target
  (security review m1). `notify` only signs the webhook deliveries and queues the mail; a notifier that threw while its
  server was down would hold back every later event, not only its own (found 2026-12-26 with SMTP).

## Consequences

- Good: both implementations emit the same number and types of CloudEvents over the full suite
  (473 events, 14 of 14 types, 0 invalid; `reports/*/conformance-summary.json`). Only counts and
  types were compared, not the events one by one.
- **CS3 webhooks** are saved, not queued in memory (both implementations, `webhook_deliveries`).
  The control saves them in the transaction of the event; the hexagonal dispatcher saves them in
  the transaction that marks the event dispatched. One sender (`packages/shared/src/delivery.ts`)
  posts them: a lane per webhook with 4 posts in flight (at most 32 webhooks at once), so a slow or
  dead receiver delays its own deliveries only; 4 attempts with 500 ms, 1 s and 2 s between them and
  a 5 s timeout, then the row is `failed` (there is no dead-letter replay). Pending rows are found
  again at start-up and every 500 ms, so a restart, a crash or a failed run followed by silence
  loses none. Closing starts no new post and waits at most 5 s for those in hand. Redirects are not
  followed (`redirect: "manual"`; security review m3).
- **Repeats.** Delivery is at least once: a delivery posted and not yet recorded when the process
  dies is posted again. Every request carries `KataJam-Delivery-Id` (`dlv_000042`), the same on each
  attempt and after a restart, so a receiver drops repeats by it. A crash in the middle of a
  dispatch batch also hands up to 100 events to the in-memory notifiers again (e-mail), with the
  same event id.
- **Order.** The deliveries of one webhook may arrive out of order: a receiver orders them by the
  event, not by arrival. At most 32 webhooks are served at a time; the rest wait for a free lane.
- **Retention.** Dispatched events and finished deliveries (`delivered` or `failed`) are removed
  once they are older than `KATAJAM_OUTBOX_RETENTION_SECONDS` (one day by default).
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
  Webhooks no longer do (the sender runs off the chain). Saving them costs one row per matching
  webhook and one update per attempt.

## Validation

`make ci` (acceptance suite validates every emitted event; `adapters/notifications/test`,
`test/cs5-idempotency-cache.test.ts`, `test/smtp-down.test.ts`, `test/core-review-fixes.test.ts`
"sec-m1" and "sec-m3", `test/webhook-durability.test.ts`). `make docker-phase` delivers a mail to Mailpit.
