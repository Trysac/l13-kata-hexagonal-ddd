// Aggregate rules without any adapter: phases (I1), theme (I2), teams (I3), submissions (I4, I5),
// ballots (I6) and the result sheet (I7, I8).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  assertClaimableHandle,
  claimHandle,
  deleteProfile,
  newUser,
  retype,
} from "#domain/identity/user.ts";
import { Jam, type NewJam } from "#domain/jams/jam.ts";
import { Team } from "#domain/teams/team.ts";
import { Submission } from "#domain/submissions/submission.ts";
import { Ballot, declareConflict } from "#domain/judging/ballot.ts";
import { ResultSheet } from "#domain/results/result-sheet.ts";
import { DomainError, NotFoundError } from "#domain/shared/domain.ts";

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
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as DomainError).code;
  }
  return "no error";
};
const org = newUser("o1", "olga", "organizer");
const ana = newUser("p1", "ana", "participant");
const ben = newUser("p2", "ben", "participant");
const judge = newUser("j1", "jude", "judge");
const content = {
  title: "Fox",
  description: "",
  buildUrl: "https://b.example.test",
  sourceUrl: "https://c.example.test",
};

function runningJam(over: Partial<NewJam> = {}) {
  const jam = Jam.schedule("jam1", org.id, input(over), T0);
  jam.advance(org.id, "registration", at(1));
  const team = Team.form("t1", jam, ana, "Foxes", at(2));
  jam.refresh(at(25));
  return { jam, team };
}

describe("Jam", () => {
  it("validates its schedule, zone and criteria", () => {
    expect(code(() => Jam.schedule("x", "o", input({ slug: "No Spaces" }), T0))).toBe(
      "validation-failed",
    );
    expect(code(() => Jam.schedule("x", "o", input({ timeZone: "Mars/Olympus" }), T0))).toBe(
      "validation-failed",
    );
    expect(
      code(() =>
        Jam.schedule(
          "x",
          "o",
          input({
            criteria: [
              { key: "a", name: "A", weight: 1 },
              { key: "a", name: "B", weight: 1 },
            ],
          }),
          T0,
        ),
      ),
    ).toBe("validation-failed");
    expect(
      code(() =>
        Jam.schedule(
          "x",
          "o",
          input({
            schedule: { startsAt: at(80), submissionDeadline: at(72), judgingEndsAt: at(168) },
          }),
          T0,
        ),
      ),
    ).toBe("validation-failed");
    expect(
      code(() =>
        Jam.schedule(
          "x",
          "o",
          input({
            schedule: { startsAt: at(24), submissionDeadline: at(72), judgingEndsAt: at(72, 20) },
          }),
          T0,
        ),
      ),
    ).toBe("validation-failed");
  });

  it("advances one phase at a time, only by its owner (I1)", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    expect(code(() => jam.advance(org.id, "running", at(1)))).toBe("invalid-phase-transition");
    expect(code(() => jam.advance("someone", "registration", at(1)))).toBe("forbidden");
    expect(jam.advance(org.id, "registration", at(1)).map((t) => t.to)).toEqual(["registration"]);
  });

  it("applies scheduled transitions in cascade at the scheduled instants (I1)", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    jam.advance(org.id, "registration", at(1));
    const ts = jam.refresh(at(500));
    expect(ts.map((t) => t.to)).toEqual(["running", "submissions_closed"]);
    expect(ts[1]!.at.toString()).toBe(at(72, 30).toString());
    expect(jam.pullEvents().map((e) => e.name)).toEqual([
      "JamScheduled",
      "JamPhaseChanged",
      "JamPhaseChanged",
      "ThemeRevealed",
      "JamPhaseChanged",
    ]);
  });

  it("never stamps a transition before the previous one (domain §9.1)", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    // manual registration after startsAt: the scheduled start follows at once, stamped at(30), not at(24)
    const ts = jam.advance(org.id, "registration", at(30));
    expect(ts.map((t) => [t.to, t.at.toString()])).toEqual([
      ["registration", at(30).toString()],
      ["running", at(30).toString()],
    ]);
  });

  it("hides the theme from everyone but the owner until running (I2)", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    expect(jam.themeFor(null)).toBeNull();
    expect(jam.themeFor(ana.id)).toBeNull();
    expect(jam.themeFor(org.id)).toBe("Echoes");
    jam.advance(org.id, "registration", at(1));
    jam.refresh(at(25));
    expect(jam.themeFor(null)).toBe("Echoes");
  });

  it("the theme is visible exactly from running on, for any viewer (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 400 }),
        fc.constantFrom(null, "p1", "o1"),
        (hours, viewer) => {
          const jam = Jam.schedule("jam1", org.id, input(), T0);
          jam.advance(org.id, "registration", at(0));
          jam.refresh(at(hours));
          const visible = jam.themeFor(viewer) !== null;
          expect(visible).toBe(viewer === "o1" || hours >= 24);
        },
      ),
    );
  });
});

