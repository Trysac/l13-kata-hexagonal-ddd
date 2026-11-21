// Use-case regressions for the 2026-11-21 code review: results read their teams in one batch
// (m6), and "no rating" is told from "no submission" structurally (n3).
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MemoryStore } from "#adapters/memory/memory-store.ts";
import { NotFoundError } from "#domain/shared/domain.ts";
import { createUseCases } from "#application/usecases.ts";
import type { Repositories, UnitContext, UnitOfWork } from "#application/ports.ts";

const T0 = Temporal.Instant.from("2027-03-01T12:00:00Z");

/** A unit of work over the memory store that counts the team reads. */
function countingStore() {
  const store = new MemoryStore();
  const reads = { byId: 0, byIds: 0 };
  const uow: UnitOfWork = {
    run<T>(ctx: UnitContext, work: (r: Repositories) => Promise<T>) {
      return store.run(ctx, (r) =>
        work({
          ...r,
          teams: {
            ...r.teams,
            byId: (id) => {
              reads.byId += 1;
              return r.teams.byId(id);
            },
            byIds: (ids) => {
              reads.byIds += 1;
              return r.teams.byIds(ids);
            },
          },
        }),
      );
    },
  };
  return { uow, reads };
}

async function setup() {
  let now = T0;
  let n = 0;
  const { uow, reads } = countingStore();
  const uc = createUseCases({
    uow,
    clock: { now: () => now },
    ids: { next: (prefix) => `${prefix}_${++n}` },
    secrets: { generate: () => "g".repeat(64) },
    hasher: { sha256Hex: (text) => createHash("sha256").update(text).digest("hex") },
    cover: () => null,
  });
  const olga = await uc.demoUser({}, "organizer", "olga");
  const judge = await uc.demoUser({}, "judge", "jude");
  await uc.createJam({}, olga, {
    slug: "fix-jam",
    title: "Fixes",
    theme: "x",
    timeZone: "UTC",
    aiPolicy: "allowed",
    criteria: [{ key: "fun", name: "Fun", weight: 1 }],
    schedule: {
      startsAt: T0.add({ hours: 24 }),
      submissionDeadline: T0.add({ hours: 72 }),
      judgingEndsAt: T0.add({ hours: 168 }),
    },
  });
  await uc.transition({}, olga, "fix-jam", "registration");
  const subs: string[] = [];
  for (const handle of ["ana", "ben", "cris"]) {
    const p = await uc.demoUser({}, "participant", handle);
    const team = await uc.formTeam({}, p, "fix-jam", `Team ${handle}`);
    now = T0.add({ hours: 30 });
    const { submission } = await uc.putSubmission({}, p, "fix-jam", team.id, {
      title: `Game ${handle}`,
      buildUrl: "https://b.example.test",
      sourceUrl: "https://c.example.test",
    });
    subs.push(submission.id);
    now = T0;
  }
  return { uc, olga, judge, subs, reads, at: (h: number) => (now = T0.add({ hours: h })) };
}

describe("use cases — review fixes", () => {
  it("code-m6: publishing results reads the teams in one batch", async () => {
    const { uc, olga, judge, subs, reads, at } = await setup();
    at(100);
    await uc.transition({}, olga, "fix-jam", "judging");
    for (const id of subs) await uc.castRating({}, judge, id, { fun: 4 });
    reads.byId = 0;
    reads.byIds = 0;
    await uc.transition({}, olga, "fix-jam", "results");
    expect(reads.byId).toBe(0);
    expect(reads.byIds).toBe(1);
    const board = await uc.leaderboard({}, "fix-jam");
    expect(board.status).toBe("final");
    expect(board.entries.map((e) => e.teamName).sort()).toEqual([
      "Team ana",
      "Team ben",
      "Team cris",
    ]);
  });

  it("code-n3: withdrawing names the missing subject structurally", async () => {
    const { uc, olga, judge, subs, at } = await setup();
    at(100);
    await uc.transition({}, olga, "fix-jam", "judging");
    const missing = await uc.withdrawRating({}, judge, subs[0]!).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(NotFoundError);
    expect((missing as NotFoundError).subject).toBe("rating");
    const noSub = await uc.withdrawRating({}, judge, "sub_none").catch((e: unknown) => e);
    expect((noSub as NotFoundError).subject).toBe("submission");
  });
});
