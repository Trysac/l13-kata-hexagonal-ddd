// Outbox dispatcher (ADR-0004): after a unit of work commits, events not yet dispatched are handed
// to the notifiers in order and marked. It runs after each response, serialized within the process.
// Nothing locks the rows across processes: with PostgreSQL run one dispatching instance, because
// two would hand the same event over twice.
import type { EventLog, NewDelivery, Notifier } from "#application/ports.ts";

const BATCH = 100;

export class OutboxDispatcher {
  private readonly log: EventLog;
  private readonly notifiers: Notifier[];
  private pump: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  /** Called after deliveries were saved. */
  private readonly onSaved: () => void;

  constructor(log: EventLog, notifiers: Notifier[], onSaved: () => void = () => undefined) {
    this.log = log;
    this.notifiers = notifiers;
    this.onSaved = onSaved;
  }

  /**
   * Dispatches the pending events. One run at a time, so each event is handed over once; calls made
   * while it runs share it and add a single pass. A failing notifier stops the run before its event
   * is marked: the event stays undispatched and the next dispatch retries it (at least once).
   */
  dispatch(): Promise<void> {
    this.again = true;
    this.pump ??= this.run();
    return this.pump;
  }

  /** Asks for a dispatch without waiting: nothing is kept per caller, however many ask. */
  wake(onError: (e: unknown) => void): void {
    if (this.pump) this.again = true;
    else void this.dispatch().catch(onError);
  }

  /** Ends the run after the event in hand; what is left stays in the outbox. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.pump?.catch(() => undefined);
  }

  private async run(): Promise<void> {
    await undefined; // `pump` is assigned before `finally` can clear it
    try {
      while (this.again && !this.stopped) {
        this.again = false;
        await this.drain();
      }
    } finally {
      this.pump = null;
    }
  }

  // Bounded batches: the backlog stays in the database, not in the heap.
  private async drain(): Promise<void> {
    let read: number;
    do {
      const batch = await this.log.undispatched(BATCH);
      read = batch.length;
      if (read === 0) return;
      const events = batch.map((b) => b.event);
      for (const n of this.notifiers) await n.prepare?.(events);
      // one write for the batch: a round trip per event is what the dispatcher cannot afford under load
      const done: number[] = [];
      const made: NewDelivery[] = [];
      try {
        for (const { seq, event } of batch) {
          if (this.stopped) return;
          const own: NewDelivery[] = [];
          for (const n of this.notifiers) own.push(...((await n.notify(event)) ?? []));
          done.push(seq);
          made.push(...own);
        }
      } finally {
        if (made.length > 0) {
          await this.log.settle(done, made);
          this.onSaved();
        } else if (done.length > 0) await this.log.markDispatched(...done);
      }
    } while (read === BATCH);
  }
}

/** Keeps the last 1,000 notifications in memory; `SMTP_URL` adds real e-mail (smtp.ts). */
export class LogNotifier implements Notifier {
  readonly sent: Record<string, unknown>[] = [];
  async notify(event: Record<string, unknown>): Promise<void> {
    if (this.sent.length >= 1000) this.sent.shift();
    this.sent.push(event);
  }
}