describe("Team (I3)", () => {
  it("is formed by a participant during registration; caps its size", () => {
    const jam = Jam.schedule("jam1", org.id, input({ maxTeamSize: 2 }), T0);
    expect(code(() => Team.form("t", jam, ana, "Foxes", at(1)))).toBe("team-registration-closed");
    jam.advance(org.id, "registration", at(1));
    expect(code(() => Team.form("t", jam, judge, "Judges", at(1)))).toBe("forbidden");
    const team = Team.form("t", jam, ana, "Foxes", at(2));
    team.join(jam, ben, ben, at(3));
    const cris = newUser("p3", "cris", "participant");
    expect(code(() => team.join(jam, cris, cris, at(4)))).toBe("team-full");
  });

  it("passes captaincy on and remembers former members", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    jam.advance(org.id, "registration", at(1));
    const team = Team.form("t", jam, ana, "Foxes", at(2));
    team.join(jam, ben, ben, at(3));
    expect(code(() => team.leave(jam, ben, "p1", at(4)))).toBe("forbidden");
    team.leave(jam, ana, "p1", at(4));
    expect(team.state.captainId).toBe("p2");
    expect(team.wasEverMember("p1")).toBe(true);
    expect(team.isMember("p1")).toBe(false);
  });
});

describe("Submission (I4, I5)", () => {
  it("opens with running, is late inside the grace period and locks after it", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    jam.advance(org.id, "registration", at(1));
    const team = Team.form("t1", jam, ana, "Foxes", at(2));
    expect(code(() => Submission.submit("s", jam, team, "p1", content, undefined, at(3)))).toBe(
      "submissions-not-open",
    );
    jam.refresh(at(72));
    expect(Submission.submit("s", jam, team, "p1", content, undefined, at(72)).state.late).toBe(
      false,
    );
    const late = Submission.submit("s", jam, team, "p1", content, undefined, at(72, 30));
    expect(late.state.late).toBe(true);
    jam.refresh(at(72, 31));
    expect(code(() => late.revise(jam, team, "p1", content, undefined, at(72, 31)))).toBe(
      "submission-locked",
    );
  });

  it("enforces the AI policy and team membership", () => {
    expect(
      code(
        () =>
          runningJam({ aiPolicy: "disclosed" }) &&
          Submission.submit(
            "s",
            runningJam({ aiPolicy: "disclosed" }).jam,
            runningJam().team,
            "p1",
            content,
            undefined,
            at(30),
          ),
      ),
    ).toBe("ai-declaration-required");
    const f = runningJam({ aiPolicy: "forbidden" });
    expect(
      code(() =>
        Submission.submit(
          "s",
          f.jam,
          f.team,
          "p1",
          content,
          { used: false, tools: ["gen"] },
          at(30),
        ),
      ),
    ).toBe("ai-policy-violation");
    expect(
      code(() => Submission.submit("s", f.jam, f.team, "p2", content, undefined, at(30))),
    ).toBe("not-team-member");
    const sub = Submission.submit("s", f.jam, f.team, "p1", content, undefined, at(30));
    sub.revise(f.jam, f.team, "p1", { ...content, title: "Fox 2" }, undefined, at(31));
    expect(sub.state.revision).toBe(2);
  });
});

