// Composition root of the hexagonal server: picks the secondary adapters (STORE=pglite|memory),
// builds the use cases and plugs the primary adapters (REST and GraphQL).
//   KATAJAM_TEST_MODE=true node apps/server/main.ts      (port KATAJAM_PORT, default 21300)
import { appliedChangeScenarios } from "#shared/kata-config.ts";
import { createHash, randomBytes } from "node:crypto";
import { createChassis, MemoryIdempotencyStore, type Chassis } from "#shared/chassis.ts";
import { coverSvg } from "#shared/cover.ts";
import { openPGlite, openPostgres } from "#shared/db.ts";
import { startTracing } from "#shared/tracing.ts";
import { DEFAULT_TEST_CLOCK, TestableClock } from "#shared/time.ts";
import type { User } from "#domain/identity/user.ts";
import { createUseCases } from "#application/usecases.ts";
import type { EventLog, UnitOfWork } from "#application/ports.ts";
import { MemoryStore } from "#adapters/memory/memory-store.ts";
import { SqlStore } from "#adapters/sql/sql-store.ts";
import { registerRest } from "#adapters/rest/rest.ts";
import { registerGraphql } from "#adapters/graphql/graphql.ts";
import { outboxRetention, startRetention } from "#shared/retention.ts";
import { LogNotifier, OutboxDispatcher } from "#adapters/notifications/dispatcher.ts";
import {
  CapturingTransport,
  FetchTransport,
  WebhookNotifier,
  type WebhookTransport,
} from "#adapters/notifications/webhook.ts";
import { createSmtpNotifier } from "#adapters/notifications/smtp.ts";

export interface ServerOptions {
  testMode: boolean;
  store: "pglite" | "memory" | "postgres";
  dataDir?: string;
  /** PostgreSQL URL; required with store "postgres". */
  databaseUrl?: string;
  /** smtp://host:port; e-mail notifications are only logged without it. */
  smtpUrl?: string;
  clockFixed?: string | null;
  /** Age after which dispatched outbox events are removed; one day by default. */
  outboxRetentionSeconds?: number;
  /** Overrides the webhook transport (tests); default: captured in test mode, fetch otherwise. */
  webhookTransport?: WebhookTransport;
}

