// The sender of the saved webhook deliveries (backoff, lanes, close) and the periodic sweep.
import { describe, expect, it } from "vitest";
import { DeliverySender, startSweep } from "#shared/delivery.ts";
import { MemoryStore } from "#adapters/memory/memory-store.ts";
import { OutboxDispatcher } from "#adapters/notifications/dispatcher.ts";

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
