// CS3 webhooks without network: the published test vector, the structured-mode request a receiver
// can verify with its secret (the sender of the saved deliveries: test/webhook-sender.test.ts).
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signWebhook } from "#shared/webhook-signature.ts";
import { WebhookNotifier } from "#adapters/notifications/webhook.ts";

const SECRET = "whsec-katajam-test-vector-000000000000";
const event = {
  specversion: "1.0",
  id: "evt_000001",
  source: "/katajam/jams",
  type: "dev.katajam.jams.JamPhaseChanged.v1",
  subject: "jam_1",
  time: "2027-03-08T12:00:00Z",
  datacontenttype: "application/json",
  data: { jamId: "jam_1", slug: "hook-jam", from: "draft", to: "registration" },
};
const target = { webhookId: "whk_1", url: "https://hooks.example.test/katajam", secret: SECRET };

describe("webhook notifier (CS3)", () => {
  it("reproduces the published test vector", () => {
    const body =
      '{"specversion":"1.0","id":"evt_000001","type":"dev.katajam.jams.JamPhaseChanged.v1"}';
    expect(signWebhook(SECRET, 1804507200, body)).toBe(
      "t=1804507200,v1=0369240653e991a968b069ab85937347a239367248c7ffa9060de2eaca644adc",
    );
  });

  it("signs the CloudEvent in structured mode so the receiver can verify it", async () => {
    const [d, ...more] = await new WebhookNotifier(async () => [target]).notify(event);
    expect(more).toEqual([]);
    expect(d).toMatchObject({ webhookId: "whk_1", url: target.url, at: event.time });
    expect(JSON.parse(d!.body)).toEqual(event);
    expect(d!.headers["content-type"]).toBe("application/cloudevents+json");
    expect(d!.headers["katajam-event-id"]).toBe("evt_000001");
    const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(d!.headers["katajam-signature"]!)!;
    expect(m[1]).toBe("1804507200");
    expect(m[2]).toBe(createHmac("sha256", SECRET).update(`${m[1]}.${d!.body}`).digest("hex"));
  });

  it("makes nothing when no subscription wants the event", async () => {
    expect(await new WebhookNotifier(async () => []).notify(event)).toEqual([]);
  });
});
