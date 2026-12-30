// Sending the saved webhook deliveries (CS3, both implementations). A delivery is a database row from
// the moment its event is taken until a receiver answers 2xx or four attempts failed, so a restart or
// a crash loses none. At least once: one that was posted and not yet recorded is posted again, with
// the same `KataJam-Delivery-Id`, which is what a receiver drops repeats by. One instance sends.
import { sql, type Kysely } from "kysely";
import type { DB } from "./db.ts";

export interface Delivery {
  seq: string;
  webhookId: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  at: string;
  attempts: number;
}

export interface DeliveryOutcome {
  status: "pending" | "delivered" | "failed";
  attempts: number;
  nextAttemptAt: Date;
}

export interface DeliveryQueue {
  /** The webhooks that have a delivery due. */
  receivers(now: Date): Promise<string[]>;
  /** The oldest due deliveries of one webhook, at most `limit`. */
  due(webhookId: string, now: Date, limit: number): Promise<Delivery[]>;
  record(seq: string, outcome: DeliveryOutcome): Promise<void>;
}

export const deliveryId = (seq: string | number) => `dlv_${String(seq).padStart(6, "0")}`;

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 500;
const BATCH = 100;
/** Webhooks being sent to at once. */
const MAX_LANES = 32;

export interface SenderOptions {
  /** Posts in flight per webhook. */
  concurrency?: number;
  baseDelayMs?: number;
  /** The most `stop` waits for the posts in hand. */
  stopCapMs?: number;
  onError?: (e: unknown) => void;
}

/**
 * One lane per webhook: a receiver that is slow or down delays its own deliveries and no other's.
 * A lane reads a bounded batch at a time; what waits stays in the database.
 */
export class DeliverySender {
  private readonly queue: DeliveryQueue;
  /** Resolves true when the receiver accepted. */
  private readonly post: (d: Delivery) => Promise<boolean>;
  private readonly options: Required<SenderOptions>;
  private readonly lanes = new Map<string, Promise<void>>();
  private scanning: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(
    queue: DeliveryQueue,
    post: (d: Delivery) => Promise<boolean>,
    options: SenderOptions = {},
  ) {
    this.queue = queue;
    this.post = post;
    this.options = {
      concurrency: 4,
      baseDelayMs: BASE_DELAY_MS,
      stopCapMs: 5000,
      onError: (e) => console.error("webhook delivery failed", e),
      ...options,
    };
  }

  /** Looks for due deliveries without waiting: nothing is kept per caller, however many ask. */
  wake(): void {
    if (this.stopped) return;
    this.again = true;
    this.scanning ??= this.scan();
  }

  /** `wake`, then waits until no delivery is due or being posted (tests). */
  async drain(): Promise<void> {
    this.wake();
    while (this.scanning || this.lanes.size > 0)
      await Promise.all([this.scanning, ...this.lanes.values()]);
  }

  /** No new post; waits for those in hand, at most `stopCapMs`. What is left stays saved. */
  async stop(): Promise<void> {
    this.stopped = true;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all([this.scanning, ...this.lanes.values()]),
      new Promise((resolve) => (timer = setTimeout(resolve, this.options.stopCapMs))),
    ]);
    clearTimeout(timer);
  }

  private async scan(): Promise<void> {
    await undefined; // `scanning` is assigned before `finally` can clear it
    try {
      while (this.again && !this.stopped) {
        this.again = false;
        for (const id of await this.queue.receivers(soon())) {
          if (this.stopped || this.lanes.size >= MAX_LANES) break;
          if (!this.lanes.has(id)) this.lanes.set(id, this.lane(id));
        }
      }
    } catch (e) {
      this.options.onError(e); // the next sweep tries again
    } finally {
      this.scanning = null;
    }
  }

  private async lane(webhookId: string): Promise<void> {
    await undefined;
    try {
      while (!this.stopped) {
        const batch = await this.queue.due(webhookId, soon(), BATCH);
        if (batch.length === 0) return;
        let next = 0;
        const worker = async () => {
          while (!this.stopped && next < batch.length) await this.send(batch[next++]!);
        };
        // all settled before the lane ends, or a new one would post what is still in flight
        const done = await Promise.allSettled(
          Array.from({ length: this.options.concurrency }, worker),
        );
        for (const r of done) if (r.status === "rejected") throw r.reason;
      }
    } catch (e) {
      this.options.onError(e);
    } finally {
      this.lanes.delete(webhookId);
    }
  }

  private async send(d: Delivery): Promise<void> {
    let ok: boolean;
    try {
      ok = await this.post({
        ...d,
        headers: { ...d.headers, "katajam-delivery-id": deliveryId(d.seq) },
      });
    } catch {
      ok = false;
    }
    const attempts = d.attempts + 1;
    await this.queue.record(d.seq, {
      status: ok ? "delivered" : attempts >= MAX_ATTEMPTS ? "failed" : "pending",
      attempts,
      nextAttemptAt: new Date(Date.now() + this.options.baseDelayMs * 2 ** (attempts - 1)),
    });
  }
}

/** Due times are written by this process; the margin covers a row saved in the same millisecond. */
const soon = () => new Date(Date.now() + 1);

/**
 * Runs `tick` now and then every `everyMs`: what was left by a restart or by a failed run is retried
 * even if no request arrives. Returns what stops it.
 */
export function startSweep(tick: () => void, everyMs = 500): () => void {
  tick();
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

export function sqlDeliveryQueue(db: Kysely<DB>): DeliveryQueue {
  return {
    async receivers(now) {
      // by webhook: each one is a single look into the partial index, however long the backlog
      const found = await sql<{ id: string }>`select id from webhooks w where exists (
        select 1 from webhook_deliveries d
        where d.webhook_id = w.id and d.status = 'pending' and d.next_attempt_at <= ${now})
        order by id`.execute(db);
      return found.rows.map((r) => r.id);
    },
    async due(webhookId, now, limit) {
      const rows = await db
        .selectFrom("webhook_deliveries")
        .selectAll()
        .where("webhook_id", "=", webhookId)
        .where("status", "=", sql.lit("pending"))
        .where("next_attempt_at", "<=", now)
        .orderBy("seq")
        .limit(limit)
        .execute();
      return rows.map((r) => ({
        seq: String(r.seq),
        webhookId: r.webhook_id,
        url: r.url,
        headers: r.headers,
        body: r.body,
        at: r.at,
        attempts: r.attempts,
      }));
    },
    async record(seq, { status, attempts, nextAttemptAt }) {
      await db
        .updateTable("webhook_deliveries")
        .set({ status, attempts, next_attempt_at: nextAttemptAt })
        .where("seq", "=", seq)
        .execute();
    },
  };
}

/** Removes up to `limit` finished deliveries saved `seconds` ago or earlier; returns how many. */
export async function pruneDeliveries(
  db: Kysely<DB>,
  seconds: number,
  limit: number,
): Promise<number> {
  const gone = await sql`delete from webhook_deliveries where seq in (
    select seq from webhook_deliveries
    where status <> 'pending' and recorded_at <= now() - make_interval(secs => ${seconds})
    order by recorded_at limit ${limit} for update skip locked)`.execute(db);
  return Number(gone.numAffectedRows ?? 0);
}
