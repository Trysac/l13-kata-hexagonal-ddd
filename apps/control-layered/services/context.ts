// Layered control — shared service context: database, clock, request context and event emission.
import type { Kysely } from "kysely";
import type { DB } from "#shared/db.ts";
import { newId } from "#shared/http.ts";
import { iso, type TestableClock } from "#shared/time.ts";
import { outbox, type Tx } from "../repositories.ts";
import { queueDeliveries } from "./webhook-delivery.ts";

export interface Services {
  db: Kysely<DB>;
  clock: TestableClock;
}

export interface RequestContext {
  traceparent?: string;
}

/** Appends a CloudEvent to the outbox and queues its webhook deliveries, in the caller's transaction (domain.md §9.1). */
export async function emit(
  tx: Tx,
  rc: RequestContext,
  context: string,
  name: string,
  subject: string,
  data: Record<string, unknown>,
  time: Temporal.Instant,
): Promise<void> {
  const event = {
    specversion: "1.0",
    id: newId("evt"),
    source: `/katajam/${context}`,
    type: `dev.katajam.${context}.${name}.v1`,
    subject,
    time: iso(time),
    datacontenttype: "application/json",
    ...(rc.traceparent ? { traceparent: rc.traceparent } : {}),
    data,
  };
  await outbox.append(tx, event);
  await queueDeliveries(tx, event); // CS3
}
