// Contract suite of the driven ports (L13 sheet §5): the same assertions run against every adapter
// (memory and SQL on PGlite here; SQL on PostgreSQL in the Docker phase).
import { describe, expect, it } from "vitest";
import { deleteProfile, newUser } from "#domain/identity/user.ts";
import { Jam, type NewJam } from "#domain/jams/jam.ts";
import { Team } from "#domain/teams/team.ts";
import { Submission } from "#domain/submissions/submission.ts";
import { Ballot } from "#domain/judging/ballot.ts";
import { ResultSheet } from "#domain/results/result-sheet.ts";
import { WebhookSubscription } from "#domain/notifications/webhook-subscription.ts";
import { DomainError } from "#domain/shared/domain.ts";
import type { DeliveryLog, EventLog, Repositories, UnitOfWork } from "#application/ports.ts";

export type Store = UnitOfWork & EventLog & DeliveryLog;

/** Every stored row or object of the adapter as text, to prove what is really kept (CS5). */
export type Dump = (store: Store) => Promise<string>;

const T0 = Temporal.Instant.from("2027-03-01T12:00:00Z");
const at = (h: number) => T0.add({ hours: h });
const newJam = (slug: string): NewJam => ({
  slug,
  title: "Contract jam",
  theme: "Echoes",
  timeZone: "UTC",
  aiPolicy: "allowed",
  criteria: [
    { key: "fun", name: "Fun", weight: 2 },
    { key: "art", name: "Art", weight: 1 },
  ],
  schedule: { startsAt: at(24), submissionDeadline: at(72), judgingEndsAt: at(168) },
});

export interface ContractOptions {
  /** The adapter runs units in parallel (PostgreSQL); the others queue them. */
  parallelUnits?: boolean;
}

const RIVALS = 8;