describe("Ballot (I6) and results (I7, I8)", () => {
  function judging() {
    const { jam, team } = runningJam();
    const sub = Submission.submit("s1", jam, team, "p1", content, undefined, at(30));
    jam.refresh(at(80));
    jam.advance(org.id, "judging", at(80));
    return { jam, team, sub };
  }

  it("rejects organizers, own team, conflicts, wrong criteria and closed phases", () => {
    const { jam, team, sub } = judging();
    const ctx = (rater = judge, conflicted = false) => ({
      jam,
      submission: sub,
      team,
      rater,
      conflicted,
    });
    expect(code(() => Ballot.cast(ctx(org), { fun: 5, art: 5 }, at(81)))).toBe("forbidden");
    expect(code(() => Ballot.cast(ctx(ana), { fun: 5, art: 5 }, at(81)))).toBe(
      "self-rating-forbidden",
    );
    expect(code(() => Ballot.cast(ctx(judge, true), { fun: 5, art: 5 }, at(81)))).toBe(
      "conflict-of-interest",
    );
    expect(code(() => Ballot.cast(ctx(), { fun: 5 }, at(81)))).toBe("criteria-mismatch");
    expect(code(() => Ballot.cast(ctx(), { fun: 6, art: 5 }, at(81)))).toBe("validation-failed");
    const b = Ballot.cast(ctx(), { fun: 5, art: 4 }, at(81));
    expect(b.state.weight).toBe(2);
    expect(code(() => declareConflict("c", jam, org, "s1", false, undefined, at(82)))).toBe(
      "forbidden",
    );
    expect(code(() => declareConflict("c", jam, judge, "s1", true, undefined, at(82)))).toBe(
      "conflict-already-declared",
    );
    jam.refresh(at(168));
    expect(code(() => b.replace(ctx(), { fun: 1, art: 1 }, at(169)))).toBe("rating-closed");
  });

  it("publishes a result sheet with ResultsPublished", () => {
    const { jam } = judging();
    const sheet = ResultSheet.publish(
      jam,
      [
        {
          id: "s1",
          teamId: "t1",
          teamName: "Foxes",
          createdAt: 1,
          ratings: [{ weight: 2, scores: { fun: 5, art: 4 } }],
        },
      ],
      at(170),
    );
    expect(sheet.state.entries[0]).toMatchObject({ ranked: false, ratingsCount: 1 });
    expect(sheet.pullEvents()[0]).toMatchObject({
      name: "ResultsPublished",
      data: { rankedCount: 0, unrankedCount: 1 },
    });
  });

  it("errors are DomainErrors with spec problem codes", () => {
    expect(new DomainError("team-full", "x")).toBeInstanceOf(Error);
  });
});

