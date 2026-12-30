# Architecture

C4 views of the repository, drawn from the code on branch `fix/review-findings` (2026-11-21).
R2-comun §10 asks for C4 levels 1-3 generated from an `architecture.yaml`; these diagrams are
written by hand in Mermaid from the composition roots (`apps/server/main.ts`,
`apps/control-layered/main.ts`, `apps/browser-demo/src/compose.ts`) and the dependency rules
(`.dependency-cruiser.cjs`). Decisions are in [`docs/adr/`](adr/).

## Level 1 — System context

KataJam (the contract in `vendor/katajam-spec`, pinned `spec-v1.0.0`) is implemented twice. Nothing
runs as a service: the servers are local test harnesses on `127.0.0.1`, and the demo is a static
site.

```mermaid
flowchart LR
  dev([Developer or reviewer]) -->|make ci, make conformance| suite[KataJam black-box suite<br/>Hurl + AsyncAPI checks<br/>vendor/katajam-spec]
  dev -->|browser| demo[Browser demo<br/>static site]
  suite -->|HTTP| sys[[L13 kata<br/>hexagonal server · layered control]]
  sys -->|signed POST, CS3| hooks[(Webhook receivers<br/>test mode: captured)]
  sys -->|e-mail log| mail[(Notification log<br/>SMTP with SMTP_URL)]
```

## Level 2 — Containers

```mermaid
flowchart TB
  subgraph node[Node.js process per app]
    hex[Hexagonal server<br/>apps/server · Fastify 5 · :21300<br/>STORE=pglite or memory]
    ctl[Layered control<br/>apps/control-layered · Fastify 5 · :21310]
  end
  subgraph tab[Browser tab]
    page[Demo page<br/>apps/browser-demo · Vite build]
    sw[Service worker<br/>adapters/sw over the same core]
  end
  pg1[(PGlite in process<br/>packages/shared/src/schema.sql)]
  pg2[(PGlite in process<br/>same schema)]
  mem[(Memory store<br/>adapters/memory)]
  shared[[packages/shared<br/>technical platform: chassis, tokens,<br/>cursors, schema, PGlite dialect]]

  hex --> pg1
  hex -.STORE=memory.-> mem
  ctl --> pg2
  page -->|fetch /api/v1/*| sw
  sw --> mem
  hex --- shared
  ctl --- shared
```

- Both servers use the same chassis (request ids, `traceparent`, RFC 9457 problems, 415 and size
  limits, idempotency, test-mode endpoints) and one SQL schema, so the measured variable is the
  architecture (ADR-0007).
- The demo ships 41.6 KB gzip and runs the hexagonal core on the memory store (ADR-0006).
- With `STORE=postgres` (control: `DATABASE_URL`) both servers run on PostgreSQL 17. `make docker-phase`
  checks that with the acceptance suite, the port contract and the race tests, plus the mail to Mailpit
  and the traces to Jaeger (`odd/tasks/docker-phase.md`, D1-D3).

## Level 3 — Components of the hexagonal server

```mermaid
flowchart LR
  subgraph primary[Primary adapters]
    rest[adapters/rest<br/>spec OpenAPI routes]
    gql[adapters/graphql<br/>Yoga 6 · depth 6 · cost 1,000]
    swa[adapters/sw<br/>browser REST]
  end
  subgraph app[packages/application]
    uc[usecases.ts]
    authz[authorization.ts<br/>one permission table]
    ports[ports.ts<br/>repositories, UnitOfWork,<br/>EventLog, Notifier, Clock, Hasher]
    ev[events.ts<br/>CloudEvents]
  end
  subgraph dom[packages/domain]
    ctx[identity · jams · teams · submissions ·<br/>judging · results · notifications]
  end
  subgraph secondary[Secondary adapters]
    sql[adapters/sql<br/>Kysely on PGlite]
    memo[adapters/memory]
    disp[adapters/notifications<br/>outbox dispatcher, webhook signer]
  end
  rest --> uc
  gql --> uc
  swa --> uc
  uc --> authz
  uc --> dom
  uc --> ports
  sql -.implements.-> ports
  memo -.implements.-> ports
  disp -.implements.-> ports
```

Rules enforced in `make ci` by dependency-cruiser (`.dependency-cruiser.cjs`, and the Clean
naming in `.dependency-cruiser.clean.cjs`):

- `packages/domain` imports nothing outside itself (the standard library and `Temporal` only).
- `packages/application` imports only the domain.
- No adapter imports another adapter; only the composition roots in `apps/` wire them.
- The control and the hexagonal code never import each other; both may use `packages/shared`.

Event flow (ADR-0004): a use case saves aggregates and their CloudEvents in one unit of work
(the outbox); after the response, `OutboxDispatcher` hands each undispatched event to the
notifiers in order (cache pseudonymizer, e-mail log, webhooks) and marks it. Webhook deliveries
are saved with that mark and posted from the database, off the chain, a lane per webhook.

## Level 3 — Components of the layered control

```mermaid
flowchart LR
  routes[routes.ts<br/>HTTP + some rules] --> services[services/*.ts<br/>jam, team, submission,<br/>evaluation, results, webhook]
  services --> repos[repositories.ts<br/>Kysely rows]
  services --> delivery[services/webhook-delivery.ts<br/>persisted deliveries]
  repos --> db[(PGlite)]
```

The control is the comparison baseline: rules live in services (and, for CS2, in `routes.ts`;
ADR-0009), rows go straight to SQL, and webhook deliveries are persisted in the event
transaction. What each change scenario touched on each side is in
[CHANGE-SCENARIOS.md](CHANGE-SCENARIOS.md).
