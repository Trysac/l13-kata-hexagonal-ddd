// The published language (spec asyncapi/): domain events become CloudEvents 1.0 before they are
// stored in the outbox. Adapters only persist the envelope this function builds.
import type { DomainEvent } from "#domain/shared/domain.ts";
import type { UnitContext } from "./ports.ts";
import { instant } from "./views.ts";

export function toCloudEvent(
  e: DomainEvent,
  id: string,
  ctx: UnitContext,
): Record<string, unknown> {
  return {
    specversion: "1.0",
    id,
    source: `/katajam/${e.context}`,
    type: `dev.katajam.${e.context}.${e.name}.v1`,
    subject: e.subject,
    time: instant(e.at),
    datacontenttype: "application/json",
    ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
    data: e.data,
  };
}