describe("AI usage criterion (CS1)", () => {
  const aiJam = { aiUsageCriterion: { enabled: true, weight: 3 } };

  it("appends ai-usage with its weight after the declared criteria when enabled", () => {
    const jam = Jam.schedule("x", "o", input(aiJam), T0);
    expect(jam.state.criteria).toEqual([
      { key: "fun", name: "Fun", weight: 2 },
      { key: "art", name: "Art", weight: 1 },
      { key: "ai-usage", name: "AI usage", weight: 3 },
    ]);
    expect(jam.state.aiUsageCriterion).toEqual({ enabled: true, weight: 3 });
    const off = Jam.schedule(
      "x",
      "o",
      input({ aiUsageCriterion: { enabled: false, weight: 3 } }),
      T0,
    );
    expect(off.state.criteria.map((c) => c.key)).toEqual(["fun", "art"]);
    expect(off.state.aiUsageCriterion).toEqual({ enabled: false, weight: 3 });
    expect(Jam.schedule("x", "o", input(), T0).state.aiUsageCriterion).toBeNull();
  });

  it("reserves the key ai-usage", () => {
    expect(
      code(() =>
        Jam.schedule(
          "x",
          "o",
          input({ criteria: [{ key: "ai-usage", name: "S", weight: 1 }] }),
          T0,
        ),
      ),
    ).toBe("reserved-criterion-key");
  });

  it("requires ai-usage for AI submissions and forbids it for the others", () => {
    const { jam, team } = runningJam(aiJam);
    const ben2 = Team.form("t2", jam, ben, "Owls", at(26));
    const aiSub = Submission.submit(
      "s1",
      jam,
      team,
      "p1",
      content,
      { used: true, tools: ["code assistant"] },
      at(30),
    );
    const plain = Submission.submit("s2", jam, ben2, "p2", content, undefined, at(30));
    jam.refresh(at(80));
    jam.advance(org.id, "judging", at(80));
    const ctx = (submission: Submission, t: Team) => ({
      jam,
      submission,
      team: t,
      rater: judge,
      conflicted: false,
    });
    expect(code(() => Ballot.cast(ctx(aiSub, team), { fun: 4, art: 4 }, at(81)))).toBe(
      "criteria-mismatch",
    );
    expect(
      Ballot.cast(ctx(aiSub, team), { fun: 4, art: 4, "ai-usage": 5 }, at(81)).state.scores,
    ).toEqual({ fun: 4, art: 4, "ai-usage": 5 });
    expect(
      code(() => Ballot.cast(ctx(plain, ben2), { fun: 4, art: 4, "ai-usage": 1 }, at(81))),
    ).toBe("criteria-mismatch");
    expect(Ballot.cast(ctx(plain, ben2), { fun: 4, art: 4 }, at(81)).state.scores).toEqual({
      fun: 4,
      art: 4,
    });
  });
});

describe("Judge types (CS2)", () => {
  const guest = newUser("j2", "gina", "judge", "guest");

  it("judges default to staff; other roles have no judge type and cannot take one", () => {
    expect(judge.judgeType).toBe("staff");
    expect(guest.judgeType).toBe("guest");
    expect(ana.judgeType).toBeNull();
    expect(code(() => newUser("p9", "pia", "participant", "guest"))).toBe("validation-failed");
    expect(code(() => claimHandle("olga", null, "organizer", "staff"))).toBe("validation-failed");
  });

  it("claiming a judge handle with another type retypes the judge", () => {
    expect(retype(judge, "guest")).toEqual({ ...judge, judgeType: "guest" });
    expect(retype(judge, "staff")).toBeNull();
    expect(retype(judge, undefined)).toBeNull();
  });

  it("jams weigh staff 2 and guests 3 by default; judgeWeight alone sets the staff weight", () => {
    expect(Jam.schedule("x", "o", input(), T0).state.judgeWeights).toEqual({ staff: 2, guest: 3 });
    expect(Jam.schedule("x", "o", input({ judgeWeight: 5 }), T0).state.judgeWeights).toEqual({
      staff: 5,
      guest: 3,
    });
    expect(
      Jam.schedule("x", "o", input({ judgeWeight: 5, judgeWeights: { staff: 1, guest: 4 } }), T0)
        .state.judgeWeights,
    ).toEqual({ staff: 1, guest: 4 });
  });

  it("a ballot weighs what the jam gives the rater's judge type at the time of rating", () => {
    const { jam, team } = runningJam({ judgeWeights: { staff: 1, guest: 4 } });
    const sub = Submission.submit("s1", jam, team, "p1", content, undefined, at(30));
    jam.refresh(at(80));
    jam.advance(org.id, "judging", at(80));
    const ctx = (rater: typeof judge) => ({
      jam,
      submission: sub,
      team,
      rater,
      conflicted: false,
    });
    const scores = { fun: 4, art: 4 };
    expect(Ballot.cast(ctx(guest), scores, at(81)).state.weight).toBe(4);
    const staffBallot = Ballot.cast(ctx(judge), scores, at(81));
    expect(staffBallot.state.weight).toBe(1);
    expect(Ballot.cast(ctx(ben), scores, at(81)).state.weight).toBe(1);
    staffBallot.replace(ctx(retype(judge, "guest")!), scores, at(82));
    expect(staffBallot.state.weight).toBe(4);
  });
});

