// domain.md §8: of two concurrent requests with one Idempotency-Key, at most one performs the side
// effect; the other waits and replays it, or gets 409. Both implementations share the chassis.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createChassis, MemoryIdempotencyStore } from "#shared/chassis.ts";
import { TestableClock } from "#shared/time.ts";

const base = "http://127.0.0.1:21330";
let effects = 0;
/** The handler stays open until the test releases it, so the other requests arrive meanwhile. */
let release = () => {};
let gate = Promise.resolve();

const chassis = createChassis({
  kata: "idempotency",
  architecture: "none",
  testMode: true,
  clock: new TestableClock(null),
  changeScenarios: [],
  findActiveUser: async () => null,
  idempotency: () => store,
  reset: async () => {},
  events: async () => [],
  fingerprint: async () => ({}),
});
const store = new MemoryIdempotencyStore();
chassis.route("POST", "/effect", {}, async () => {
  effects += 1;
  await gate;
  return { status: 201, body: { effect: effects } };
});

beforeAll(() => chassis.listen(21330));
afterAll(() => chassis.app.close());

const post = async (key: string, body: string) => {
  const res = await fetch(`${base}/effect`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body,
  });
  await res.arrayBuffer();
  return { status: res.status, replayed: res.headers.get("idempotency-replayed") !== null };
};

describe("one Idempotency-Key in parallel", () => {
  it("performs the side effect once; the rest replay it or are refused", async () => {
    gate = new Promise<void>((resolve) => (release = resolve));
    const same = Array.from({ length: 10 }, () => post("k1", "{}"));
    const other = post("k1", '{"other":true}');
    await new Promise((r) => setTimeout(r, 500));
    release();
    const answers = await Promise.all(same);
    const different = await other;
    expect(effects).toBe(1);
    // whichever body arrived first owns the key; every request with another body gets 422
    const all = [...answers, different];
    expect(all.filter((a) => a.status === 201 && !a.replayed)).toHaveLength(1);
    expect(all.filter((a) => a.status !== 201 && a.status !== 422)).toEqual([]);
  });
});
