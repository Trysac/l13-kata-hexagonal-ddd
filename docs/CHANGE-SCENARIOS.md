# Change scenarios

What each change scenario (CS1-CS5, defined in the vendored spec) changed in each
implementation. Counts come from `metrics/cs/cs1.json` … `cs5.json`, produced by
`scripts/cs-measure.ts` from one `change/csN` diff applied to both sides (ADR-0009); the reading
comes from `devlog/journal.md` (2026-11-21, "T9 CS1" … "T9 CS5"). Files and lines are source
files only; tests and the shared platform are counted apart.

## Summary

| CS | Change | Hexagonal files (+/−) | Control files (+/−) | Shared files (+/−) | Tests broken hex / control | Contexts hex / control |
|---|---|---|---|---|---|---|
| CS1 | AI-usage criterion | 6 (+38/−8) | 3 (+25/−3) | 2 (+5/−0) | 0 / 0 | evaluation, jams, submissions / evaluation, jams |
| CS2 | Judge weight by judge type | 9 (+88/−27) | 4 (+52/−9) | 2 (+7/−1) | 2 / 0 | evaluation, identity, jams / evaluation, jams |
| CS3 | HMAC-signed webhook | 9 (+352/−4) | 6 (+217/−3) | 3 (+82/−0) | 0 / 0 | notifications / notifications |
| CS4 | Deadline extension across time zones | 7 (+116/−3) | 3 (+93/−2) | 2 (+10/−0) | 0 / 0 | jams / jams |
| CS5 | Participant deletion (I9) | 9 (+177/−19) | 4 (+168/−12) | 3 (+50/−1) | 2 / 0 | identity, teams / teams |

How to read it:

- The control has no tests of its own, so "0 broken" there means no test existed to break, not
  that the change was safer (README, "What the numbers say").
- Context counts are a lower bound for the control: only `services/*.ts` map to a context, so
  CS2's rule in `routes.ts` adds none (ADR-0009).
- All five are business-rule changes. The delivery and persistence benefit of the hexagonal
  side (GraphQL, the browser demo) is shown on that side only and not measured against the
  control (ADR-0009).

## CS1 — AI-usage criterion

- **Hexagonal** (`metrics/cs/cs1.json`): the rule lives where its data lives: `Jam` knows the
  criteria, `Submission` knows the AI use, `Ballot` asks both (`packages/domain/src/jams/jam.ts`,
  `submissions/submission.ts`, `judging/ballot.ts`, `shared/domain.ts`), plus
  `packages/application/src/views.ts` and the SQL mapping in `adapters/sql/sql-store.ts`. REST,
  GraphQL, the memory adapter and scoring needed nothing. Tests: 3 files, +143.
- **Control**: `services/evaluation-service.ts`, `services/jam-service.ts`, `repositories.ts`.
- **Shared**: `packages/shared/src/db.ts`, `schema.sql`.
- Writer: 160,267 tokens, 33 tool uses, 7.0 min.

## CS2 — Judge weight by judge type

- **Hexagonal** (`metrics/cs/cs2.json`): `User` gained `judgeType`, so the users port contract
  broke on memory and SQL (the 2 broken tests). Re-claiming a judge handle with another type
  retypes the judge (the oracle's behaviour), which alone added `users.update` to the port and
  both adapters. Files: `identity/user.ts`, `jams/jam.ts`, `judging/ballot.ts`, `ports.ts`,
  `usecases.ts`, `views.ts`, `adapters/rest/rest.ts`, `adapters/sql/sql-store.ts`,
  `adapters/memory/memory-store.ts`. Tests: 2 files, +97/−2.
- **Control**: the judge-type rule went into `routes.ts`, where the demo-token rule already
  lived (there is no user service), plus `evaluation-service.ts`, `jam-service.ts`,
  `repositories.ts`.
- Writer: 166,532 tokens, 37 tool uses, 8.6 min.

## CS3 — HMAC-signed webhook

- **Hexagonal** (`metrics/cs/cs3.json`): a new `WebhookSubscription` aggregate (notifications
  context), a `WebhookRepository` and `SecretGenerator` port, and a webhook `Notifier` plugged
  into the existing outbox dispatcher (`adapters/notifications/webhook.ts`, wired in
  `apps/server/main.ts`). Tests: 4 files, +313; one compile-only test edit.
- **Control**: a webhook service plus deliveries queued inside `emit()` in the same transaction
  as the event and sent after each response (`services/webhook-service.ts`,
  `services/webhook-delivery.ts`, `services/context.ts`, `routes.ts`, `repositories.ts`,
  `main.ts`).
- **Shared**: `packages/shared/src/webhook-signature.ts` (HMAC), `db.ts`, `schema.sql`.
- Later review fixes (not in these counts): deliveries off the dispatcher chain and no redirects
  (ADR-0004, [SECURITY.md](../SECURITY.md)).
- Writer: 206,701 tokens, 58 tool uses, 11.8 min.

## CS4 — Deadline extension across time zones

- **Hexagonal** (`metrics/cs/cs4.json`): the whole rule is `Jam.extendDeadline` (allowed phases,
  days in the jam's zone, then exact hours and minutes, a `DeadlineExtended` event), with two
  fast-check properties. The SQL jam update had only persisted the phase: a latent adapter gap
  the contract suite now covers. Tests: 2 files, +181.
- **Control**: `services/jam-service.ts`, `routes.ts`, `repositories.ts`.
- Advisory kept as the oracle: a `days` shift across a fall-back change can shrink the gap to
  `judgingEndsAt` by up to 1 h.
- Writer: 187,235 tokens, 47 tool uses, 10.6 min.

## CS5 — Participant deletion (I9)

- **Hexagonal** (`metrics/cs/cs5.json`): a `Hasher` port (the core may not import
  `node:crypto`); `User` gained `deleted`, which broke the users contract test on both adapters
  again (2 broken); team removal in `teams/team.ts`; the cache pseudonymizer in
  `apps/server/main.ts`. Two attempts to green (SQL `where in` order). Tests: 6 files, +298/−9.
- **Control**: `services/team-service.ts`, `routes.ts`, `repositories.ts`, `main.ts`; it passed
  on its first compiling change.
- **Shared**: `packages/shared/src/chassis.ts` (stored responses pseudonymized), `db.ts`,
  `schema.sql`.
- The independent verifier found that the idempotency caches kept the handle in both
  implementations (devlog E112); the two corrections are included in these counts. Later review
  fixes (GraphQL reads not stored, the handle not echoed in `handle-taken`) are not.
- Writer: 222,330 tokens, 56 tool uses, 12.2 min; verifier 187,987 + 201,212 tokens.

## Reproduce

```bash
node scripts/cs-measure.ts --cs CS1 --base <merge>^1 --head <merge>^2
```

The script rewrites `metrics/cs/csN.json`; pass the manual inputs again (`--tests-broken-hexagonal`,
`--tests-broken-control`, `--ci-minutes`, `--attempts`, `--notes`) or compare against the committed
file instead of overwriting it. The `base` and `head` SHAs of each scenario are recorded in that file.
