// Domain rules pinned at their edges: problem codes with their pointers, recorded events and their
// payloads, the state after each transition and the boundary values of each rule (sheet S8).
import { describe, expect, it } from "vitest";
import { claimHandle, newUser, retype } from "#domain/identity/user.ts";
import { Jam, type NewJam } from "#domain/jams/jam.ts";
import { isPhase } from "#domain/jams/phase.ts";
import { Team } from "#domain/teams/team.ts";
import { Submission } from "#domain/submissions/submission.ts";
import { Ballot, assertCanWithdraw, declareConflict } from "#domain/judging/ballot.ts";
import { ResultSheet } from "#domain/results/result-sheet.ts";
import { computeResults } from "#domain/results/scoring.ts";
import {
  WebhookSubscription,
  type NewWebhook,
} from "#domain/notifications/webhook-subscription.ts";
import type { DomainError } from "#domain/shared/domain.ts";

const T0 = Temporal.Instant.from("2027-03-01T12:00:00Z");
const at = (h: number, m = 0) => T0.add({ hours: h, minutes: m });
const input = (over: Partial<NewJam> = {}): NewJam => ({
  slug: "spring-jam",
  title: "Spring",
  theme: "Echoes",
  timeZone: "America/Lima",
  aiPolicy: "allowed",
  criteria: [
    { key: "fun", name: "Fun", weight: 2 },
    { key: "art", name: "Art", weight: 1 },
  ],
  schedule: { startsAt: at(24), submissionDeadline: at(72), judgingEndsAt: at(168) },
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
const codeOf = (fn: () => unknown) => {
  const f = failure(fn);
  return typeof f === "string" ? f : f.code;
};
const org = newUser("o1", "olga", "organizer");
const ana = newUser("p1", "ana", "participant");
const ben = newUser("p2", "ben", "participant");
const cris = newUser("p3", "cris", "participant");
const judge = newUser("j1", "jude", "judge");
const content = {
  title: "Fox",
  description: "",
  buildUrl: "https://b.example.test",
  sourceUrl: "https://c.example.test",
};

function registrationJam(over: Partial<NewJam> = {}) {
  const jam = Jam.schedule("jam1", org.id, input(over), T0);
  jam.advance(org.id, "registration", at(1));
  return jam;
}

function runningJam(over: Partial<NewJam> = {}) {
  const jam = registrationJam(over);
  const team = Team.form("t1", jam, ana, "Foxes", at(2));
  jam.refresh(at(25));
  return { jam, team };
}

function judgingJam() {
  const { jam, team } = runningJam();
  const sub = Submission.submit("s1", jam, team, "p1", content, undefined, at(30));
  jam.refresh(at(80));
  jam.advance(org.id, "judging", at(80));
  const ctx = (rater = judge) => ({ jam, submission: sub, team, rater, conflicted: false });
  return { jam, team, sub, ctx };
}

describe("Identity rules", () => {
  it("handles match the whole pattern: no leading or trailing extra characters", () => {
    expect(failure(() => newUser("u", "Xana", "participant"))).toEqual({
      code: "validation-failed",
      pointer: "/handle",
    });
    expect(failure(() => newUser("u", "ana!", "participant"))).toEqual({
      code: "validation-failed",
      pointer: "/handle",
    });
    expect(newUser("u", "ana-9", "participant").handle).toBe("ana-9");
  });

  it("the deleted- prefix and a judge type on a non-judge point at their fields (CS2, CS5)", () => {
    expect(failure(() => newUser("u", "deleted-abc", "participant"))).toEqual({
      code: "validation-failed",
      pointer: "/handle",
    });
    expect(failure(() => newUser("u", "pia", "participant", "guest"))).toEqual({
      code: "validation-failed",
      pointer: "/judgeType",
    });
  });

  it("a handle stays with its role: same role claims it again, another role is refused", () => {
    expect(codeOf(() => claimHandle("ana", ana, "participant"))).toBe("no error");
    expect(codeOf(() => claimHandle("ana", null, "judge"))).toBe("no error");
    expect(failure(() => claimHandle("ana", ana, "judge"))).toEqual({
      code: "handle-taken",
      pointer: undefined,
    });
  });

  it("retyping changes only judges (CS2)", () => {
    expect(retype(ana, "guest")).toBeNull();
    expect(retype(judge, undefined)).toBeNull();
    expect(retype(judge, "guest")?.judgeType).toBe("guest");
  });
});

describe("Jam rules", () => {
  it("validation errors point at the offending field", () => {
    const schedule = (over: Partial<NewJam>) => () => Jam.schedule("x", "o", input(over), T0);
    expect(failure(schedule({ slug: "No Spaces" }))).toEqual({
      code: "validation-failed",
      pointer: "/slug",
    });
    expect(failure(schedule({ slug: "spring-jam!" }))).toEqual({
      code: "validation-failed",
      pointer: "/slug",
    });
    expect(failure(schedule({ timeZone: "Mars/Olympus" }))).toEqual({
      code: "validation-failed",
      pointer: "/timeZone",
    });
    expect(
      failure(
        schedule({
          criteria: [
            { key: "a", name: "A", weight: 1 },
            { key: "b", name: "B", weight: 1 },
            { key: "a", name: "C", weight: 1 },
          ],
        }),
      ),
    ).toEqual({ code: "validation-failed", pointer: "/criteria/2/key" });
    expect(
      failure(
        schedule({
          schedule: { startsAt: at(72), submissionDeadline: at(72), judgingEndsAt: at(168) },
        }),
      ),
    ).toEqual({ code: "validation-failed", pointer: "/schedule/submissionDeadline" });
    expect(
      failure(
        schedule({
          schedule: { startsAt: at(24), submissionDeadline: at(72), judgingEndsAt: at(72, 30) },
        }),
      ),
    ).toEqual({ code: "validation-failed", pointer: "/schedule/judgingEndsAt" });
    // judging may end one minute after deadline + grace
    expect(
      Jam.schedule(
        "x",
        "o",
        input({
          schedule: { startsAt: at(24), submissionDeadline: at(72), judgingEndsAt: at(72, 31) },
        }),
        T0,
      ).phase,
    ).toBe("draft");
  });

  it("records JamScheduled with the jam, its zone and its schedule", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    expect(jam.pullEvents()).toEqual([
      {
        context: "jams",
        name: "JamScheduled",
        subject: "jam1",
        data: {
          jamId: "jam1",
          slug: "spring-jam",
          title: "Spring",
          timeZone: "America/Lima",
          schedule: {
            startsAt: "2027-03-02T12:00:00Z",
            submissionDeadline: "2027-03-04T12:00:00Z",
            judgingEndsAt: "2027-03-08T12:00:00Z",
          },
        },
        at: T0,
      },
    ]);
  });

  it("phase changes name their trigger; running reveals the theme (I1, I2)", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    jam.pullEvents();
    jam.advance(org.id, "registration", at(1));
    jam.refresh(at(24));
    const change = (from: string, to: string, trigger: string) => ({
      jamId: "jam1",
      slug: "spring-jam",
      from,
      to,
      trigger,
    });
    expect(jam.pullEvents()).toEqual([
      {
        context: "jams",
        name: "JamPhaseChanged",
        subject: "jam1",
        data: change("draft", "registration", "manual"),
        at: at(1),
      },
      {
        context: "jams",
        name: "JamPhaseChanged",
        subject: "jam1",
        data: change("registration", "running", "schedule"),
        at: at(24),
      },
      {
        context: "jams",
        name: "ThemeRevealed",
        subject: "jam1",
        data: { jamId: "jam1", slug: "spring-jam", theme: "Echoes" },
        at: at(24),
      },
    ]);
  });

  it("submissions close strictly after deadline + grace, judging ends at its instant (I1)", () => {
    const { jam } = runningJam();
    expect(jam.refresh(at(72, 30))).toEqual([]);
    expect(jam.refresh(at(72, 30).add({ nanoseconds: 1 })).map((t) => t.to)).toEqual([
      "submissions_closed",
    ]);
    expect(jam.pullEvents().at(-1)?.data).toMatchObject({
      to: "submissions_closed",
      trigger: "schedule",
    });
    jam.advance(org.id, "judging", at(80));
    jam.pullEvents();
    expect(jam.refresh(at(168))).toEqual([{ from: "judging", to: "results", at: at(168) }]);
    expect(jam.pullEvents()[0]?.data).toMatchObject({ trigger: "schedule", to: "results" });
  });

  it("knows the instant of its last transition and whether results are published", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    expect(jam.lastTransitionAt).toEqual(T0);
    expect(jam.isPublished).toBe(false);
    jam.advance(org.id, "registration", at(1));
    expect(jam.lastTransitionAt).toEqual(at(1));
    const { jam: judging } = judgingJam();
    expect(judging.isPublished).toBe(false);
    judging.refresh(at(168));
    expect(judging.isPublished).toBe(true);
  });

  it("defaults the AI policy to disclosed: a submission needs a declaration (I5)", () => {
    const jam = Jam.schedule("jam1", org.id, { ...input(), aiPolicy: undefined }, T0);
    expect(jam.state.aiPolicy).toBe("disclosed");
    jam.advance(org.id, "registration", at(1));
    const team = Team.form("t1", jam, ana, "Foxes", at(2));
    jam.refresh(at(25));
    expect(codeOf(() => Submission.submit("s", jam, team, "p1", content, undefined, at(30)))).toBe(
      "ai-declaration-required",
    );
  });

  it("a forbidden-AI jam accepts a declaration of no use without tools (I5)", () => {
    const { jam, team } = runningJam({ aiPolicy: "forbidden" });
    const sub = Submission.submit(
      "s",
      jam,
      team,
      "p1",
      content,
      { used: false, tools: [] },
      at(30),
    );
    expect(sub.usedAi).toBe(false);
    expect(
      codeOf(() =>
        Submission.submit("s", jam, team, "p1", content, { used: true, tools: [] }, at(30)),
      ),
    ).toBe("ai-policy-violation");
  });

  it("extensions are allowed in registration and record DeadlineExtended (CS4)", () => {
    const jam = registrationJam();
    jam.pullEvents();
    jam.extendDeadline(org.id, { hours: 1 }, "Holiday", at(2));
    expect(jam.pullEvents()).toEqual([
      {
        context: "jams",
        name: "DeadlineExtended",
        subject: "jam1",
        data: {
          jamId: "jam1",
          slug: "spring-jam",
          extendBy: { hours: 1 },
          reason: "Holiday",
          schedule: {
            startsAt: "2027-03-02T12:00:00Z",
            submissionDeadline: "2027-03-04T13:00:00Z",
            judgingEndsAt: "2027-03-08T13:00:00Z",
          },
        },
        at: at(2),
      },
    ]);
  });

  it("extension units point at /extendBy and refuse a judging jam (CS4)", () => {
    const { jam } = runningJam();
    expect(failure(() => jam.extendDeadline(org.id, { hours: 1.5 }, "Half", at(30)))).toEqual({
      code: "validation-failed",
      pointer: "/extendBy",
    });
    expect(failure(() => jam.extendDeadline(org.id, { minutes: 0 }, "Zero", at(30)))).toEqual({
      code: "validation-failed",
      pointer: "/extendBy",
    });
    const { jam: judging } = judgingJam();
    expect(codeOf(() => judging.extendDeadline(org.id, { hours: 1 }, "Late", at(81)))).toBe(
      "extension-not-allowed",
    );
  });

  it("participants weigh 1 whatever the judge weights (I6)", () => {
    const { ctx } = judgingJam();
    const b = Ballot.cast(ctx(ben), { fun: 3, art: 3 }, at(81));
    expect(b.state).toMatchObject({ weight: 1, raterRole: "participant" });
  });

  it("phase names are recognised", () => {
    expect(isPhase("running")).toBe(true);
    expect(isPhase("finished")).toBe(false);
  });
});

