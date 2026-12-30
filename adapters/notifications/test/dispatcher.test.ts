// Outbox dispatcher (ADR-0004): a failing notifier leaves its event undispatched and the next
// dispatch retries it; one rejected run never poisons the later ones (code review M1, sec n2).
import { describe, expect, it } from "vitest";
import type { EventLog, StoredEvent } from "#application/ports.ts";
import { OutboxDispatcher } from "#adapters/notifications/dispatcher.ts";

class Log implements EventLog {
  readonly events: (StoredEvent & { dispatched: boolean })[] = [];
  add(type: string) {
    this.events.push({ seq: this.events.length + 1, event: { type }, dispatched: false });
  }
  async after(seq: number) {
    return this.events.filter((e) => e.seq > seq);
  }
  async undispatched() {
    return this.events.filter((e) => !e.dispatched).map(({ seq, event }) => ({ seq, event }));
  }
  async prune() {
    return 0;
  }
  readonly saved: unknown[] = [];
  async settle(seqs: number[], deliveries: unknown[]) {
    this.saved.push(...deliveries);
    await this.markDispatched(...seqs);
  }
  async markDispatched(...seqs: number[]) {
    for (const e of this.events) if (seqs.includes(e.seq)) e.dispatched = true;
  }
}

describe("outbox dispatcher", () => {
  it("survives a failing notifier and retries the event on the next dispatch", async () => {
    const log = new Log();
    const seen: string[] = [];
    let failures = 1;
    const flaky = {
      async notify(event: Record<string, unknown>) {
        if (failures-- > 0) throw new Error("transient");
        seen.push(String(event.type));
      },
    };
    const dispatcher = new OutboxDispatcher(log, [flaky]);
    log.add("A");
    await expect(dispatcher.dispatch()).rejects.toThrow("transient");
    expect(await log.undispatched()).toHaveLength(1);

    log.add("B");
    await dispatcher.dispatch();
    expect(seen).toEqual(["A", "B"]);
    expect(await log.undispatched()).toEqual([]);
  });

  it("serializes concurrent dispatches so each event is handed over once", async () => {
    const log = new Log();
    const seen: string[] = [];
    const notifier = {
      async notify(event: Record<string, unknown>) {
        await new Promise((r) => setTimeout(r, 5));
        seen.push(String(event.type));
      },
    };
    const dispatcher = new OutboxDispatcher(log, [notifier]);
    log.add("A");
    log.add("B");
    await Promise.all([dispatcher.dispatch(), dispatcher.dispatch()]);
    expect(seen).toEqual(["A", "B"]);
  });

  // Nightly load, 2026-12-29: the server ran out of heap. Every request queued one more drain, and each
  // drain read the whole backlog into memory.
  it("reads the backlog in bounded batches", async () => {
    const reads: number[] = [];
    class Counting extends Log {
      override async undispatched(limit?: number) {
        const batch = (await super.undispatched()).slice(0, limit);
        reads.push(batch.length);
        return batch;
      }
    }
    const log = new Counting();
    for (let i = 0; i < 950; i++) log.add("E");
    await new OutboxDispatcher(log, []).dispatch();
    expect(Math.max(...reads)).toBeLessThanOrEqual(100);
    expect(log.events.filter((e) => !e.dispatched)).toEqual([]);
  });

  it("requests that arrive while a dispatch runs add one run, not one each", async () => {
    let reads = 0;
    class Counting extends Log {
      override async undispatched() {
        reads += 1;
        return super.undispatched();
      }
    }
    const log = new Counting();
    const slow = { notify: () => new Promise<void>((r) => setTimeout(r, 20)) };
    const dispatcher = new OutboxDispatcher(log, [slow]);
    log.add("A");
    await Promise.all(Array.from({ length: 1000 }, () => dispatcher.dispatch()));
    expect(reads).toBeLessThanOrEqual(3);
    expect(await log.undispatched()).toEqual([]);
  });
});