describe("Deadline extension (CS4)", () => {
  const iso = (j: Jam) => j.scheduleView();
  const extended = (j: Jam) => j.pullEvents().filter((e) => e.name === "DeadlineExtended");

  it("moves the deadline and judging by exact hours and minutes; startsAt stays", () => {
    const { jam } = runningJam();
    jam.pullEvents();
    jam.extendDeadline(org.id, { hours: 2, minutes: 15 }, "Build server outage", at(70));
    expect(iso(jam)).toEqual({
      startsAt: "2027-03-02T12:00:00Z",
      submissionDeadline: "2027-03-04T14:15:00Z",
      judgingEndsAt: "2027-03-08T14:15:00Z",
    });
    expect(jam.state.extensions).toEqual([
      { extendBy: { hours: 2, minutes: 15 }, reason: "Build server outage", at: at(70) },
    ]);
    const [event, ...rest] = extended(jam);
    expect(rest).toEqual([]);
    expect(event!.subject).toBe("jam1");
    expect(event!.at).toEqual(at(70));
    expect(event!.data).toEqual({
      jamId: "jam1",
      slug: "spring-jam",
      extendBy: { hours: 2, minutes: 15 },
      reason: "Build server outage",
      schedule: iso(jam),
    });
  });

  it("gives teams the time back: the old deadline plus grace is now on time", () => {
    const { jam } = runningJam({ graceMinutes: 30 });
    jam.extendDeadline(org.id, { hours: 2 }, "Outage", at(70));
    expect(jam.refresh(at(72, 31))).toEqual([]);
    expect(jam.submissionLateness(at(72, 31))).toBe(false);
  });

  it("keeps the wall clock across the DST start: +1 day is 23 h in America/New_York", () => {
    const jam = Jam.schedule(
      "jam-ny",
      org.id,
      input({
        timeZone: "America/New_York",
        schedule: {
          startsAt: Temporal.Instant.from("2027-03-12T23:00:00Z"),
          submissionDeadline: Temporal.Instant.from("2027-03-13T18:00:00-05:00"),
          judgingEndsAt: Temporal.Instant.from("2027-03-18T12:00:00-04:00"),
        },
      }),
      T0,
    );
    jam.extendDeadline(org.id, { days: 1 }, "Regional holiday", T0);
    expect(iso(jam)).toEqual({
      startsAt: "2027-03-12T23:00:00Z",
      submissionDeadline: "2027-03-14T22:00:00Z",
      judgingEndsAt: "2027-03-19T16:00:00Z",
    });
    // days first in the zone, then the exact duration
    jam.extendDeadline(org.id, { days: 1, hours: 1, minutes: 30 }, "Second extension", T0);
    expect(iso(jam).submissionDeadline).toBe("2027-03-15T23:30:00Z");
    expect(jam.state.extensions.map((e) => e.reason)).toEqual([
      "Regional holiday",
      "Second extension",
    ]);
  });

  it("is allowed in draft, registration and running; refused once submissions close", () => {
    const draft = Jam.schedule("d", org.id, input(), T0);
    draft.extendDeadline(org.id, { minutes: 5 }, "Draft", T0);
    expect(iso(draft).submissionDeadline).toBe("2027-03-04T12:05:00Z");
    const { jam } = runningJam({ graceMinutes: 30 });
    jam.refresh(at(72, 31));
    expect(jam.phase).toBe("submissions_closed");
    const before = iso(jam);
    expect(code(() => jam.extendDeadline(org.id, { hours: 1 }, "Too late", at(72, 31)))).toBe(
      "extension-not-allowed",
    );
    expect(iso(jam)).toEqual(before);
    expect(jam.state.extensions).toEqual([]);
  });

  it("is owner-only and needs a unit above zero", () => {
    const { jam } = runningJam();
    expect(code(() => jam.extendDeadline("o2", { hours: 1 }, "Not my jam", at(30)))).toBe(
      "forbidden",
    );
    expect(code(() => jam.extendDeadline(org.id, {}, "Nothing", at(30)))).toBe("validation-failed");
    expect(
      code(() => jam.extendDeadline(org.id, { days: 0, minutes: 0 }, "Nothing either", at(30))),
    ).toBe("validation-failed");
    expect(code(() => jam.extendDeadline(org.id, { hours: -1, days: 1 }, "Negative", at(30)))).toBe(
      "validation-failed",
    );
    expect(jam.state.extensions).toEqual([]);
  });

  it("exact durations shift both later instants equally and keep the phase order (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 720 }),
        fc.integer({ min: 0, max: 1440 }),
        fc.constantFrom("UTC", "America/New_York", "Europe/Madrid", "Australia/Lord_Howe"),
        (hours, minutes, timeZone) => {
          fc.pre(hours + minutes > 0);
          const jam = Jam.schedule("p", org.id, input({ timeZone }), T0);
          const old = jam.state.schedule;
          jam.extendDeadline(org.id, { hours, minutes }, "Property", T0);
          const s = jam.state.schedule;
          const moved = (a: Temporal.Instant, b: Temporal.Instant) =>
            b.since(a).total({ unit: "minutes" });
          expect(s.startsAt).toEqual(old.startsAt);
          expect(moved(old.submissionDeadline, s.submissionDeadline)).toBe(hours * 60 + minutes);
          expect(moved(old.judgingEndsAt, s.judgingEndsAt)).toBe(hours * 60 + minutes);
          expect(Temporal.Instant.compare(s.startsAt, s.submissionDeadline)).toBe(-1);
          expect(Temporal.Instant.compare(s.submissionDeadline, s.judgingEndsAt)).toBe(-1);
        },
      ),
    );
  });

  it("days keep the local time of day in the jam zone, whatever the DST rules (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: 364 }),
        fc.constantFrom("America/New_York", "Europe/Madrid", "Australia/Sydney", "Asia/Tokyo"),
        (days, dayOfYear, timeZone) => {
          // noon is never inside a DST gap or overlap in these zones
          const local = Temporal.PlainDate.from("2027-01-01")
            .add({ days: dayOfYear })
            .toZonedDateTime({ timeZone, plainTime: "12:00" });
          const deadline = local.toInstant();
          const jam = Jam.schedule(
            "p",
            org.id,
            input({
              timeZone,
              schedule: {
                startsAt: deadline.subtract({ hours: 24 }),
                submissionDeadline: deadline,
                judgingEndsAt: deadline.add({ hours: 96 }),
              },
            }),
            T0,
          );
          jam.extendDeadline(org.id, { days }, "Property", T0);
          const shifted = jam.state.schedule.submissionDeadline.toZonedDateTimeISO(timeZone);
          expect(shifted.toPlainTime().toString()).toBe("12:00:00");
          expect(shifted.toPlainDate().equals(local.toPlainDate().add({ days }))).toBe(true);
        },
      ),
    );
  });
});