export async function createServer(
  opts: ServerOptions,
): Promise<Chassis<User> & { close(): Promise<void> }> {
  const clock = new TestableClock(opts.testMode ? (opts.clockFixed ?? DEFAULT_TEST_CLOCK) : null);
  let uow: UnitOfWork & EventLog & { fingerprint(): unknown };
  let reset: () => Promise<void>;
  let closeStore: () => Promise<void>;
  // what the outbox dispatcher reads and marks: the same store, except on PostgreSQL
  let outbox: (UnitOfWork & EventLog) | null = null;
  if (opts.store === "memory") {
    const mem = new MemoryStore();
    uow = mem;
    reset = async () => mem.reset();
    closeStore = async () => undefined;
  } else {
    if (opts.store === "postgres" && !opts.databaseUrl)
      throw new Error("STORE=postgres needs DATABASE_URL");
    const database =
      opts.store === "postgres"
        ? await openPostgres(opts.databaseUrl!)
        : await openPGlite(opts.dataDir);
    uow = new SqlStore(database.db);
    reset = () => database.reset();
    closeStore = () => database.close();
    if (opts.store === "postgres") {
      // its own connection: behind the requests in the shared pool the dispatcher fell behind them
      const own = await openPostgres(opts.databaseUrl!, 1);
      outbox = new SqlStore(own.db);
      closeStore = async () => {
        await own.close();
        await database.close();
      };
    }
  }
  const idempotency = new MemoryIdempotencyStore();
  const dependencies: Omit<Parameters<typeof createUseCases>[0], "uow"> = {
    clock,
    ids: { next: (prefix) => `${prefix}_${randomBytes(6).toString("hex")}` },
    secrets: { generate: () => randomBytes(32).toString("hex") },
    hasher: { sha256Hex: (text) => createHash("sha256").update(text).digest("hex") },
    cover: coverSvg,
  };
  const uc = createUseCases({ uow, ...dependencies });
  const outboxUc = outbox ? createUseCases({ uow: outbox, ...dependencies }) : uc;
  // test mode captures webhook deliveries instead of sending them (CS3)
  const captured = new CapturingTransport();
  const webhooks = new WebhookNotifier(
    (event) => outboxUc.webhookTargets(event),
    opts.webhookTransport ?? (opts.testMode ? captured : new FetchTransport()),
    { lookup: (events) => outboxUc.webhookTargetsOf(events) },
  );
  // CS5 (I9): the idempotency cache is a projection; pseudonymize it on ParticipantDeleted
  const cachePseudonymizer = {
    async notify(event: Record<string, unknown>) {
      if (event.type !== "dev.katajam.teams.ParticipantDeleted.v1") return;
      const data = event.data as { participantId: string; pseudonym: string };
      await idempotency.pseudonymize(data.participantId, data.pseudonym);
    },
  };
  // the cache erasure runs first; webhook delivery leaves the chain (security review m1)
  const mail = opts.smtpUrl
    ? createSmtpNotifier({
        url: opts.smtpUrl,
        from: "katajam@example.test",
        to: "organizers@example.test",
      })
    : null;
  // webhooks and e-mail only queue here: a receiver or mail server that is down stops no other event
  const dispatcher = new OutboxDispatcher(outbox ?? uow, [
    cachePseudonymizer,
    new LogNotifier(),
    webhooks,
    ...(mail ? [mail] : []),
  ]);

  const chassis = createChassis<User>({
    kata: "l13-kata-hexagonal-ddd",
    architecture: "hexagonal-ddd",
    testMode: opts.testMode,
    clock,
    changeScenarios: appliedChangeScenarios(),
    findActiveUser: (id) => uc.findUser(id),
    idempotency: () => idempotency,
    reset: async () => {
      idempotency.clear();
      captured.clear();
      await reset();
    },
    events: (after) => uow.after(after),
    fingerprint: async () => uow.fingerprint(),
  });
  registerRest(chassis, uc);
  registerGraphql(chassis, uc, { testMode: opts.testMode });
  if (opts.testMode)
    chassis.app.get("/__test__/webhook-deliveries", async () => ({ data: captured.deliveries }));
  const retention = opts.outboxRetentionSeconds ?? outboxRetention(undefined);
  const stopRetention = startRetention(
    (limit) => (outbox ?? uow).prune(retention, limit),
    retention,
  );
  chassis.app.addHook("onResponse", async () => {
    // not awaited, or each request would wait here; a failed run is retried by the next one
    dispatcher.wake((e) => console.error("outbox dispatch failed", e));
  });
  return {
    ...chassis,
    close: async () => {
      await chassis.app.close();
      await dispatcher.stop();
      await stopRetention();
      await mail?.close();
      await closeStore();
    },
  };
}

if (import.meta.main) {
  const port = Number(process.env.KATAJAM_PORT ?? 21300);
  const testMode = process.env.KATAJAM_TEST_MODE === "true";
  const store =
    process.env.STORE === "memory" || process.env.STORE === "postgres"
      ? process.env.STORE
      : "pglite";
  const server = await createServer({
    outboxRetentionSeconds: outboxRetention(process.env.KATAJAM_OUTBOX_RETENTION_SECONDS),
    testMode,
    store,
    clockFixed: process.env.KATAJAM_CLOCK_FIXED ?? null,
    ...(process.env.KATAJAM_PGLITE_DIR ? { dataDir: process.env.KATAJAM_PGLITE_DIR } : {}),
    ...(process.env.DATABASE_URL ? { databaseUrl: process.env.DATABASE_URL } : {}),
    ...(process.env.SMTP_URL ? { smtpUrl: process.env.SMTP_URL } : {}),
  });
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT)
    startTracing({
      endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
      service: "l13-hexagonal",
    }).instrument(server.app);
  await server.listen(port, process.env.KATAJAM_HOST);
  console.log(
    `l13 hexagonal server on http://127.0.0.1:${port} (store: ${store}, test mode: ${testMode})`,
  );
}
