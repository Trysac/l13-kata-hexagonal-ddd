// CS3 subscription rules without any adapter: owner only, https URL, well-formed event types,
// secret length, and which events a subscription wants.
import { describe, expect, it } from "vitest";
import { Jam, type NewJam } from "#domain/jams/jam.ts";
import {
  WebhookSubscription,
  type NewWebhook,
} from "#domain/notifications/webhook-subscription.ts";
import { DomainError } from "#domain/shared/domain.ts";

const T0 = Temporal.Instant.from("2027-03-01T12:00:00Z");
const jamInput: NewJam = {
  slug: "hook-jam",
  title: "Hooks",
  theme: "Echoes",
  timeZone: "UTC",
  aiPolicy: "allowed",
  criteria: [{ key: "fun", name: "Fun", weight: 1 }],
  schedule: {
    startsAt: T0.add({ hours: 24 }),
    submissionDeadline: T0.add({ hours: 72 }),
    judgingEndsAt: T0.add({ hours: 168 }),
  },
};
const jam = Jam.schedule("jam1", "owner", jamInput, T0);
const PHASE = "dev.katajam.jams.JamPhaseChanged.v1";
const hook = (over: Partial<NewWebhook> = {}): NewWebhook => ({
  url: "https://hooks.example.test/katajam",
  eventTypes: [PHASE],
  secret: "x".repeat(32),
  ...over,
});
const failure = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    const d = e as DomainError;
    return { code: d.code, pointer: d.pointer };
  }
  return "no error";
};

describe("WebhookSubscription (CS3)", () => {
  it("the owner subscribes; the subscription keeps the jam, types and secret", () => {
    const w = WebhookSubscription.subscribe("w1", jam, "owner", hook(), T0);
    expect(w.state).toEqual({
      id: "w1",
      jamId: "jam1",
      jamSlug: "hook-jam",
      url: "https://hooks.example.test/katajam",
      eventTypes: [PHASE],
      secret: "x".repeat(32),
      createdAt: T0,
    });
  });

  it("anyone but the owner is forbidden", () => {
    expect(failure(() => WebhookSubscription.subscribe("w1", jam, "other", hook(), T0))).toEqual({
      code: "forbidden",
      pointer: undefined,
    });
  });

  it("rejects a non-https URL, a malformed event type and a secret out of 32-128 characters", () => {
    const sub = (over: Partial<NewWebhook>) => () =>
      WebhookSubscription.subscribe("w1", jam, "owner", hook(over), T0);
    expect(failure(sub({ url: "http://hooks.example.test/plain" }))).toEqual({
      code: "validation-failed",
      pointer: "/url",
    });
    expect(failure(sub({ url: "not a url" }))).toEqual({
      code: "validation-failed",
      pointer: "/url",
    });
    expect(failure(sub({ eventTypes: [PHASE, "phase-changed"] }))).toEqual({
      code: "validation-failed",
      pointer: "/eventTypes/1",
    });
    expect(failure(sub({ eventTypes: [] }))).toEqual({
      code: "validation-failed",
      pointer: "/eventTypes",
    });
    expect(failure(sub({ secret: "short" }))).toEqual({
      code: "validation-failed",
      pointer: "/secret",
    });
    expect(failure(sub({ secret: "x".repeat(129) }))).toEqual({
      code: "validation-failed",
      pointer: "/secret",
    });
  });

  it("wants only listed types of its own jam", () => {
    const w = WebhookSubscription.subscribe("w1", jam, "owner", hook(), T0);
    expect(w.wants(PHASE, "hook-jam")).toBe(true);
    expect(w.wants("dev.katajam.jams.ThemeRevealed.v1", "hook-jam")).toBe(false);
    expect(w.wants(PHASE, "other-jam")).toBe(false);
  });
});
