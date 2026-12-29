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

/** Records, per unit, the order in which the repositories are asked. */
class TracedStore extends ContestedStore {
  calls: string[] = [];
  override run<T>(ctx: UnitContext, work: (r: Repositories) => Promise<T>): Promise<T> {
    return super.run(ctx, (r) => {
      const traced = Object.fromEntries(
        Object.entries(r).map(([name, repo]) => [
          name,
          Object.fromEntries(
            Object.entries(repo as Record<string, (...a: unknown[]) => unknown>).map(([m, f]) => [
              m,
              (...args: unknown[]) => {
                this.calls.push(`${name}.${m}`);
                return f(...args);
              },
            ]),
          ),
        ]),
      );
      return work(traced as unknown as Repositories);
    });
  }
}

/** A jam in judging with one submission, and a participant outside its team. */
async function judging() {
  const uow = new TracedStore();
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
  const ana = newUser("p1", "ana", "participant");
  const bo = newUser("p2", "bob", "participant");
  for (const user of [olga, ana, bo]) await uow.run({}, (r) => r.users.add(user));
  await uc.createJam({}, olga, {
    slug: "rated",
    title: "Rated",
    theme: "Echoes",
    timeZone: "UTC",
    criteria: [{ key: "fun", name: "Fun", weight: 1 }],
    schedule: {
      startsAt: Temporal.Instant.from("2027-03-02T12:00:00Z"),
      submissionDeadline: Temporal.Instant.from("2027-03-04T12:00:00Z"),
      judgingEndsAt: Temporal.Instant.from("2027-03-08T12:00:00Z"),
    },
  });
  await uc.transition({}, olga, "rated", "registration");
  const team = await uc.formTeam({}, ana, "rated", "Foxes");
  now = Temporal.Instant.from("2027-03-03T12:00:00Z");
  const { submission } = await uc.putSubmission({}, ana, "rated", team.id, {
    title: "Fox",
    buildUrl: "https://b.example.test",
    sourceUrl: "https://c.example.test",
    aiDeclaration: { used: false, tools: [] },
  });
  now = Temporal.Instant.from("2027-03-05T12:00:00Z");
  await uc.transition({}, olga, "rated", "judging");
  uow.units = 0;
  uow.calls = [];
  const cast = () => uc.castRating({}, bo, submission.id, { fun: 4 });
  return { uow, uc, bo, submissionId: submission.id, cast };
}

const ratingEvents = async (uow: MemoryStore) =>
  (await uow.after(0)).filter((e) => String(e.event.type).includes("RatingCast")).length;

describe("casting a rating", () => {
  it("a lost race runs again and leaves one event", async () => {
    const { uow, cast } = await judging();
    uow.conflicts = 1;
    expect((await cast()).created).toBe(true);
    expect(uow.units).toBe(2);
    expect(await ratingEvents(uow)).toBe(1);
  });

  it("gives up after five units and leaves no event", async () => {
    const { uow, cast } = await judging();
    uow.conflicts = 100;
    await expect(cast()).rejects.toMatchObject({ code: "concurrent-modification" });
    expect(uow.units).toBe(5);
    expect(await ratingEvents(uow)).toBe(0);
  });

  const commands = {
    cast: (j: Awaited<ReturnType<typeof judging>>) => j.cast(),
    withdraw: async (j: Awaited<ReturnType<typeof judging>>) => {
      await j.cast();
      j.uow.calls = [];
      await j.uc.withdrawRating({}, j.bo, j.submissionId);
    },
    conflict: (j: Awaited<ReturnType<typeof judging>>) =>
      j.uc.declareConflict({}, j.bo, j.submissionId, undefined),
  };
  it.each(Object.entries(commands))(
    "%s takes its turn before reading, and reads the phase it decides on while holding it",
    async (_name, command) => {
      const j = await judging();
      await command(j);
      const calls = j.uow.calls;
      expect(calls[0]).toBe("ballots.takeTurn");
      const held = calls.indexOf("jams.hold");
      expect(held).toBeGreaterThan(0);
      expect(calls.indexOf("jams.byId", held)).toBeGreaterThan(held);
      for (const read of ["ballots.get", "conflicts.exists"]) {
        const at = calls.indexOf(read);
        if (at >= 0) expect(at).toBeGreaterThan(held);
      }
    },
  );
});
