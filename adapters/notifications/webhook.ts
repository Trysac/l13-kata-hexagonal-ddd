// Secondary adapter (CS3): turns each published CloudEvent into one HMAC-signed request, in
// structured mode, per webhook that wants it. The application decides the targets; this adapter only
// signs. The dispatcher saves what `notify` returns in the write that marks the event, and
// `DeliverySender` (#shared/delivery.ts) posts it from the database, off the dispatcher chain, so a
// slow receiver never delays the next notifier (the CS5 cache erasure). Delivery is at least once:
// receivers drop repeats by KataJam-Delivery-Id (or KataJam-Event-Id).
import { webhookHeaders, type WebhookDelivery } from "#shared/webhook-signature.ts";
import type { NewDelivery, Notifier } from "#application/ports.ts";
import type { WebhookTarget } from "#application/usecases.ts";

/** Sends one delivery; throws when the receiver did not accept it. */
export interface WebhookTransport {
  send(delivery: WebhookDelivery): Promise<void>;
}

export class WebhookNotifier implements Notifier {
  private readonly targets: (event: Record<string, unknown>) => Promise<WebhookTarget[]>;
  /** The targets of several events in one read, in their order. */
  private readonly lookup:
    ((events: Record<string, unknown>[]) => Promise<WebhookTarget[][]>) | undefined;
  /** Targets read ahead for a batch of events. */
  private readonly ready = new WeakMap<object, WebhookTarget[]>();

  constructor(
    targets: (event: Record<string, unknown>) => Promise<WebhookTarget[]>,
    lookup?: (events: Record<string, unknown>[]) => Promise<WebhookTarget[][]>,
  ) {
    this.targets = targets;
    this.lookup = lookup;
  }

  async prepare(events: Record<string, unknown>[]): Promise<void> {
    if (!this.lookup) return;
    const found = await this.lookup(events);
    events.forEach((event, i) => this.ready.set(event, found[i]!));
  }

  async notify(event: Record<string, unknown>): Promise<NewDelivery[]> {
    const targets = this.ready.get(event) ?? (await this.targets(event));
    if (targets.length === 0) return [];
    const body = JSON.stringify(event);
    const envelope = { id: String(event.id), time: String(event.time) };
    return targets.map((t) => ({
      webhookId: t.webhookId,
      url: t.url,
      headers: webhookHeaders(t.secret, envelope, body),
      body,
      at: envelope.time,
    }));
  }
}

/** Test mode: deliveries are captured instead of sent (`GET /__test__/webhook-deliveries`). */
export class CapturingTransport implements WebhookTransport {
  readonly deliveries: WebhookDelivery[] = [];
  async send(delivery: WebhookDelivery): Promise<void> {
    if (this.deliveries.length >= 1000) this.deliveries.shift();
    this.deliveries.push(delivery);
  }
  clear(): void {
    this.deliveries.length = 0;
  }
}

/**
 * Real delivery: one POST per attempt, 5 s timeout, any non-2xx answer is a failure. Redirects are
 * not followed (a 3xx is a failed attempt), so a receiver cannot bounce the request elsewhere.
 */
export class FetchTransport implements WebhookTransport {
  async send(delivery: WebhookDelivery): Promise<void> {
    const res = await fetch(delivery.url, {
      method: "POST",
      headers: delivery.headers,
      body: delivery.body,
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`webhook ${delivery.webhookId} answered ${res.status}`);
  }
}
