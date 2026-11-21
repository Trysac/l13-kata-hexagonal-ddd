// CS5 use cases on the memory store: self-deletion only (organizers own jams), pseudonym and freed
// handle, revoked identity, memberships removed while teams are open (MemberLeft before
// ParticipantDeleted), ratings kept anonymously and published results never recalculated (I8, I9).
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "#adapters/memory/memory-store.ts";
import type { User } from "#domain/identity/user.ts";
import { createUseCases } from "#application/usecases.ts";

const T0 = Temporal.Instant.from("2027-03-01T12:00:00Z");
const sha8 = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 8);
let now = T0;
let store: MemoryStore;
let uc: ReturnType<typeof createUseCases>;
let olga: User;
let ana: User;
let ben: User;
let cris: User;

const jamInput = (slug: string) => ({
  slug,
  title: "Deletion",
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
const content = {
  title: "Fox",
  buildUrl: "https://b.example.test",
  sourceUrl: "https://c.example.test",
};

beforeEach(async () => {
  let n = 0;
  now = T0;
  store = new MemoryStore();
  uc = createUseCases({
    uow: store,
    clock: { now: () => now },
    ids: { next: (prefix) => `${prefix}_${++n}` },
    secrets: { generate: () => "g".repeat(64) },
    hasher: { sha256Hex: (text) => createHash("sha256").update(text).digest("hex") },
    cover: () => null,
  });
  olga = await uc.demoUser({}, "organizer", "olga");
  ana = await uc.demoUser({}, "participant", "ana");
  ben = await uc.demoUser({}, "participant", "ben");
  cris = await uc.demoUser({}, "participant", "cris");
  await uc.createJam({}, olga, jamInput("del-jam"));
  await uc.transition({}, olga, "del-jam", "registration");
});

const codeOf = async (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code: string }) => e.code,
  );
const eventTypes = async () =>
  (await store.after(0)).map((e) => String(e.event.type).split(".")[3]);

/** Two teams with one submission each, in judging; cris rated the owls. */
async function judgingJam() {
  const foxes = await uc.formTeam({}, ana, "del-jam", "Foxes");
  const owls = await uc.formTeam({}, ben, "del-jam", "Owls");
  now = T0.add({ hours: 30 });
  await uc.putSubmission({}, ana, "del-jam", foxes.id, content);
  const owl = await uc.putSubmission({}, ben, "del-jam", owls.id, { ...content, title: "Owl" });
  now = T0.add({ hours: 80 });
  await uc.transition({}, olga, "del-jam", "judging");
  await uc.castRating({}, cris, owl.submission.id, { fun: 5 });
  await uc.castRating({}, ana, owl.submission.id, { fun: 3 });
  return { foxes, owls, owlSub: owl.submission.id };
}

describe("participant deletion (CS5, I9)", () => {
  it("only the user themself may delete; organizers cannot; unknown ids are not found", async () => {
    expect(await codeOf(uc.deleteParticipant({}, ben, ana.id))).toBe("forbidden");
    expect(await codeOf(uc.deleteParticipant({}, olga, olga.id))).toBe("forbidden");
    expect(await codeOf(uc.deleteParticipant({}, ana, "usr_nobody"))).toBe("not-found");
    expect((await uc.participant(ana.id)).deleted).toBe(false);
  });

  it("pseudonymizes the profile, revokes the identity and frees the handle", async () => {
    await uc.deleteParticipant({}, ana, ana.id);
    expect(await uc.participant(ana.id)).toEqual({
      id: ana.id,
      handle: `deleted-${sha8(ana.id)}`,
      role: "participant",
      judgeType: null,
      deleted: true,
    });
    expect(await uc.findUser(ana.id)).toBeNull();
    expect(await codeOf(uc.deleteParticipant({}, ana, ana.id))).toBe("not-found");
    const again = await uc.demoUser({}, "participant", "ana");
    expect(again.id).not.toBe(ana.id);
    expect(again.deleted).toBe(false);
    expect(await eventTypes()).toContain("ParticipantDeleted");
  });

  it("removes memberships while teams are open: MemberLeft first, then ParticipantDeleted", async () => {
    const team = await uc.formTeam({}, ana, "del-jam", "Foxes");
    await uc.addMember({}, ben, team.id, ben.id);
    await uc.deleteParticipant({}, ana, ana.id);
    const after = await uc.getTeam({}, team.id);
    expect(after.members.map((m) => m.participantId)).toEqual([ben.id]);
    expect(after.captainId).toBe(ben.id);
    expect((await eventTypes()).slice(-2)).toEqual(["MemberLeft", "ParticipantDeleted"]);
    const deleted = (await store.after(0)).at(-1)!.event;
    expect(deleted.subject).toBe(ana.id);
    expect(deleted.data).toEqual({ participantId: ana.id, pseudonym: `deleted-${sha8(ana.id)}` });
  });

  it("in judging the membership stays with the pseudonym and the ratings keep counting", async () => {
    const { foxes, owlSub } = await judgingJam();
    await uc.deleteParticipant({}, cris, cris.id);
    await uc.deleteParticipant({}, ana, ana.id);
    const team = await uc.getTeam({}, foxes.id);
    expect(team.members).toEqual([
      expect.objectContaining({ participantId: ana.id, handle: `deleted-${sha8(ana.id)}` }),
    ]);
    const board = await uc.leaderboard({}, "del-jam");
    expect(board.entries[0]).toMatchObject({ submissionId: owlSub, ratingsCount: 2 });
    expect((await eventTypes()).slice(-2)).toEqual(["ParticipantDeleted", "ParticipantDeleted"]);
  });

  it("never recalculates published results", async () => {
    await judgingJam();
    await uc.transition({}, olga, "del-jam", "results");
    const before = await uc.leaderboard({}, "del-jam");
    await uc.deleteParticipant({}, cris, cris.id);
    expect(await uc.leaderboard({}, "del-jam")).toEqual(before);
  });
});
