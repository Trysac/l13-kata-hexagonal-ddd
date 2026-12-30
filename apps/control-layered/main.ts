// Layered control — composition: database (PGlite in local-lite mode), clock, chassis, routes.
//   KATAJAM_TEST_MODE=true node apps/control-layered/main.ts     (port KATAJAM_PORT, default 21310)
import { appliedChangeScenarios } from "#shared/kata-config.ts";
import { createChassis, type Chassis, type IdempotencyStore } from "#shared/chassis.ts";
import { openPGlite, openPostgres } from "#shared/db.ts";
import { startTracing } from "#shared/tracing.ts";
import { DEFAULT_TEST_CLOCK, TestableClock } from "#shared/time.ts";
import { idempotencyKeys, outbox, users, type UserRow } from "./repositories.ts";
import { events, fingerprint, registerRoutes } from "./routes.ts";
import type { Services } from "./services/context.ts";
import { httpPost, listDeliveries, senderOf } from "./services/webhook-delivery.ts";
import { pruneDeliveries, startSweep } from "#shared/delivery.ts";
import { outboxRetention, startRetention } from "#shared/retention.ts";

export async function createControl(opts: {
  testMode: boolean;
  dataDir?: string;
  /** PostgreSQL URL (Docker phase); PGlite without it. */
  databaseUrl?: string;
  clockFixed?: string | null;
  /** Age after which outbox rows are removed; one day by default. */
  outboxRetentionSeconds?: number;
}): Promise<Chassis<UserRow> & { close(): Promise<void> }> {
  const database = opts.databaseUrl
    ? await openPostgres(opts.databaseUrl)
    : await openPGlite(opts.dataDir);
  const clock = new TestableClock(opts.testMode ? (opts.clockFixed ?? DEFAULT_TEST_CLOCK) : null);
  const s: Services = { db: database.db, clock };
  const retention = opts.outboxRetentionSeconds ?? outboxRetention(undefined);
  const store: IdempotencyStore = {
    async get(scope) {
      const row = await idempotencyKeys.get(s.db, scope);
      return row ? (row.response as unknown as Awaited<ReturnType<IdempotencyStore["get"]>>) : null;
    },
    async put(scope, entry) {
      await idempotencyKeys.put(s.db, scope, entry.hash, entry, entry.at);
    },
    // the deletion service rewrites the SQL cache in its own transaction
    async pseudonymize(participantId, pseudonym) {
      await idempotencyKeys.pseudonymize(s.db, participantId, pseudonym);
    },
  };
  const chassis = createChassis<UserRow>({
    kata: "l13-control-layered",
    architecture: "layered",
    testMode: opts.testMode,
    clock,
    changeScenarios: appliedChangeScenarios(),
    // CS5: a deleted profile no longer authenticates
    findActiveUser: async (id) => {
      const u = await users.byId(s.db, id);
      return u && !u.deleted ? u : null;
    },
    idempotency: () => store,
    reset: () => database.reset(),
    events: (after) => events(s, after),
    fingerprint: () => fingerprint(s),
  });
  registerRoutes(s, chassis);
  // CS3: test mode lists the captured deliveries; otherwise the due ones are sent after each
  // response, at start-up and periodically
  const sender = senderOf(s.db, httpPost);
  if (opts.testMode)
    chassis.app.get("/__test__/webhook-deliveries", async () => ({
      data: await listDeliveries(s.db),
    }));
  else chassis.app.addHook("onResponse", async () => sender.wake()); // not awaited
  const stopSweep = opts.testMode ? () => undefined : startSweep(() => sender.wake());
  const stopDeliveryRetention = startRetention(
    (limit) => pruneDeliveries(s.db, retention, limit),
    retention,
  );
  const stopRetention = startRetention((limit) => outbox.prune(s.db, retention, limit), retention);
  return {
    ...chassis,
    close: async () => {
      await chassis.app.close();
      stopSweep();
      await sender.stop();
      await stopRetention();
      await stopDeliveryRetention();
      await database.close();
    },
  };
}

if (import.meta.main) {
  const port = Number(process.env.KATAJAM_PORT ?? 21310);
  const testMode = process.env.KATAJAM_TEST_MODE === "true";
  const control = await createControl({
    outboxRetentionSeconds: outboxRetention(process.env.KATAJAM_OUTBOX_RETENTION_SECONDS),
    testMode,
    clockFixed: process.env.KATAJAM_CLOCK_FIXED ?? null,
    ...(process.env.KATAJAM_PGLITE_DIR ? { dataDir: process.env.KATAJAM_PGLITE_DIR } : {}),
    ...(process.env.DATABASE_URL ? { databaseUrl: process.env.DATABASE_URL } : {}),
  });
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT)
    startTracing({
      endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
      service: "l13-control",
    }).instrument(control.app);
  await control.listen(port, process.env.KATAJAM_HOST);
  console.log(`l13 layered control on http://127.0.0.1:${port} (test mode: ${testMode})`);
}