describe("Team rules (I3)", () => {
  it("records TeamFormed and the captain's MemberJoined", () => {
    const jam = registrationJam();
    const team = Team.form("t1", jam, ana, "Foxes", at(2));
    expect(team.pullEvents()).toEqual([
      {
        context: "teams",
        name: "TeamFormed",
        subject: "t1",
        data: { teamId: "t1", jamSlug: "spring-jam", name: "Foxes", captainId: "p1" },
        at: at(2),
      },
      {
        context: "teams",
        name: "MemberJoined",
        subject: "t1",
        data: { teamId: "t1", jamSlug: "spring-jam", participantId: "p1" },
        at: at(2),
      },
    ]);
  });

  it("the captain adds others; nobody else does; only participants join", () => {
    const jam = registrationJam();
    const team = Team.form("t1", jam, ana, "Foxes", at(2));
    expect(codeOf(() => team.join(jam, ben, cris, at(3)))).toBe("forbidden");
    expect(codeOf(() => team.join(jam, ana, judge, at(3)))).toBe("forbidden");
    team.join(jam, ana, ben, at(3));
    expect(team.isMember("p2")).toBe(true);
    expect(team.state.captainId).toBe("p1");
  });

  it("members change only while teams are open", () => {
    const { jam, team } = runningJam();
    team.join(jam, ben, ben, at(30));
    jam.refresh(at(80));
    expect(codeOf(() => team.join(jam, cris, cris, at(81)))).toBe("team-registration-closed");
    expect(codeOf(() => team.leave(jam, ben, "p2", at(81)))).toBe("team-registration-closed");
    expect(team.isMember("p2")).toBe(true);
  });

  it("leaving: the member themself or the captain; a stranger is refused", () => {
    const jam = registrationJam();
    const team = Team.form("t1", jam, ana, "Foxes", at(2));
    team.join(jam, ben, ben, at(3));
    team.join(jam, cris, cris, at(4));
    expect(codeOf(() => team.leave(jam, cris, "p2", at(5)))).toBe("forbidden");
    expect(codeOf(() => team.leave(jam, ana, "p9", at(5)))).toBe("not-found");
    team.pullEvents();
    team.leave(jam, ana, "p2", at(5));
    expect(team.state.captainId).toBe("p1");
    team.leave(jam, cris, "p3", at(6));
    expect(team.state.members.map((m) => m.participantId)).toEqual(["p1"]);
    expect(team.pullEvents()).toEqual([
      {
        context: "teams",
        name: "MemberLeft",
        subject: "t1",
        data: { teamId: "t1", jamSlug: "spring-jam", participantId: "p2" },
        at: at(5),
      },
      {
        context: "teams",
        name: "MemberLeft",
        subject: "t1",
        data: { teamId: "t1", jamSlug: "spring-jam", participantId: "p3" },
        at: at(6),
      },
    ]);
  });

  it("an emptied team has no captain; the next member to join becomes captain", () => {
    const jam = registrationJam();
    const team = Team.form("t1", jam, ana, "Foxes", at(2));
    team.leave(jam, ana, "p1", at(3));
    expect(team.state.captainId).toBeNull();
    team.join(jam, ben, ben, at(4));
    expect(team.state.captainId).toBe("p2");
  });

  it("a deleted participant is forgotten while running too, without events if not a member (CS5)", () => {
    const { jam, team } = runningJam();
    team.join(jam, ben, ben, at(30));
    team.forgetDeleted(jam, "p2", at(31));
    expect(team.isMember("p2")).toBe(false);
    expect(team.wasEverMember("p2")).toBe(false);
    team.join(jam, cris, cris, at(32));
    team.leave(jam, cris, "p3", at(33));
    team.pullEvents();
    team.forgetDeleted(jam, "p3", at(34));
    expect(team.wasEverMember("p3")).toBe(false);
    expect(team.pullEvents()).toEqual([]);
  });

  it("forgetting a deleted participant in registration removes the membership", () => {
    const jam = registrationJam();
    const team = Team.form("t1", jam, ana, "Foxes", at(2));
    team.join(jam, ben, ben, at(3));
    team.forgetDeleted(jam, "p2", at(4));
    expect(team.isMember("p2")).toBe(false);
  });
});

