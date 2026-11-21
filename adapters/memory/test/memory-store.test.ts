import { describe, expect, it } from "vitest";
import { newUser } from "#domain/identity/user.ts";
import { Jam, type NewJam } from "#domain/jams/jam.ts";
import { MemoryStore } from "#adapters/memory/memory-store.ts";

const T0 = Temporal.Instant.from("2027-03-01T12:00:00Z");
const jamInput: NewJam = {
  slug: "jam-q",
  title: "Queue jam",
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
import { portContract } from "../../../packages/application/test/contracts/unit-of-work.contract.ts";

/** The whole private state of the store (Maps and Sets as arrays). */
const dump = async (store: unknown) =>
  JSON.stringify(Reflect.get(store as object, "t"), (_, v: unknown) =>
    v instanceof Map || v instanceof Set ? [...v] : v,
  );

portContract("memory", async () => new MemoryStore(), dump);

describe("memory store event log (code review m1)", () => {
  it("reads and marks the outbox through the unit-of-work queue", async () => {
    const store = new MemoryStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let stored!: () => void;
    const inside = new Promise<void>((resolve) => (stored = resolve));
    // a unit stores an event, waits, then fails: its event must never be seen
    const unit = store.run({}, async (r) => {
      await r.users.add(newUser("o1", "olga", "organizer"));
      await r.jams.save(Jam.schedule("j1", "o1", jamInput, T0));
      stored();
      await gate;
      throw new Error("rolled back");
    });
    await inside;
    const pending = store.undispatched();
    const after = store.after(0);
    release();
    await expect(unit).rejects.toThrow("rolled back");
    expect(await pending).toEqual([]);
    expect(await after).toEqual([]);

    // a mark issued while a unit runs waits for it; a rollback cannot reset it
    await store.run({}, async (r) => {
      await r.users.add(newUser("o1", "olga", "organizer"));
      await r.jams.save(Jam.schedule("j1", "o1", jamInput, T0));
    });
    const [event] = await store.undispatched();
    let release2!: () => void;
    const gate2 = new Promise<void>((resolve) => (release2 = resolve));
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const failing = store.run({}, async () => {
      started();
      await gate2;
      throw new Error("rolled back");
    });
    await running;
    const mark = store.markDispatched(event!.seq);
    release2();
    await expect(failing).rejects.toThrow("rolled back");
    await mark;
    expect(await store.undispatched()).toEqual([]);
  });
});