export function portContract(
  name: string,
  make: () => Promise<Store>,
  dump: Dump,
  options: ContractOptions = {},
): void {
  describe(`ports contract — ${name}`, () => {
    it("users: add, find by id and by handle", async () => {
      const s = await make();
      await s.run({}, (r) => r.users.add(newUser("u1", "ana", "participant")));
      await s.run({}, async (r) => {
        expect(await r.users.byId("u1")).toEqual({
          id: "u1",
          handle: "ana",
          role: "participant",
          judgeType: null,
          deleted: false,
        });
        expect((await r.users.byHandle("ana"))?.id).toBe("u1");
        expect(await r.users.byHandle("nobody")).toBeNull();
      });
    });

    it("users: judge types round trip and can be updated (CS2)", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("j1", "gina", "judge", "guest"));
        await r.users.add(newUser("j2", "sam", "judge"));
      });
      await s.run({}, async (r) => {
        expect((await r.users.byHandle("gina"))?.judgeType).toBe("guest");
        expect((await r.users.byId("j2"))?.judgeType).toBe("staff");
        await r.users.update({ ...(await r.users.byId("j2"))!, judgeType: "guest" });
      });
      await s.run({}, async (r) => {
        expect((await r.users.byIds(["j1", "j2"])).map((u) => u.judgeType)).toEqual([
          "guest",
          "guest",
        ]);
      });
    });

    it("jams: round trip of the judge weights (CS2)", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        await r.jams.save(
          Jam.schedule(
            "j-w",
            "o1",
            { ...newJam("jam-w"), judgeWeights: { staff: 1, guest: 4 } },
            T0,
          ),
        );
        await r.jams.save(Jam.schedule("j-d", "o1", newJam("jam-d"), T0));
      });
      await s.run({}, async (r) => {
        expect((await r.jams.bySlug("jam-w"))!.state.judgeWeights).toEqual({ staff: 1, guest: 4 });
        expect((await r.jams.byId("j-d")).state.judgeWeights).toEqual({ staff: 2, guest: 3 });
      });
    });

    it("jams: an extended schedule and its extensions round trip (CS4)", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        await r.jams.save(Jam.schedule("j-x", "o1", newJam("jam-x"), T0));
      });
      await s.run({}, async (r) => {
        const jam = (await r.jams.bySlug("jam-x"))!;
        expect(jam.state.extensions).toEqual([]);
        jam.extendDeadline("o1", { days: 1 }, "Holiday", at(1));
        jam.extendDeadline("o1", { hours: 2, minutes: 30 }, "Outage", at(2));
        await r.jams.save(jam);
      });
      await s.run({}, async (r) => {
        const jam = await r.jams.byId("j-x");
        expect(jam.scheduleView()).toEqual({
          startsAt: "2027-03-02T12:00:00Z",
          submissionDeadline: "2027-03-05T14:30:00Z",
          judgingEndsAt: "2027-03-09T14:30:00Z",
        });
        expect(jam.state.extensions).toEqual([
          { extendBy: { days: 1 }, reason: "Holiday", at: at(1) },
          { extendBy: { hours: 2, minutes: 30 }, reason: "Outage", at: at(2) },
        ]);
      });
    });

    it("jams: round trip of the AI usage criterion (CS1)", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        await r.jams.save(
          Jam.schedule(
            "j-on",
            "o1",
            { ...newJam("jam-on"), aiUsageCriterion: { enabled: true, weight: 3 } },
            T0,
          ),
        );
        await r.jams.save(
          Jam.schedule(
            "j-off",
            "o1",
            { ...newJam("jam-off"), aiUsageCriterion: { enabled: false, weight: 4 } },
            T0,
          ),
        );
        await r.jams.save(Jam.schedule("j-none", "o1", newJam("jam-none"), T0));
      });
      await s.run({}, async (r) => {
        const on = (await r.jams.bySlug("jam-on"))!;
        expect(on.state.aiUsageCriterion).toEqual({ enabled: true, weight: 3 });
        expect(on.state.criteria.map((c) => [c.key, c.weight])).toEqual([
          ["fun", 2],
          ["art", 1],
          ["ai-usage", 3],
        ]);
        expect((await r.jams.bySlug("jam-off"))!.state.aiUsageCriterion).toEqual({
          enabled: false,
          weight: 4,
        });
        expect((await r.jams.bySlug("jam-none"))!.state.aiUsageCriterion).toBeNull();
      });
    });

    it("users and teams: batch reads skip unknown ids and accept an empty list", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        await r.users.add(newUser("u1", "ana", "participant"));
        await r.users.add(newUser("u2", "ben", "participant"));
        const j = Jam.schedule("j1", "o1", newJam("jam-b"), T0);
        j.advance("o1", "registration", at(1));
        await r.jams.save(j);
        await r.teams.save(Team.form("t1", j, newUser("u1", "ana", "participant"), "Foxes", at(2)));
        await r.teams.save(Team.form("t2", j, newUser("u2", "ben", "participant"), "Owls", at(2)));
      });
      await s.run({}, async (r) => {
        const users = await r.users.byIds(["u2", "nobody", "u1"]);
        expect(users.map((u) => u.handle).sort()).toEqual(["ana", "ben"]);
        expect(await r.users.byIds([])).toEqual([]);
        const teams = await r.teams.byIds(["t2", "t1", "missing"]);
        expect(teams.map((t) => t.state.name).sort()).toEqual(["Foxes", "Owls"]);
        expect(teams.find((t) => t.id === "t1")!.state.members.map((m) => m.participantId)).toEqual(
          ["u1"],
        );
        expect(await r.teams.byIds([])).toEqual([]);
      });
    });

    it("jams: round trip, version check, newest-first pages and outbox events", async () => {
      const s = await make();
      await s.run(
        { traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" },
        async (r) => {
          await r.users.add(newUser("o1", "olga", "organizer"));
          for (const slug of ["jam-a", "jam-b", "jam-c"])
            await r.jams.save(Jam.schedule(`id-${slug}`, "o1", newJam(slug), T0));
        },
      );
      await s.run({}, async (r) => {
        const jam = (await r.jams.bySlug("jam-b"))!;
        expect(jam.state.criteria.map((c) => c.key)).toEqual(["fun", "art"]);
        expect(Temporal.Instant.compare(jam.state.schedule.startsAt, at(24))).toBe(0);
        expect((await r.jams.byId("id-jam-c")).slug).toBe("jam-c");
        const p1 = await r.jams.page(null, 2);
        expect(p1.items.map((j) => j.slug)).toEqual(["jam-c", "jam-b"]);
        const p2 = await r.jams.page(p1.lastKey, 2);
        expect(p2.items.map((j) => j.slug)).toEqual(["jam-a"]);
        expect(p2.lastKey).toBeNull();
        // one key per item; paging after the first key continues with the second item
        expect(p1.keys).toHaveLength(2);
        expect(p1.keys[1]).toBe(p1.lastKey);
        expect((await r.jams.page(p1.keys[0]!, 1)).items.map((j) => j.slug)).toEqual(["jam-b"]);
      });
      // two units load the same jam; the second save loses
      const stale = await s.run({}, async (r) => (await r.jams.bySlug("jam-a"))!);
      await s.run({}, async (r) => {
        const fresh = (await r.jams.bySlug("jam-a"))!;
        fresh.advance("o1", "registration", at(1));
        await r.jams.save(fresh);
      });
      stale.advance("o1", "registration", at(1));
      await expect(s.run({}, (r) => r.jams.save(stale))).rejects.toMatchObject({
        code: "concurrent-modification",
      });
      const events = await s.after(0);
      expect(events.map((e) => e.event.type)).toEqual([
        "dev.katajam.jams.JamScheduled.v1",
        "dev.katajam.jams.JamScheduled.v1",
        "dev.katajam.jams.JamScheduled.v1",
        "dev.katajam.jams.JamPhaseChanged.v1",
      ]);
      expect(events[0]!.event.traceparent).toBe(
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      );
      expect(events.map((e) => e.seq)).toEqual([...events.map((e) => e.seq)].sort((a, b) => a - b));
    });

    it("a failing unit of work leaves no trace, events included", async () => {
      const s = await make();
      await expect(
        s.run({}, async (r) => {
          await r.users.add(newUser("o1", "olga", "organizer"));
          await r.jams.save(Jam.schedule("j1", "o1", newJam("jam-x"), T0));
          throw new DomainError("forbidden", "abort");
        }),
      ).rejects.toBeInstanceOf(DomainError);
      await s.run({}, async (r) => {
        expect(await r.users.byId("o1")).toBeNull();
        expect(await r.jams.bySlug("jam-x")).toBeNull();
      });
      expect(await s.after(0)).toEqual([]);
    });

    it("teams: memberships, one active team per jam, case-insensitive names, former members", async () => {
      const s = await make();
      const jam = await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        for (const [id, h] of [
          ["p1", "ana"],
          ["p2", "ben"],
          ["p3", "cris"],
        ])
          await r.users.add(newUser(id!, h!, "participant"));
        const j = Jam.schedule("j1", "o1", newJam("jam-t"), T0);
        j.advance("o1", "registration", at(1));
        await r.jams.save(j);
        return j;
      });
      const ana = newUser("p1", "ana", "participant");
      const ben = newUser("p2", "ben", "participant");
      await s.run({}, async (r) => {
        const team = Team.form("t1", jam, ana, "Pixel Foxes", at(2));
        team.join(jam, ben, ben, at(3));
        await r.teams.save(team);
      });
      await s.run({}, async (r) => {
        expect(await r.teams.activeTeamOf("j1", "p2")).toBe("t1");
        expect(await r.teams.nameTaken("j1", "pixel foxes")).toBe(true);
        const team = (await r.teams.byId("t1"))!;
        expect(team.state.members.map((m) => m.participantId)).toEqual(["p1", "p2"]);
        team.leave(jam, ana, "p1", at(4));
        await r.teams.save(team);
      });
      await s.run({}, async (r) => {
        const team = (await r.teams.byId("t1"))!;
        expect(team.state.captainId).toBe("p2");
        expect(team.isMember("p1")).toBe(false);
        expect(team.wasEverMember("p1")).toBe(true);
        expect(await r.teams.activeTeamOf("j1", "p1")).toBeNull();
      });
    });

    it("submissions, ballots, conflicts and an immutable result sheet", async () => {
      const s = await make();
      const ana = newUser("p1", "ana", "participant");
      const judge = newUser("j9", "jude", "judge");
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        await r.users.add(ana);
        await r.users.add(judge);
        const jam = Jam.schedule("j1", "o1", newJam("jam-s"), T0);
        jam.advance("o1", "registration", at(1));
        jam.refresh(at(25));
        await r.jams.save(jam);
        const team = Team.form("t1", jam, ana, "Pixel Foxes", at(2));
        await r.teams.save(team);
        const sub = Submission.submit(
          "s1",
          jam,
          team,
          "p1",
          {
            title: "Fox",
            description: "",
            buildUrl: "https://b.example.test",
            sourceUrl: "https://c.example.test",
          },
          undefined,
          at(30),
        );
        await r.submissions.save(sub);
        sub.revise(
          jam,
          team,
          "p1",
          {
            title: "Fox 2",
            description: "d",
            buildUrl: "https://b.example.test",
            sourceUrl: "https://c.example.test",
          },
          { used: true, tools: ["x"] },
          at(31),
        );
        await r.submissions.save(sub);
      });
      await s.run({}, async (r) => {
        const sub = (await r.submissions.byTeam("t1"))!;
        expect(sub.state.revision).toBe(2);
        expect(sub.state.aiDeclaration).toEqual({ used: true, tools: ["x"] });
        expect((await r.submissions.ofJam("j1")).map((x) => x.id)).toEqual(["s1"]);
        expect((await r.submissions.page("j1", null, 1)).lastKey).toBeNull();
        const jam = (await r.jams.byId("j1"))!;
        jam.refresh(at(100));
        jam.advance("o1", "judging", at(100));
        await r.jams.save(jam);
        const team = (await r.teams.byId("t1"))!;
        const ctx = { jam, submission: sub, team, rater: judge, conflicted: false };
        const ballot = Ballot.cast(ctx, { fun: 5, art: 4 }, at(101));
        await r.ballots.save(ballot);
        ballot.replace(ctx, { fun: 3, art: 3 }, at(102));
        await r.ballots.save(ballot);
      });
      await s.run({}, async (r) => {
        const b = (await r.ballots.get("s1", "j9"))!;
        expect(b.state.scores).toEqual({ fun: 3, art: 3 });
        expect(b.state.weight).toBe(2);
        expect(await r.ballots.ofJam("j1")).toHaveLength(1);
        expect(await r.ballots.countsOfJam("j1")).toEqual(new Map([["s1", 1]]));
        expect(await r.ballots.countsOfJam("j2")).toEqual(new Map());
        await r.conflicts.add({ id: "c1", submissionId: "s1", raterId: "j9", createdAt: at(103) });
        expect(await r.conflicts.exists("s1", "j9")).toBe(true);
        await r.ballots.remove(b);
        expect(await r.ballots.get("s1", "j9")).toBeNull();
        const jam = (await r.jams.byId("j1"))!;
        await r.results.save(ResultSheet.publish(jam, [], at(104)));
      });
      await s.run({}, async (r) => {
        const sheet = (await r.results.get("j1"))!;
        expect(Temporal.Instant.compare(sheet.state.publishedAt, at(104))).toBe(0);
        const jam = (await r.jams.byId("j1"))!;
        await expect(r.results.save(ResultSheet.publish(jam, [], at(105)))).rejects.toMatchObject({
          code: "concurrent-modification",
        });
      });
    });

    describe("units racing for one unique key: one wins, the others get concurrent-modification", () => {
      const judge = newUser("j9", "jude", "judge");
      const rival = (i: number) => newUser(`p${i}`, `player-${i}`, "participant");
      const content = {
        title: "Fox",
        description: "",
        buildUrl: "https://b.example.test",
        sourceUrl: "https://c.example.test",
      };
      /** A jam in judging, one team with a submission, and a second jam open to teams. */
      const seed = (s: Store) =>
        s.run({}, async (r) => {
          await r.users.add(newUser("o1", "olga", "organizer"));
          await r.users.add(judge);
          for (let i = 0; i < RIVALS; i++) await r.users.add(rival(i));
          const open = Jam.schedule("j2", "o1", newJam("jam-open"), T0);
          open.advance("o1", "registration", at(1));
          await r.jams.save(open);
          const running = Jam.schedule("j3", "o1", newJam("jam-running"), T0);
          running.advance("o1", "registration", at(1));
          const late = Team.form("t3", running, rival(0), "Owls", at(2));
          running.refresh(at(25));
          await r.jams.save(running);
          await r.teams.save(late);
          const jam = Jam.schedule("j1", "o1", newJam("jam-judging"), T0);
          jam.advance("o1", "registration", at(1));
          const team = Team.form("t1", jam, rival(0), "Foxes", at(2));
          jam.refresh(at(25));
          const sub = Submission.submit("s1", jam, team, "p0", content, undefined, at(30));
          jam.refresh(at(100));
          jam.advance("o1", "judging", at(100));
          await r.jams.save(jam);
          await r.teams.save(team);
          await r.submissions.save(sub);
        });
      /** Key, events the winner stores (a new team is formed and joined), and the write every rival attempts. */
      const races: [string, number, (r: Repositories, i: number) => Promise<void>][] = [
        ["users: handle", 0, (r, i) => r.users.add(newUser(`x${i}`, "same", "participant"))],
        ["jams: slug", 1, (r, i) => r.jams.save(Jam.schedule(`x${i}`, "o1", newJam("same"), T0))],
        [
          "teams: name in a jam, whatever its case",
          2,
          async (r, i) => {
            const jam = await r.jams.byId("j2");
            await r.teams.save(Team.form(`x${i}`, jam, rival(i), i % 2 ? "SAME" : "same", at(2)));
          },
        ],
        [
          "teams: active membership of a participant in a jam",
          2,
          async (r, i) => {
            const jam = await r.jams.byId("j2");
            await r.teams.save(Team.form(`x${i}`, jam, rival(0), `Team ${i}`, at(2)));
          },
        ],
        [
          "submissions: team",
          1,
          async (r, i) => {
            const jam = await r.jams.byId("j3");
            const team = (await r.teams.byId("t3"))!;
            await r.submissions.save(
              Submission.submit(`x${i}`, jam, team, "p0", content, undefined, at(30)),
            );
          },
        ],
        [
          "ballots: submission and rater",
          1,
          async (r) => {
            const rc = {
              jam: await r.jams.byId("j1"),
              submission: (await r.submissions.byId("s1"))!,
              team: (await r.teams.byId("t1"))!,
              rater: judge,
              conflicted: false,
            };
            await r.ballots.save(Ballot.cast(rc, { fun: 5, art: 4 }, at(101)));
          },
        ],
        [
          "conflicts: submission and rater",
          0,
          (r, i) =>
            r.conflicts.add({
              id: `x${i}`,
              submissionId: "s1",
              raterId: "j9",
              createdAt: at(101),
            }),
        ],
        [
          "results: jam",
          1,
          async (r) => r.results.save(ResultSheet.publish(await r.jams.byId("j1"), [], at(170))),
        ],
      ];
      it.each(races)("%s", { timeout: 30_000 }, async (_key, events, work) => {
        const s = await make();
        await seed(s);
        const before = (await s.after(0)).length;
        let begun = 0;
        let open: () => void = () => undefined;
        const allBegun = new Promise<void>((resolve) => (open = resolve));
        const outcomes = await Promise.allSettled(
          Array.from({ length: RIVALS }, (_, i) =>
            s.run({}, async (r) => {
              await r.users.byId("o1");
              begun += 1;
              if (begun === RIVALS) open();
              // every transaction is open before the first write
              if (options.parallelUnits) await allBegun;
              await work(r, i);
            }),
          ),
        );
        const lost = outcomes.flatMap((o) =>
          o.status === "rejected" ? [o.reason as unknown] : [],
        );
        expect(lost).toHaveLength(RIVALS - 1);
        for (const reason of lost)
          expect(reason).toMatchObject({ code: "concurrent-modification" });
        // the losers left nothing in the outbox
        expect((await s.after(0)).length - before).toBe(events);
      });
    });

    it("teams, submissions and ballots: a stale save loses (concurrent-modification)", async () => {
      const s = await make();
      const ana = newUser("p1", "ana", "participant");
      const ben = newUser("p2", "ben", "participant");
      const cris = newUser("p3", "cris", "participant");
      const judge = newUser("j9", "jude", "judge");
      const content = (title: string) => ({
        title,
        description: "",
        buildUrl: "https://b.example.test",
        sourceUrl: "https://c.example.test",
      });
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        for (const u of [ana, ben, cris, judge]) await r.users.add(u);
        const jam = Jam.schedule("j1", "o1", newJam("jam-v"), T0);
        jam.advance("o1", "registration", at(1));
        await r.jams.save(jam);
        await r.teams.save(Team.form("t1", jam, ana, "Foxes", at(2)));
      });
      const conflict = { code: "concurrent-modification" };

      // teams: two units load the same team; the second save loses
      const staleTeam = await s.run({}, async (r) => (await r.teams.byId("t1"))!);
      await s.run({}, async (r) => {
        const team = (await r.teams.byId("t1"))!;
        team.join(await r.jams.byId("j1"), ben, ben, at(3));
        await r.teams.save(team);
      });
      const jamNow = await s.run({}, (r) => r.jams.byId("j1"));
      staleTeam.join(jamNow, cris, cris, at(3));
      await expect(s.run({}, (r) => r.teams.save(staleTeam))).rejects.toMatchObject(conflict);

      // submissions
      await s.run({}, async (r) => {
        const jam = await r.jams.byId("j1");
        jam.refresh(at(25));
        await r.jams.save(jam);
        const team = (await r.teams.byId("t1"))!;
        await r.submissions.save(
          Submission.submit("s1", jam, team, "p1", content("Fox"), undefined, at(30)),
        );
      });
      const staleSub = await s.run({}, async (r) => (await r.submissions.byId("s1"))!);
      const [running, team] = await s.run(
        {},
        async (r) => [await r.jams.byId("j1"), (await r.teams.byId("t1"))!] as const,
      );
      await s.run({}, async (r) => {
        const sub = (await r.submissions.byId("s1"))!;
        sub.revise(running, team, "p1", content("Fox 2"), undefined, at(31));
        await r.submissions.save(sub);
      });
      staleSub.revise(running, team, "p2", content("Fox stale"), undefined, at(32));
      await expect(s.run({}, (r) => r.submissions.save(staleSub))).rejects.toMatchObject(conflict);
      expect((await s.run({}, (r) => r.submissions.byId("s1")))!.state.title).toBe("Fox 2");

      // ballots
      await s.run({}, async (r) => {
        const jam = await r.jams.byId("j1");
        jam.refresh(at(100));
        jam.advance("o1", "judging", at(100));
        await r.jams.save(jam);
        const sub = (await r.submissions.byId("s1"))!;
        const rc = { jam, submission: sub, team, rater: judge, conflicted: false };
        await r.ballots.save(Ballot.cast(rc, { fun: 5, art: 4 }, at(101)));
      });
      const staleBallot = await s.run({}, async (r) => (await r.ballots.get("s1", "j9"))!);
      const rc = await s.run({}, async (r) => ({
        jam: await r.jams.byId("j1"),
        submission: (await r.submissions.byId("s1"))!,
        team: (await r.teams.byId("t1"))!,
        rater: judge,
        conflicted: false,
      }));
      await s.run({}, async (r) => {
        const ballot = (await r.ballots.get("s1", "j9"))!;
        ballot.replace(rc, { fun: 3, art: 3 }, at(102));
        await r.ballots.save(ballot);
      });
      staleBallot.replace(rc, { fun: 1, art: 1 }, at(103));
      await expect(s.run({}, (r) => r.ballots.save(staleBallot))).rejects.toMatchObject(conflict);
      expect((await s.run({}, (r) => r.ballots.get("s1", "j9")))!.state.scores).toEqual({
        fun: 3,
        art: 3,
      });
    });

    it("webhooks: subscriptions of a jam round trip with their secret, oldest first (CS3)", async () => {
      const s = await make();
      const secret = "whsec-katajam-test-vector-000000000000";
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        const jam = Jam.schedule("j1", "o1", newJam("jam-h"), T0);
        const other = Jam.schedule("j2", "o1", newJam("jam-x"), T0);
        await r.jams.save(jam);
        await r.jams.save(other);
        const types = ["dev.katajam.jams.JamPhaseChanged.v1"];
        const hook = (id: string, j: Jam, url: string) =>
          WebhookSubscription.subscribe(id, j, "o1", { url, eventTypes: types, secret }, at(1));
        await r.webhooks.add(hook("w1", jam, "https://a.example.test/1"));
        await r.webhooks.add(hook("w2", other, "https://b.example.test/2"));
        await r.webhooks.add(hook("w3", jam, "https://c.example.test/3"));
      });
      await s.run({}, async (r) => {
        const hooks = await r.webhooks.ofJam("jam-h");
        expect(hooks.map((w) => w.id)).toEqual(["w1", "w3"]);
        expect(hooks[0]!.state).toEqual({
          id: "w1",
          jamId: "j1",
          jamSlug: "jam-h",
          url: "https://a.example.test/1",
          eventTypes: ["dev.katajam.jams.JamPhaseChanged.v1"],
          secret,
          createdAt: at(1),
        });
        expect(await r.webhooks.ofJam("nobody")).toEqual([]);
      });
    });

    it("users: a deleted participant is pseudonymized and forgotten by open teams (CS5, I9)", async () => {
      const s = await make();
      const ana = newUser("p1", "erased-ana", "participant");
      const ben = newUser("p2", "ben", "participant");
      const digest = "9f86d081".repeat(8);
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        await r.users.add(ana);
        await r.users.add(ben);
        const open = Jam.schedule("j1", "o1", newJam("jam-open"), T0);
        open.advance("o1", "registration", at(1));
        await r.jams.save(open);
        const closed = Jam.schedule("j2", "o1", newJam("jam-closed"), T0);
        closed.advance("o1", "registration", at(1));
        const kept = Team.form("t2", closed, ana, "Owls", at(2));
        closed.refresh(at(80));
        closed.advance("o1", "judging", at(80));
        await r.jams.save(closed);
        await r.teams.save(kept);
        const team = Team.form("t1", open, ana, "Foxes", at(2));
        team.join(open, ben, ben, at(3));
        await r.teams.save(team);
      });
      expect((await dump(s)).includes("erased-ana")).toBe(true);
      await s.run({}, async (r) => {
        const { user, event } = deleteProfile(ana, ana, digest, at(81));
        const teams = await r.teams.ofParticipant("p1");
        expect(teams.map((t) => t.id)).toEqual(["t2", "t1"]);
        for (const team of teams) {
          team.forgetDeleted(await r.jams.byId(team.state.jamId), "p1", at(81));
          await r.teams.save(team);
        }
        await r.users.erase(user, event);
      });
      await s.run({}, async (r) => {
        expect(await r.users.byId("p1")).toEqual({
          id: "p1",
          handle: "deleted-9f86d081",
          role: "participant",
          judgeType: null,
          deleted: true,
        });
        expect(await r.users.byHandle("erased-ana")).toBeNull();
        expect((await r.teams.ofParticipant("p1")).map((t) => t.id)).toEqual(["t2"]);
        const open = (await r.teams.byId("t1"))!;
        expect(open.state.members.map((m) => m.participantId)).toEqual(["p2"]);
        expect(open.state.captainId).toBe("p2");
        expect(open.wasEverMember("p1")).toBe(false);
        expect((await r.teams.byId("t2"))!.isMember("p1")).toBe(true);
      });
      const types = (await s.after(0)).map((e) => e.event.type);
      expect(types.slice(-2)).toEqual([
        "dev.katajam.teams.MemberLeft.v1",
        "dev.katajam.teams.ParticipantDeleted.v1",
      ]);
      // the original handle is gone from every stored row (users, memberships, outbox ...)
      expect((await dump(s)).includes("erased-ana")).toBe(false);
    });

    it("event log: undispatched events are handed over once, in order", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        await r.jams.save(Jam.schedule("j1", "o1", newJam("jam-e"), T0));
      });
      const pending = await s.undispatched();
      expect(pending).toHaveLength(1);
      await s.markDispatched(pending[0]!.seq);
      expect(await s.undispatched()).toEqual([]);
      expect(await s.after(0)).toHaveLength(1);
    });

    it("event log: only dispatched events old enough are removed, a batch at a time", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        for (const n of [1, 2, 3])
          await r.jams.save(Jam.schedule(`j${n}`, "o1", newJam(`jam-${n}`), T0));
      });
      await s.markDispatched(...(await s.undispatched(2)).map((e) => e.seq));
      expect(await s.prune(3600, 10)).toBe(0);
      expect(await s.prune(0, 1)).toBe(1);
      expect(await s.prune(0, 10)).toBe(1);
      expect(await s.after(0)).toHaveLength(1);
      expect(await s.undispatched()).toHaveLength(1);
    });

    it("deliveries: saved with the mark, read by webhook until recorded, then removed", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        const jam = Jam.schedule("j1", "o1", newJam("jam-d"), T0);
        await r.jams.save(jam);
        for (const id of ["w1", "w2"])
          await r.webhooks.add(
            WebhookSubscription.subscribe(
              id,
              jam,
              "o1",
              {
                url: "https://hooks.example.test/d",
                eventTypes: ["dev.katajam.jams.JamPhaseChanged.v1"],
                secret: "whsec-katajam-test-vector-000000000000",
              },
              T0,
            ),
          );
      });
      const events = await s.undispatched();
      const delivery = (webhookId: string, body: string) => ({
        webhookId,
        url: "u",
        headers: { a: "b" },
        body,
        at: "t",
      });
      await s.settle(
        events.map((e) => e.seq),
        [delivery("w1", "1"), delivery("w1", "2"), delivery("w2", "3")],
      );
      expect(await s.undispatched()).toEqual([]);
      const soon = new Date(Date.now() + 1000);
      expect(await s.receivers(soon)).toEqual(["w1", "w2"]);
      const [first] = await s.due("w1", soon, 1);
      expect(first).toMatchObject({ body: "1", headers: { a: "b" }, attempts: 0 });
      const later = new Date(Date.now() + 3_600_000);
      await s.record(first!.seq, { status: "pending", attempts: 1, nextAttemptAt: later });
      expect((await s.due("w1", soon, 10)).map((d) => d.body)).toEqual(["2"]);
      for (const d of [...(await s.due("w1", soon, 10)), ...(await s.due("w2", soon, 10))])
        await s.record(d.seq, { status: "delivered", attempts: 1, nextAttemptAt: soon });
      expect(await s.pruneDeliveries(3600, 10)).toBe(0);
      expect(await s.pruneDeliveries(0, 1)).toBe(1);
      expect(await s.pruneDeliveries(0, 10)).toBe(1);
      expect((await s.due("w1", later, 10)).map((d) => d.body)).toEqual(["1"]);
    });

    it("event log: a limited read takes the oldest, and several events are marked at once", async () => {
      const s = await make();
      await s.run({}, async (r) => {
        await r.users.add(newUser("o1", "olga", "organizer"));
        for (const n of [1, 2, 3])
          await r.jams.save(Jam.schedule(`j${n}`, "o1", newJam(`jam-${n}`), T0));
      });
      const two = await s.undispatched(2);
      expect(two).toHaveLength(2);
      await s.markDispatched(...two.map((e) => e.seq));
      const rest = await s.undispatched(2);
      expect(rest).toHaveLength(1);
      expect(rest[0]!.seq).toBeGreaterThan(two[1]!.seq);
    });
  });
}
