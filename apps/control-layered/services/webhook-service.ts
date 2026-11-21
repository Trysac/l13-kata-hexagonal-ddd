// Layered control — webhook subscriptions (CS3): the jam's owner subscribes an https endpoint to
// some event types. URL, type and secret formats are checked by the request schema.
import { randomBytes } from "node:crypto";
import { newId, Problem } from "#shared/http.ts";
import { iso } from "#shared/time.ts";
import { webhooks, type Tx, type UserRow } from "../repositories.ts";
import type { RequestContext, Services } from "./context.ts";
import { loadJam } from "./jam-service.ts";

export interface CreateWebhookInput {
  url: string;
  eventTypes: string[];
  secret?: string;
}

export async function createWebhook(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  slug: string,
  input: CreateWebhookInput,
) {
  if (actor.role !== "organizer")
    throw new Problem(403, "forbidden", "only organizers manage webhooks");
  const jam = await loadJam(s, tx, rc, slug);
  if (actor.id !== jam.owner_id)
    throw new Problem(403, "forbidden", "only the owner manages webhooks");
  const now = s.clock.now();
  const row = {
    id: newId("whk"),
    jam_id: jam.id,
    jam_slug: jam.slug,
    url: input.url,
    event_types: input.eventTypes,
    secret: input.secret ?? randomBytes(32).toString("hex"),
    created_at: new Date(now.epochMilliseconds),
  };
  await webhooks.insert(tx, row);
  // the secret is returned only here
  return {
    id: row.id,
    jamSlug: row.jam_slug,
    url: row.url,
    eventTypes: row.event_types,
    secret: row.secret,
    createdAt: iso(now),
  };
}
