// CS3 use cases on the memory store: the subscription is the organizer's (role gate in the
// permission table, ownership in the aggregate), the secret is generated when absent, and the
// targets of an event are the subscriptions of its jam that list its type.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "#adapters/memory/memory-store.ts";
import type { User } from "#domain/identity/user.ts";
import { createUseCases } from "#application/usecases.ts";

const T0 = Temporal.Instant.from("2027-03-01T12:00:00Z");
const PHASE = "dev.katajam.jams.JamPhaseChanged.v1";
const HOOK_URL = "https://hooks.example.test/katajam";
let uc: ReturnType<typeof createUseCases>;
let olga: User;
let otto: User;
let ana: User;

const jam = (slug: string) => ({
  slug,
  title: "Hooks",
  theme: "x",
  timeZone: "UTC",
  aiPolicy: "allowed" as const,
  criteria: [{ key: "fun", name: "Fun", weight: 1 }],
  schedule: {
    startsAt: T0.add({ hours: 24 }),
    submissionDeadline: T0.add({ hours: 72 }),
    judgingEndsAt: T0.add({ hours: 168 }),
  },
});

beforeEach(async () => {
  let n = 0;
  uc = createUseCases({
    uow: new MemoryStore(),
    clock: { now: () => T0 },
    ids: { next: (prefix) => `${prefix}_${++n}` },
    secrets: { generate: () => "g".repeat(64) },
    hasher: { sha256Hex: (text) => createHash("sha256").update(text).digest("hex") },
    cover: () => null,
  });
  olga = await uc.demoUser({}, "organizer", "olga");
  otto = await uc.demoUser({}, "organizer", "otto");
  ana = await uc.demoUser({}, "participant", "ana");
  await uc.createJam({}, olga, jam("hook-jam"));
  await uc.createJam({}, olga, jam("other-jam"));
});

const codeOf = async (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code: string }) => e.code,
  );

describe("webhook subscriptions (CS3)", () => {
  it("the owner subscribes and gets the generated secret once, in the response", async () => {
    const hook = await uc.subscribeWebhook({}, olga, "hook-jam", {
      url: HOOK_URL,
      eventTypes: [PHASE],
    });
    expect(hook).toEqual({
      id: "whk_6",
      jamSlug: "hook-jam",
      url: HOOK_URL,
      eventTypes: [PHASE],
      secret: "g".repeat(64),
      createdAt: "2027-03-01T12:00:00Z",
    });
  });

  it("keeps a given secret", async () => {
    const secret = "whsec-katajam-test-vector-000000000000";
    const hook = await uc.subscribeWebhook({}, olga, "hook-jam", {
      url: HOOK_URL,
      eventTypes: [PHASE],
      secret,
    });
    expect(hook.secret).toBe(secret);
  });

  it("another organizer and a participant are forbidden; an unknown jam is not found", async () => {
    const input = { url: HOOK_URL, eventTypes: [PHASE] };
    expect(await codeOf(uc.subscribeWebhook({}, otto, "hook-jam", input))).toBe("forbidden");
    expect(await codeOf(uc.subscribeWebhook({}, ana, "hook-jam", input))).toBe("forbidden");
    expect(await codeOf(uc.subscribeWebhook({}, olga, "no-jam", input))).toBe("not-found");
  });

  it("targets only the subscriptions of the event's jam that list its type", async () => {
    const a = await uc.subscribeWebhook({}, olga, "hook-jam", {
      url: HOOK_URL,
      eventTypes: [PHASE],
    });
    await uc.subscribeWebhook({}, olga, "hook-jam", {
      url: "https://hooks.example.test/themes",
      eventTypes: ["dev.katajam.jams.ThemeRevealed.v1"],
    });
    await uc.subscribeWebhook({}, olga, "other-jam", { url: HOOK_URL, eventTypes: [PHASE] });
    const event = (slug: string, type = PHASE) => ({ id: "evt_1", type, data: { slug } });
    expect(await uc.webhookTargets(event("hook-jam"))).toEqual([
      { webhookId: a.id, url: HOOK_URL, secret: "g".repeat(64) },
    ]);
    expect(await uc.webhookTargets(event("hook-jam", "dev.katajam.jams.JamScheduled.v1"))).toEqual(
      [],
    );
    expect(await uc.webhookTargets({ id: "evt_2", type: PHASE, data: {} })).toEqual([]);
  });
});