describe("Submission rules (I4, I5)", () => {
  it("without a declaration the submission declares no AI use, also after a revision", () => {
    const { jam, team } = runningJam();
    const sub = Submission.submit("s1", jam, team, "p1", content, undefined, at(30));
    expect(sub.state.aiDeclaration).toEqual({ used: false, tools: [] });
    sub.revise(jam, team, "p1", content, { used: true, tools: ["gen"] }, at(31));
    expect(sub.usedAi).toBe(true);
    sub.revise(jam, team, "p1", content, undefined, at(32));
    expect(sub.state.aiDeclaration).toEqual({ used: false, tools: [] });
  });

  it("records SubmissionCreated, SubmissionRevised and SubmissionLocked with the version", () => {
    const { jam, team } = runningJam();
    const sub = Submission.submit("s1", jam, team, "p1", content, undefined, at(30));
    sub.revise(jam, team, "p1", content, undefined, at(72, 10));
    sub.lock(at(72, 30));
    const version = (name: string, v: number, late: boolean, when: Temporal.Instant) => ({
      context: "submissions",
      name,
      subject: "s1",
      data: { submissionId: "s1", teamId: "t1", jamSlug: "spring-jam", version: v, late },
      at: when,
    });
    expect(sub.pullEvents()).toEqual([
      version("SubmissionCreated", 1, false, at(30)),
      version("SubmissionRevised", 2, true, at(72, 10)),
      {
        context: "submissions",
        name: "SubmissionLocked",
        subject: "s1",
        data: { submissionId: "s1", jamSlug: "spring-jam", version: 2 },
        at: at(72, 30),
      },
    ]);
  });
});

