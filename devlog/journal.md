# Journal

## 2026-11-20

- Session S001 (L13) starts at 23:00 (-05:00) in the R2 line conversation, right after closing
  r2-katajam-spec. Read the L13 sheet; protocol, wave-2 instruction and R2-comun were read in
  this same conversation and have not changed since (git log of the planning repo).
- Created `Trysac/l13-kata-hexagonal-ddd` (private until §9, MIT, 12 topics), ports 21300-21399.
- Decisions: PGlite as the local PostgreSQL (no Docker), own Kysely dialect because
  kysely-pglite does not support Kysely 0.29 (E101); shared technical platform (chassis, schema,
  tokens) so the measured variable is the architecture only; control built first.
- The layered control passed 44/46 on its first run, then 46/46 + prod-mode after normalizing
  bigserial cursor keys (E102).

## 2026-11-20 · T3-T6 hexagonal core

- Domain (`packages/domain`): Jam, Team, Submission, Ballot and ResultSheet aggregates record
  their own events; rules throw `DomainError` with the spec problem codes. Application
  (`packages/application`): ports, permission table, views and use cases; the unit of work saves
  aggregates and their events (outbox) in one transaction.
- Adapters: memory and SQL (PGlite) behind the same port contract suite (6 tests each, green on
  first run); REST adapter; outbox dispatcher for notifiers.
- The hexagonal server passed 46/46 + prod-mode on PGlite and on memory with the same 345
  CloudEvents. One SQL bug (E103) and one wrong test (E104).
- Domain tests: aggregate rules plus the spec's scoring properties ported (42 tests in total).

## 2026-11-20 · T8 dependency rules

- `.dependency-cruiser.cjs` (hexagonal names) and `.dependency-cruiser.clean.cjs` (Clean names)
  both run in `make ci`. Each rule was probed with a planted violation (adapter to adapter,
  domain to adapter, domain to npm, domain to Node); the first probe exposed E106.
- First real finding for the comparison: the layered control had a service cycle
  (jam-service <-> results-service, E105). The hexagonal core cannot form it: the use case
  settles the phase consequences and the domain has no outward imports.

## 2026-11-20 · T7 GraphQL adapter

- GraphQL Yoga 6 on the shared chassis at POST /graphql, schema loaded from the spec SDL;
  resolvers call the same use cases as REST (same permission table and error codes). Depth 6 and
  cost 1,000 are own graphql-js validation rules (GraphQL Armor not needed); introspection off
  outside test mode.
- N+1: the use cases already had it for REST (one team per submission, one user per member, one
  jam per page row). Fixed in the ports: `users.byIds`, `teams.byIds`, per-item page keys, and one
  query per aggregate load (JSON subqueries). Measured on PGlite: submission detail = 4 data
  statements (budget 4); a jam page with 2 or 8 submissions and their teams = 6, constant in N.
  The 6 stays above 4 because each use case reloads the jam (strong consistency per unit);
  going lower needs screen-specific use cases (ADR-0005, revisable-por-miguel).
- Cost of GraphQL on the core: 2 port methods, 1 page field, 2 use cases (submissionDetail,
  teamsByIds). The domain was not touched.

## 2026-11-21 · T9 CS1 (AI usage criterion)

- Delegated to one writer per CS (long-session backstop; also makes the effort per CS measurable).
  CS1: 160,267 tokens, 33 tool uses, 7.0 min, 1 attempt to green on each side, 0 tests broken.
- Measured (metrics/cs/cs1.json): hexagonal 6 files +38/-8 (contexts jams, submissions,
  evaluation); control 3 files +25/-3 (jams, evaluation); shared schema 2 files +5.
- Reading: the hexagonal change is spread over more files because the rule lives where its data
  lives (Jam knows the criteria, Submission knows the AI use, Ballot asks both), and the SQL
  adapter must map the new state; REST, GraphQL, memory and scoring needed nothing.

## 2026-11-21 · T9 CS2 (judge weight by judge type)

- Writer: 166,532 tokens, 37 tool uses, 8.6 min, 1 attempt to green on each side.
- Measured (metrics/cs/cs2.json): hexagonal 9 files +88/-27 (identity, jams, evaluation),
  2 existing tests broken (the users port contract on memory and SQL: the User value object gained
  `judgeType`); control 4 files +52/-9 (jams, evaluation), 0 broken; shared schema 2 files.
- Spec gaps settled by the oracle: re-claiming a judge handle with another type retypes the judge
  (this alone added `users.update` to the port and both adapters); `judgeWeights.staff` wins over
  `judgeWeight`; a judgeType on a non-judge role is 400 before handle-taken.
- In the control the judge-type rule went into routes.ts, where the demo-token rule already lived
  (no user service): the layered shape lets a rule land in the controller.

## 2026-11-21 · T9 CS3 (HMAC-signed webhook)

- Writer: 206,701 tokens, 58 tool uses, 11.8 min, 1 attempt to green on each side, 0 tests broken.
- Hexagonal: a new WebhookSubscription aggregate (notifications context), a WebhookRepository
  and SecretGenerator port, a webhook Notifier plugged into the existing outbox dispatcher.
  Control: a webhook service plus deliveries queued inside `emit()` (same transaction as the event)
  and sent after each response.
