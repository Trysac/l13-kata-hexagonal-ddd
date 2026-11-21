// Outbox dispatcher (ADR-0004): after a unit of work commits, events not yet dispatched are handed
// to the notifiers in order and marked. In PGlite and memory it runs synchronously after the
// response; with PostgreSQL several instances may run it (the Docker phase adds SKIP LOCKED).
import type { EventLog, Notifier } from "#application/ports.ts";

export class OutboxDispatcher {
  private readonly log: EventLog;
  private readonly notifiers: Notifier[];
  private running: Promise<void> = Promise.resolve();

  constructor(log: EventLog, notifiers: Notifier[]) {
    this.log = log;
    this.notifiers = notifiers;
  }

  /** Dispatches pending events; calls are serialized so each event is handed over once. */
  dispatch(): Promise<void> {
    this.running = this.running.then(async () => {
      for (const { seq, event } of await this.log.undispatched()) {
        for (const n of this.notifiers) await n.notify(event);
        await this.log.markDispatched(seq);
      }
    });
    return this.running;
  }
}

/** E-mail notifications are rendered and logged locally; SMTP (Mailpit) is a Docker-phase task. */
export class LogNotifier implements Notifier {
  readonly sent: Record<string, unknown>[] = [];
  async notify(event: Record<string, unknown>): Promise<void> {
    if (this.sent.length >= 1000) this.sent.shift();
    this.sent.push(event);
  }
}