describe("Ballot rules (I6)", () => {
  it("scores are integers 1 to 5; a wrong one points at its criterion", () => {
    const { ctx } = judgingJam();
    expect(Ballot.cast(ctx(), { fun: 1, art: 5 }, at(81)).state.scores).toEqual({ fun: 1, art: 5 });
    for (const bad of [0, 6, 2.5]) {
      expect(failure(() => Ballot.cast(ctx(), { fun: 3, art: bad }, at(81)))).toEqual({
        code: "validation-failed",
        pointer: "/scores/art",
      });
    }
  });

  it("records RatingCast on cast and on replace, with replaced set accordingly", () => {
    const { ctx } = judgingJam();
    const b = Ballot.cast(ctx(), { fun: 5, art: 4 }, at(81));
    b.replace(ctx(), { fun: 2, art: 3 }, at(82));
    expect(b.state).toMatchObject({ scores: { fun: 2, art: 3 }, updatedAt: at(82) });
    const cast = (scores: object, replaced: boolean, when: Temporal.Instant) => ({
      context: "evaluation",
      name: "RatingCast",
      subject: "s1",
      data: {
        submissionId: "s1",
        jamSlug: "spring-jam",
        raterId: "j1",
        raterRole: "judge",
        weight: 2,
        scores,
        replaced,
      },
      at: when,
    });
    expect(b.pullEvents()).toEqual([
      cast({ fun: 5, art: 4 }, false, at(81)),
      cast({ fun: 2, art: 3 }, true, at(82)),
    ]);
  });

  it("a replacement is checked like a cast", () => {
    const { ctx } = judgingJam();
    const b = Ballot.cast(ctx(), { fun: 5, art: 4 }, at(81));
    expect(codeOf(() => b.replace(ctx(), { fun: 2 }, at(82)))).toBe("criteria-mismatch");
    expect(b.state.scores).toEqual({ fun: 5, art: 4 });
  });

  it("withdrawing needs the rating role and phase and records RatingWithdrawn", () => {
    const { jam, ctx } = judgingJam();
    const b = Ballot.cast(ctx(), { fun: 5, art: 4 }, at(81));
    b.pullEvents();
    expect(codeOf(() => assertCanWithdraw(jam, org))).toBe("forbidden");
    expect(codeOf(() => assertCanWithdraw(jam, judge))).toBe("no error");
    b.withdraw(jam, "conflict-declared", at(82));
    expect(b.pullEvents()).toEqual([
      {
        context: "evaluation",
        name: "RatingWithdrawn",
        subject: "s1",
        data: {
          submissionId: "s1",
          jamSlug: "spring-jam",
          raterId: "j1",
          reason: "conflict-declared",
        },
        at: at(82),
      },
    ]);
    jam.refresh(at(168));
    expect(codeOf(() => assertCanWithdraw(jam, judge))).toBe("rating-closed");
  });

  it("a rehydrated ballot keeps its state", () => {
    const { ctx } = judgingJam();
    const state = { ...Ballot.cast(ctx(), { fun: 5, art: 4 }, at(81)).state };
    expect(Ballot.rehydrate(state).state).toEqual(state);
  });

  it("conflicts are declared before results, once, with an optional reason", () => {
    const { jam } = runningJam();
    expect(declareConflict("c1", jam, judge, "s1", false, "my cousin", at(30))).toEqual({
      id: "c1",
      submissionId: "s1",
      raterId: "j1",
      reason: "my cousin",
      createdAt: at(30),
    });
    expect(declareConflict("c2", jam, judge, "s2", false, undefined, at(30))).toEqual({
      id: "c2",
      submissionId: "s2",
      raterId: "j1",
      createdAt: at(30),
    });
    const { jam: judging } = judgingJam();
    judging.refresh(at(168));
    expect(
      codeOf(() => declareConflict("c3", judging, judge, "s1", false, undefined, at(169))),
    ).toBe("rating-closed");
  });
});