describe("Participant deletion (CS5, I9)", () => {
  const digest = "0123abcd".repeat(8);

  it("only the user themself deletes the profile; organizers cannot", () => {
    expect(code(() => deleteProfile(ben, ana, digest, at(1)))).toBe("forbidden");
    expect(code(() => deleteProfile(org, org, digest, at(1)))).toBe("forbidden");
    expect(deleteProfile(judge, judge, digest, at(1)).user.deleted).toBe(true);
  });

  it("pseudonymizes the handle and records ParticipantDeleted", () => {
    const { user, event } = deleteProfile(ana, ana, digest, at(1));
    expect(user).toEqual({
      id: "p1",
      handle: "deleted-0123abcd",
      role: "participant",
      judgeType: null,
      deleted: true,
    });
    expect(event).toEqual({
      context: "teams",
      name: "ParticipantDeleted",
      subject: "p1",
      data: { participantId: "p1", pseudonym: "deleted-0123abcd" },
      at: at(1),
    });
  });

  it("reserves the deleted- prefix for pseudonyms", () => {
    expect(code(() => newUser("x", "deleted-1a2b3c4d", "participant"))).toBe("validation-failed");
  });

  it("a deleted member leaves and is forgotten while teams are open; captaincy passes on", () => {
    const jam = Jam.schedule("jam1", org.id, input(), T0);
    jam.advance(org.id, "registration", at(1));
    const team = Team.form("t", jam, ana, "Foxes", at(2));
    team.join(jam, ben, ben, at(3));
    team.pullEvents();
    team.forgetDeleted(jam, "p1", at(4));
    expect(team.state.members.map((m) => m.participantId)).toEqual(["p2"]);
    expect(team.state.captainId).toBe("p2");
    expect(team.wasEverMember("p1")).toBe(false);
    expect(team.pullEvents().map((e) => [e.name, e.data.participantId])).toEqual([
      ["MemberLeft", "p1"],
    ]);
  });

  it("in later phases the membership stays (it shows the pseudonym)", () => {
    const { jam, team } = runningJam();
    jam.refresh(at(80));
    jam.advance(org.id, "judging", at(80));
    team.pullEvents();
    team.forgetDeleted(jam, "p1", at(81));
    expect(team.isMember("p1")).toBe(true);
    expect(team.state.captainId).toBe("p1");
    expect(team.pullEvents()).toEqual([]);
  });
});

