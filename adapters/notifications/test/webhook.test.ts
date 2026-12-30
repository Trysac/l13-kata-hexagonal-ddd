// CS3 webhooks without network: the published test vector, the structured-mode request a receiver
// can verify with its secret, and the sender of the saved deliveries (backoff, lanes, close).
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signWebhook } from "#shared/webhook-signature.ts";
import { DeliverySender, startSweep } from "#shared/delivery.ts";
import { MemoryStore } from "#adapters/memory/memory-store.ts";
import { OutboxDispatcher } from "#adapters/notifications/dispatcher.ts";
import { WebhookNotifier } from "#adapters/notifications/webhook.ts";

const SECRET = "whsec-katajam-test-vector-000000000000";
const event = {
  specversion: "1.0",
  id: "evt_000001",
  source: "/katajam/jams",
  type: "dev.katajam.jams.JamPhaseChanged.v1",
  subject: "jam_1",
  time: "2027-03-08T12:00:00Z",
  datacontenttype: "application/json",
  data: { jamId: "jam_1", slug: "hook-jam", from: "draft", to: "registration" },
};
const target = { webhookId: "whk_1", url: "https://hooks.example.test/katajam", secret: SECRET };

describe("webhook notifier (CS3)", () => {
  it("reproduces the published test vector", () => {
    const body =
      '{"specversion":"1.0","id":"evt_000001","type":"dev.katajam.jams.JamPhaseChanged.v1"}';
    expect(signWebhook(SECRET, 1804507200, body)).toBe(
      "t=1804507200,v1=0369240653e991a968b069ab85937347a239367248c7ffa9060de2eaca644adc",
    );
  });

  it("signs the CloudEvent in structured mode so the receiver can verify it", async () => {
    const [d, ...more] = await new WebhookNotifier(async () => [target]).notify(event);
    expect(more).toEqual([]);
    expect(d).toMatchObject({ webhookId: "whk_1", url: target.url, at: event.time });
    expect(JSON.parse(d!.body)).toEqual(event);
    expect(d!.headers["content-type"]).toBe("application/cloudevents+json");
    expect(d!.headers["katajam-event-id"]).toBe("evt_000001");
    const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(d!.headers["katajam-signature"]!)!;
    expect(m[1]).toBe("1804507200");
    expect(m[2]).toBe(createHmac("sha256", SECRET).update(`${m[1]}.${d!.body}`).digest("hex"));
  });

  it("makes nothing when no subscription wants the event", async () => {
    expect(await new WebhookNotifier(async () => []).notify(event)).toEqual([]);
  });
});

const saved = async (...webhookIds: string[]) => {
  const store = new MemoryStore();
  await store.settle(
    [],
    webhookIds.map((webhookId) => ({ webhookId, url: "u", headers: {}, body: "{}", at: "t" })),
  );
  return store;
};
const pending = async (store: MemoryStore) =>
  (await store.receivers(new Date(Date.now() + 3_600_000))).length;

describe("delivery sender", () => {
  it("retries with backoff under one delivery id, then gives up", async () => {
    const store = await saved("a");
    const posts: { at: number; id: string }[] = [];
    const sender = new DeliverySender(
      store,
      async (d) => {
        posts.push({ at: Date.now(), id: d.headers["katajam-delivery-id"]! });
        return false;
      },
      { baseDelayMs: 20 },
    );
    const stop = startSweep(() => sender.wake(), 5);
    await expect.poll(() => pending(store), { timeout: 5000 }).toBe(0);
    stop();
    expect(posts.map((p) => p.id)).toEqual(Array(4).fill("dlv_000001"));
    for (const [i, wait] of [20, 40, 80].entries())
      expect(posts[i + 1]!.at - posts[i]!.at).toBeGreaterThanOrEqual(wait - 2);
  });

  it("keeps a slow receiver to its own lane, with bounded concurrency", async () => {
    const store = await saved(...Array<string>(20).fill("slow"), ...Array<string>(20).fill("ok"));
    let inFlight = 0;
    let peak = 0;
    let healthy = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sender = new DeliverySender(
      store,
      async (d) => {
        if (d.webhookId === "ok") return ++healthy > 0;
        peak = Math.max(peak, ++inFlight);
        await gate;
        inFlight -= 1;
        return true;
      },
      { concurrency: 2 },
    );
    sender.wake();
    await expect.poll(() => healthy).toBe(20);
    expect(peak).toBe(2);
    release();
    await sender.drain();
    expect(await pending(store)).toBe(0);
  });

  it("closes within its cap with a receiver that never answers, and keeps the delivery", async () => {
    const store = await saved("a");
    const sender = new DeliverySender(store, () => new Promise(() => undefined), {
      stopCapMs: 100,
    });
    sender.wake();
    const started = Date.now();
    await sender.stop();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await pending(store)).toBe(1);
  });

  it("is retried by the sweep after a failed run followed by silence", async () => {
    const store = await saved("a");
    let failures = 1;
    const flaky: typeof store.record = (...args) =>
      failures-- > 0 ? Promise.reject(new Error("database gone")) : store.record(...args);
    const errors: unknown[] = [];
    const sender = new DeliverySender(
      { receivers: (n) => store.receivers(n), due: (...a) => store.due(...a), record: flaky },
      async () => true,
      { onError: (e) => errors.push(e) },
    );
    const stop = startSweep(() => sender.wake(), 5);
    await expect.poll(() => pending(store)).toBe(0);
    stop();
    expect(errors).toHaveLength(1);
  });
});

describe("outbox sweep", () => {
  it("leaves nothing stuck when a run fails and no request follows", async () => {
    const pendingEvents = [{ seq: 1, event: { type: "A" } }];
    let failures = 1;
    const log = {
      undispatched: async () => [...pendingEvents],
      markDispatched: async () => void pendingEvents.pop(),
    } as unknown as MemoryStore;
    const dispatcher = new OutboxDispatcher(log, [
      {
        async notify() {
          if (failures-- > 0) throw new Error("transient");
        },
      },
    ]);
    const stop = startSweep(() => dispatcher.wake(() => undefined), 5);
    await expect.poll(() => pendingEvents.length).toBe(0);
    stop();
  });
});