describe("Result sheet rules (I7, I8)", () => {
  const rating = (fun: number) => ({ weight: 1, scores: { fun, art: fun } });

  it("ResultsPublished counts ranked and unranked entries and names the winner", () => {
    const { jam } = judgingJam();
    jam.refresh(at(168));
    const sheet = ResultSheet.publish(
      jam,
      [
        { id: "s1", teamId: "t1", teamName: "Foxes", createdAt: 1, ratings: [rating(5)] },
        {
          id: "s2",
          teamId: "t2",
          teamName: "Owls",
          createdAt: 2,
          ratings: [rating(4), rating(4), rating(4)],
        },
        { id: "s3", teamId: "t3", teamName: "Elks", createdAt: 3, ratings: [] },
      ],
      at(168).add({ milliseconds: 250 }),
    );
    expect(sheet.pullEvents()).toEqual([
      {
        context: "results",
        name: "ResultsPublished",
        subject: "jam1",
        data: {
          jamId: "jam1",
          slug: "spring-jam",
          publishedAt: "2027-03-08T12:00:00Z",
          rankedCount: 1,
          unrankedCount: 2,
          winnerSubmissionId: "s2",
        },
        at: at(168).add({ milliseconds: 250 }),
      },
    ]);
    expect(ResultSheet.rehydrate({ ...sheet.state }).state).toEqual(sheet.state);
  });

  it("without ranked entries there is no winner", () => {
    const { jam } = judgingJam();
    const sheet = ResultSheet.publish(jam, [], at(170));
    expect(sheet.pullEvents()[0]?.data).toMatchObject({
      rankedCount: 0,
      unrankedCount: 0,
      winnerSubmissionId: null,
    });
  });
});

