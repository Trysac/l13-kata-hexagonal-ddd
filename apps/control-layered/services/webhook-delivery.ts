// Layered control — webhook delivery (CS3). `emit` queues one signed delivery per matching
// subscription in the same transaction as the event, so a rolled-back effect sends nothing and a
// retry resends the exact signed bytes. After each response the pending ones are POSTed; a failure
// is retried with exponential backoff (500 ms, 1 s, 2 s) and then marked failed. At least once:
// receivers deduplicate by KataJam-Event-Id. In test mode deliveries are only captured.
import { webhookHeaders, type WebhookDelivery } from "#shared/webhook-signature.ts";
import { webhookDeliveries, webhooks, type Tx } from "../repositories.ts";

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 500;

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
    });
  }
}

/** `GET /__test__/webhook-deliveries`: every queued delivery, oldest first. */
export async function listDeliveries(tx: Tx): Promise<WebhookDelivery[]> {
  return (await webhookDeliveries.all(tx)).map((d) => ({
    id: `dlv_${String(d.seq).padStart(6, "0")}`,
    webhookId: d.webhook_id,
    url: d.url,
    headers: d.headers as Record<string, string>,
    body: d.body,
    at: d.at,
  }));
}

/** Sends the pending deliveries that are due; `post` is fetch-based outside the tests. */
export async function sendPending(
  tx: Tx,
  post: (d: { url: string; headers: Record<string, string>; body: string }) => Promise<boolean>,
): Promise<void> {
  const now = Date.now();
  for (const d of await webhookDeliveries.due(tx, new Date(now))) {
    let ok: boolean;
    try {
      ok = await post({ url: d.url, headers: d.headers as Record<string, string>, body: d.body });
    } catch {
      ok = false;
    }
    const attempts = d.attempts + 1;
    await webhookDeliveries.update(tx, d.seq, {
      status: ok ? "delivered" : attempts >= MAX_ATTEMPTS ? "failed" : "pending",
      attempts,
      next_attempt_at: new Date(now + BASE_DELAY_MS * 2 ** (attempts - 1)),
    });
  }
}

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