- To record in ADR-0004 and SECURITY: retry policy (500 ms, 1 s, 2 s; 4 attempts; then dropped);
  hexagonal retries run in process and can delay the dispatcher ~3.5 s per dead endpoint; the
  control's persisted retries only run when a later response arrives; secrets are stored in plain
  text (signing needs them); webhook URLs are only required to be https, with no block on private
  addresses (SSRF advisory for a deployed version).

## 2026-11-21 · T9 CS4 (deadline extension across time zones)

- Writer: 187,235 tokens, 47 tool uses, 10.6 min, 1 attempt to green on each side, 0 tests broken.
- Hexagonal: the whole rule is `Jam.extendDeadline` (phases allowed, days in the jam zone then
  exact hours/minutes, `DeadlineExtended`); two fast-check properties (exact shifts keep durations
  and order; days keep local noon in four DST zones). The SQL jam update only persisted the phase
  until now: a latent adapter gap the contract suite now covers.
- Risk: none by the high-risk list. The writer named item 1 (new jsonb column); it is additive
  with a default and there is no deployed database yet (schema applied fresh), so no verifier.
- Advisory (spec gap, kept as the oracle): a `days` shift across a fall-back change can shrink
  the gap between deadline + grace and judgingEndsAt by up to 1 h; the order is not re-checked.

## 2026-11-21 · T9 CS5 (participant deletion)

- Writer: 222,330 tokens, 56 tool uses, 12.2 min. Full suite green on the three runs with
  14/14 event types (473 CloudEvents, 0 invalid).
- Measured with the fixes (metrics/cs/cs5.json). Hexagonal needed a Hasher port (the core may
  not import node:crypto) and broke the users contract test on both adapters again (User gained
  `deleted`); the control passed on its first compiling change.
- Risk: item 1 (overwrites and deletes stored personal data) and item 2 (token revocation), so
  an independent verifier ran (187,987 + 201,212 tokens). It found B1 (E112): the idempotency
  caches kept the handle, in both implementations. Two bounded corrections closed it; the
  regression test reproduces the verifier's evidence, JWT payloads included.
- Advisories kept (not fixed): MemberLeft order across several open jams follows team creation
  (the oracle uses jam creation; §9.1 does not fix it); deletion refreshes only the user's jams;
  the forbidden detail text differs between the implementations (same status and code);
  a deleted user's keyed DELETE replay is 401 (authentication runs first, as the oracle);
  PGlite keeps dead tuples until VACUUM.

## 2026-11-21 · T10 browser demo and T11 docs

- Two writers in parallel with disjoint edit surfaces (demo: 247,886 tokens, 21.7 min; docs:
  287,134 tokens, 12.9 min); the parent committed each surface apart.
- Demo: `adapters/sw` serves `/api/v1/*` of its own origin only (7 URL cases tested, checked in
  headless Chrome under a sub-path); memory store, because PGlite alone is ~5.4 MB gzip; one-jam
  seed because the memory store copies its state per unit (E113). Domain and application ran in
  the browser unchanged. The desktop browser pane cannot register service workers (E114).
- Docs: ADRs 0001-0009, READMEs EN/ES with the measured comparison, SECURITY, CHANGELOG,
  portfolio.yaml, deploy and handoff; impl manifests and kata-metrics validate against the
  vendored schemas; sheet §11 extras live in metrics/l13-comparison.json. Hosting is Cloudflare
  Pages per the protocol; all repos stay private (Miguel's rule of 2026-11-21).

## 2026-11-21 · Final reviews and their resolution

- Three independent reviews (code, security, architecture + spec) in `docs/reviews/`; the first
  two attempts had no tools (E115). About 40 findings; blockers: a re-claimable pseudonym handle
  (code B1) and the open §9 items (architecture B1). Security majors: exponential GraphQL
  validation (a 1 KB query blocked the server 16.6 s) and GraphQL replays keeping a deleted
  handle.
- Resolved in one batch by four writers on disjoint surfaces (core, service worker and demo,
  tooling and measurement, docs) plus one for the mutation score; every fix has a regression test
  that failed before it. Table: `docs/reviews/2026-11-21-resolution.md`.
- New measured facts: domain mutation score 93.44 % (first run 78.80 %); core line coverage gated
  at 90 % (domain 100 %, application 91.67 %); the Clean rule set now proven with 12 planted
  violations; the SQL adapter had silently dropped stale submission revisions (found by the new
  contract case).
- Two hung vitest processes block `coverage/` and therefore `make ci` until the owner stops them
  (E116).

## 2026-11-22

- v1.0.1: browser demo (`make demo`, apps/browser-demo/dist) deployed to Cloudflare Pages at https://kata-hexagonal-ddd.josemiguelgomez.dev; checked HTTP 200 on the domain, the service worker replays the seed and the page renders the jam, no console errors.
- v1.0.2: Cloudflare Web Analytics enabled (cookieless, Miguel's decision). `apps/browser-demo/public/_headers` allows the injected beacon (`script-src https://static.cloudflareinsights.com`) and its reports (`connect-src https://cloudflareinsights.com`), pinned in `headers.test.ts`; `make ci` green, `make demo` rebuilt and redeployed.
