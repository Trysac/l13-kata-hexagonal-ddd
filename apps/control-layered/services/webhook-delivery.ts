// Layered control — webhook delivery (CS3). `emit` saves one signed delivery per matching
// subscription in the same transaction as the event, so a rolled-back effect sends nothing and a
// retry resends the exact signed bytes. The pending ones are posted after each response, at start-up
// and periodically (#shared/delivery.ts): retried with exponential backoff (500 ms, 1 s, 2 s), then
// marked failed. At least once: receivers drop repeats by KataJam-Delivery-Id. In test mode
// deliveries are only captured.
import { webhookHeaders, type WebhookDelivery } from "#shared/webhook-signature.ts";
import { deliveryId, DeliverySender, sqlDeliveryQueue } from "#shared/delivery.ts";
import { webhookDeliveries, webhooks, type Tx } from "../repositories.ts";

export async function queueDeliveries(tx: Tx, event: Record<string, unknown>): Promise<void> {
  const data = event.data as Record<string, unknown>;
  const slug = data.slug ?? data.jamSlug;
  if (typeof slug !== "string") return;
  const hooks = (await webhooks.ofJam(tx, slug)).filter((w) =>
    (w.event_types as string[]).includes(event.type as string),
  );
  if (hooks.length === 0) return;
  const body = JSON.stringify(event);
  const envelope = { id: String(event.id), time: String(event.time) };
  for (const w of hooks) {
    await webhookDeliveries.insert(tx, {
      webhook_id: w.id,
      url: w.url,
      headers: webhookHeaders(w.secret, envelope, body),
      body,
      at: envelope.time,
      next_attempt_at: new Date(),
    });
  }
}

/** `GET /__test__/webhook-deliveries`: every queued delivery, oldest first. */
export async function listDeliveries(tx: Tx): Promise<WebhookDelivery[]> {
  return (await webhookDeliveries.all(tx)).map((d) => ({
    id: deliveryId(d.seq),
    webhookId: d.webhook_id,
    url: d.url,
    headers: { ...(d.headers as Record<string, string>), "katajam-delivery-id": deliveryId(d.seq) },
    body: d.body,
    at: d.at,
  }));
}

type Post = (d: { url: string; headers: Record<string, string>; body: string }) => Promise<boolean>;

/** One sender per database: two would post a delivery twice. In process memory: one instance sends. */
const senders = new WeakMap<object, DeliverySender>();

export function senderOf(tx: Tx, post: Post): DeliverySender {
  let sender = senders.get(tx);
  if (!sender) senders.set(tx, (sender = new DeliverySender(sqlDeliveryQueue(tx), post)));
  return sender;
}

/** Sends the pending deliveries that are due and waits for that (tests); `post` is fetch-based. */
export const sendPending = (tx: Tx, post: Post): Promise<void> => senderOf(tx, post).drain();

/** One POST, 5 s timeout; redirects are not followed (a 3xx counts as a failed attempt). */
export async function httpPost(d: {
  url: string;
  headers: Record<string, string>;
  body: string;
}): Promise<boolean> {
  const res = await fetch(d.url, {
    method: "POST",
    headers: d.headers,
    body: d.body,
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  return res.ok;
}