describe("Scoring edges (I7, I8)", () => {
  const criteria = [{ key: "fun", weight: 1 }];
  const sub = (id: string, ratings: number) => ({
    id,
    teamId: `t-${id}`,
    teamName: id,
    createdAt: 1,
    ratings: Array.from({ length: ratings }, () => ({ weight: 1, scores: { fun: 4 } })),
  });

  it("the last tie-break is the submission id, ranked or not", () => {
    expect(
      computeResults(criteria, 2, [sub("b", 2), sub("a", 2), sub("d", 1), sub("c", 1)]).map(
        (e) => e.submissionId,
      ),
    ).toEqual(["a", "b", "c", "d"]);
  });

  it("with minRatings 0 an unrated submission is ranked with score 0, never NaN", () => {
    expect(computeResults(criteria, 0, [sub("a", 0)])[0]).toMatchObject({
      rank: 1,
      rawScore: 0,
      score: 0,
      weightedVotes: 0,
    });
  });

  it("an unrated ranked submission counts as 0 in the jam mean C and scores C", () => {
    // C = (4 + 0) / 2 = 2; a: (1*4 + 5*2) / 6; b: (0 + 5*2) / 5
    expect(
      computeResults(criteria, 0, [sub("a", 1), sub("b", 0)]).map((e) => [e.submissionId, e.score]),
    ).toEqual([
      ["a", 2.3333],
      ["b", 2],
    ]);
  });

  it("equal entries sort by id whatever the input order", () => {
    const orders = [
      ["a", "b", "c"],
      ["a", "c", "b"],
      ["b", "a", "c"],
      ["b", "c", "a"],
      ["c", "a", "b"],
      ["c", "b", "a"],
    ];
    for (const ids of orders) {
      for (const min of [1, 2]) {
        const ranked = computeResults(
          criteria,
          min,
          ids.map((id) => sub(id, 1)),
        );
        expect(ranked.map((e) => e.submissionId)).toEqual(["a", "b", "c"]);
      }
    }
  });
});

describe("Webhook subscription edges (CS3)", () => {
  const jam = Jam.schedule("jam1", "owner", input(), T0);
  const PHASE = "dev.katajam.jams.JamPhaseChanged.v1";
  const hook = (over: Partial<NewWebhook>): NewWebhook => ({
    url: "https://hooks.example.test/katajam",
    eventTypes: [PHASE],
    secret: "x".repeat(32),
    ...over,
  });
  const subscribe = (over: Partial<NewWebhook>) => () =>
    WebhookSubscription.subscribe("w1", jam, "owner", hook(over), T0);

  it("accepts a secret of exactly 128 characters", () => {
    expect(failure(subscribe({ secret: "x".repeat(128) }))).toBe("no error");
  });

  it("event types match the whole published-language pattern", () => {
    for (const t of [`x${PHASE}`, `${PHASE}x`]) {
      expect(failure(subscribe({ eventTypes: [t] }))).toEqual({
        code: "validation-failed",
        pointer: "/eventTypes/0",
      });
    }
  });
});
