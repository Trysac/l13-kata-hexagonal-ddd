// Webhook deliveries are saved, not queued in memory: a backlog, a close, a crash, a failure followed
// by silence lose nothing (review of 1.1.2, 2026-12-30).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openPGlite } from "#shared/db.ts";
import type { WebhookDelivery } from "#shared/webhook-signature.ts";
import { createControl } from "../apps/control-layered/main.ts";
import { createServer } from "../apps/server/main.ts";

const TYPE = "dev.katajam.evaluation.RatingCast.v1";
const dirs: string[] = [];
const newDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), "l13-hooks-"));
  dirs.push(dir);
  return dir;
};
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

type App = { listen(port: number): Promise<unknown>; close(): Promise<void> };

/** A jam with one webhook, registered through the API; the app is closed again. */
async function subscribe(app: App, port: number): Promise<void> {
  await app.listen(port);
  const send = async (path: string, body: object, token = "") => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    expect(res.status).toBeLessThan(300);
    return (await res.json()) as { accessToken: string };
  };
  const { accessToken } = await send("/api/v1/auth/demo-token", {
    role: "organizer",
    handle: "olga",
  });
  await send(
    "/api/v1/jams",
    {
      slug: "kept",
      title: "Kept",
      theme: "Echoes",
      timeZone: "UTC",
      criteria: [{ key: "fun", name: "Fun", weight: 1 }],
      schedule: {
        startsAt: "2027-03-02T12:00:00Z",
        submissionDeadline: "2027-03-04T12:00:00Z",
        judgingEndsAt: "2027-03-08T12:00:00Z",
      },
    },
    accessToken,
  );
  await send(
    "/api/v1/jams/kept/webhooks",
    {
      url: "https://receiver.example.test/x",
      eventTypes: [TYPE],
      secret: "whsec-katajam-test-vector-000000000000",
    },
    accessToken,
  );
  await app.close();
}

/** Events committed but not yet dispatched, as a stopped or crashed process leaves them. */
async function backlog(dataDir: string, events: number): Promise<void> {
  const database = await openPGlite(dataDir);
  await sql`insert into outbox (event)
    select jsonb_build_object('specversion', '1.0', 'id', 'evt_b' || n, 'type', ${TYPE}::text,
      'time', '2027-03-05T12:00:00Z', 'data', jsonb_build_object('jamSlug', 'kept'))
    from generate_series(1, ${sql.lit(events)}) n`.execute(database.db);
  await database.close();
}

const receiver = (delayMs = 0, failFirst = 0) => {
  const got = new Set<string>();
  let failures = failFirst;
  return {
    got,
    send: async (d: WebhookDelivery) => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (failures-- > 0) throw new Error("503");
      got.add(d.headers["katajam-event-id"]!);
    },
  };
};

describe("hexagonal: webhook deliveries survive", () => {
  let template: string;
  const hex = (dataDir: string, webhookTransport?: ReturnType<typeof receiver>) =>
    createServer({
      testMode: true,
      store: "pglite",
      dataDir,
      ...(webhookTransport ? { webhookTransport } : {}),
    });
  beforeAll(async () => {
    template = await newDir();
  });

  it("a backlog of 3,000 found at start, with a healthy receiver: none lost", async () => {
    await subscribe(await hex(template), 21360);
    await backlog(template, 3000);
    const healthy = receiver();
    const server = await hex(template, healthy);
    await expect.poll(() => healthy.got.size, { timeout: 90_000, interval: 250 }).toBe(3000);
    await server.close();
  }, 180_000);

  it("a close with 500 in flight: it returns soon and a restart sends the rest", async () => {
    const dataDir = await newDir();
    await subscribe(await hex(dataDir), 21361);
    await backlog(dataDir, 500);
    const slow = receiver(100);
    const first = await hex(dataDir, slow);
    await expect.poll(() => slow.got.size, { timeout: 30_000, interval: 50 }).toBeGreaterThan(0);
    const closing = Date.now();
    await first.close();
    expect(Date.now() - closing).toBeLessThan(8000);
    expect(slow.got.size).toBeLessThan(500);
    const healthy = receiver();
    const second = await hex(dataDir, healthy);
    await expect
      .poll(() => new Set([...slow.got, ...healthy.got]).size, { timeout: 60_000 })
      .toBe(500);
    await second.close();
  }, 180_000);

  it("a failure followed by silence: retried with no request, none stuck", async () => {
    const dataDir = await newDir();
    await subscribe(await hex(dataDir), 21362);
    await backlog(dataDir, 5);
    const flaky = receiver(0, 6);
    const server = await hex(dataDir, flaky);
    await expect.poll(() => flaky.got.size, { timeout: 30_000 }).toBe(5);
    await server.close();
  }, 120_000);
});

describe("control: pending deliveries", () => {
  it("are sent at start-up, without waiting for a request", async () => {
    const dataDir = await newDir();
    await subscribe(await createControl({ testMode: true, dataDir }), 21363);
    const database = await openPGlite(dataDir);
    await sql`insert into webhook_deliveries (webhook_id, url, headers, body, at)
      select id, 'http://127.0.0.1:21364/x', '{}', '{}', 'now' from webhooks, generate_series(1, 3)`.execute(
      database.db,
    );
    await database.close();
    const { createServer: http } = await import("node:http");
    const ids: unknown[] = [];
    const sink = http((req, res) => {
      ids.push(req.headers["katajam-delivery-id"]);
      res.end();
    });
    await new Promise<void>((r) => sink.listen(21364, "127.0.0.1", r));
    const control = await createControl({ testMode: false, dataDir });
    await expect.poll(() => ids.length, { timeout: 15_000 }).toBe(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids[0]).toMatch(/^dlv_\d{6}$/);
    await control.close();
    await new Promise((r) => sink.close(r));
  }, 120_000);
});
