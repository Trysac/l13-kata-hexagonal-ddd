// Layered control: the pending webhook deliveries are sent after every response. Those passes must
// not overlap (two would post one delivery twice) nor read the whole backlog at once.
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { openPGlite } from "#shared/db.ts";
import { sendPending } from "../apps/control-layered/services/webhook-delivery.ts";

describe("pending webhook deliveries", () => {
  it("20 requests at once post each delivery once, reading a bounded batch at a time", async () => {
    const queries: string[] = [];
    const database = await openPGlite(undefined, { onQuery: (q) => void queries.push(q) });
    // no jam or subscription needed to send: the delivery row carries the signed request
    await sql`set session_replication_role = replica`.execute(database.db);
    await sql`insert into webhook_deliveries (webhook_id, url, headers, body, at)
      select 'w', 'https://receiver.example.test', '{}', n::text, 'now'
      from generate_series(1, 250) n`.execute(database.db);
    await sql`insert into webhooks (id, jam_id, jam_slug, url, event_types, secret, created_at)
      values ('w', 'j', 'j', 'u', '[]', 's', now())`.execute(database.db);
    queries.length = 0;
    const posted: string[] = [];
    const post = async (d: { body: string }) => {
      posted.push(d.body);
      return true;
    };
    await Promise.all(Array.from({ length: 20 }, () => sendPending(database.db, post)));
    expect(posted).toHaveLength(250);
    expect(new Set(posted).size).toBe(250);
    const reads = queries.filter((q) => /^select .* from "webhook_deliveries"/.test(q));
    expect(reads.filter((q) => !q.includes("limit"))).toEqual([]);
    await database.close();
  }, 120_000);
});