describe("review fixes 2026-11-21", () => {
  it("code-B1: a pseudonym is refused even when its deleted holder is found", () => {
    const { user } = deleteProfile(ana, ana, "c5b3e039".repeat(8), at(1));
    for (const role of ["participant", "judge"] as const)
      expect(code(() => claimHandle(user.handle, user, role))).toBe("validation-failed");
  });

  it("code-B1: a claimable handle matches the pattern and is no pseudonym", () => {
    expect(() => assertClaimableHandle("ana")).not.toThrow();
    for (const handle of ["deleted-c5b3e039", "Bad Handle", "ab"]) {
      const e = (() => {
        try {
          assertClaimableHandle(handle);
        } catch (err) {
          return err as DomainError;
        }
        return null;
      })();
      expect(e?.code).toBe("validation-failed");
      expect(e?.pointer).toBe("/handle");
    }
  });

  it("sec-M2: handle-taken does not echo the handle", () => {
    try {
      claimHandle(ana.handle, ana, "judge");
      expect.unreachable();
    } catch (e) {
      expect((e as DomainError).code).toBe("handle-taken");
      expect((e as DomainError).message).not.toContain(ana.handle);
    }
  });

  it("arch-m5: only the participant or the captain may add a member (Team)", () => {
    const { team } = runningJam();
    expect(() => team.assertMayAdd(ana.id, ben.id)).not.toThrow(); // the captain
    expect(() => team.assertMayAdd(ben.id, ben.id)).not.toThrow(); // the participant
    expect(code(() => team.assertMayAdd(ben.id, "p3"))).toBe("forbidden");
  });

  it("arch-m5: only team members may change the submission (Submission)", () => {
    const { team } = runningJam();
    expect(() => Submission.assertMayChange(team, ana.id)).not.toThrow();
    expect(code(() => Submission.assertMayChange(team, ben.id))).toBe("not-team-member");
  });

  it("code-n3: a not-found error names what was not found", () => {
    const e = new NotFoundError("rating");
    expect(e).toBeInstanceOf(DomainError);
    expect(e.code).toBe("not-found");
    expect(e.subject).toBe("rating");
    expect(e.message).toBe("rating not found");
  });
});
