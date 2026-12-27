// Reads apply the transitions due now, so two of them can compete for one: the loser starts again
// instead of answering 409 to a GET. Commands still report the conflict.
import { describe, expect, it } from "vitest";
import { DomainError } from "#domain/shared/domain.ts";
import { newUser } from "#domain/identity/user.ts";
import type { Repositories, UnitContext } from "#application/ports.ts";
import { createUseCases } from "#application/usecases.ts";
import { MemoryStore } from "#adapters/memory/memory-store.ts";

/** A store whose next `conflicts` units lose against another one when they commit. */
class ContestedStore extends MemoryStore {
  conflicts = 0;
  units = 0;
  override run<T>(ctx: UnitContext, work: (r: Repositories) => Promise<T>): Promise<T> {
    this.units += 1;
    return super.run(ctx, async (r) => {
      const result = await work(r);
      if (this.conflicts > 0) {
        this.conflicts -= 1;
        throw new DomainError("concurrent-modification", "lost");
      }
      return result;
    });
  }
}

const olga = newUser("o1", "olga", "organizer");

async function setup() {
  const uow = new ContestedStore();
  let id = 0;
  let now = Temporal.Instant.from("2027-03-01T12:00:00Z");
  const uc = createUseCases({
    uow,
    clock: { now: () => now },
    ids: { next: (prefix) => `${prefix}_${++id}` },
    secrets: { generate: () => "s".repeat(32) },
    hasher: { sha256Hex: (text) => text },
    cover: () => null,
  });
  await uow.run({}, (r) => r.users.add(olga));
  await uc.createJam({}, olga, {
    slug: "contested",
    title: "Contested",
    theme: "Echoes",
    timeZone: "UTC",
    aiPolicy: "allowed",
    criteria: [{ key: "fun", name: "Fun", weight: 1 }],
    schedule: {
      startsAt: Temporal.Instant.from("2027-03-02T12:00:00Z"),
      submissionDeadline: Temporal.Instant.from("2027-03-04T12:00:00Z"),
      judgingEndsAt: Temporal.Instant.from("2027-03-08T12:00:00Z"),
    },
  });
  await uc.transition({}, olga, "contested", "registration");
  now = Temporal.Instant.from("2027-03-03T12:00:00Z");
  uow.units = 0;
  return { uow, uc };
}

describe("units that lose a race", () => {
  it("a query starts again and applies the transition once", async () => {
    const { uow, uc } = await setup();
    const before = (await uow.after(0)).length;
    uow.conflicts = 2;
    expect((await uc.getJam({}, null, "contested")).phase).toBe("running");
    expect(uow.units).toBe(3);
    const events = (await uow.after(0)).slice(before).map((e) => e.event.type);
    expect(events).toEqual([
      "dev.katajam.jams.JamPhaseChanged.v1",
      "dev.katajam.jams.ThemeRevealed.v1",
    ]);
  });

  it("a query gives up after five units", async () => {
    const { uow, uc } = await setup();
    uow.conflicts = 100;
    await expect(uc.leaderboard({}, "contested")).rejects.toMatchObject({
      code: "concurrent-modification",
    });
    expect(uow.units).toBe(5);
  });

  it("a query does not repeat other failures", async () => {
    const { uow, uc } = await setup();
    await expect(uc.getJam({}, null, "nobody")).rejects.toMatchObject({ code: "not-found" });
    expect(uow.units).toBe(1);
  });

  it("a command reports the conflict to its caller", async () => {
    const { uow, uc } = await setup();
    uow.conflicts = 1;
    await expect(
      uc.extendDeadline({}, olga, "contested", { days: 1 }, "Holiday"),
    ).rejects.toMatchObject({ code: "concurrent-modification" });
    expect(uow.units).toBe(1);
  });
});
