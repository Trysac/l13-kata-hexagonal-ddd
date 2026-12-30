// Use cases (driving side). Each runs in one unit of work: load aggregates, let them decide, save
// them (their events go to the outbox in the same transaction). Authorization is checked here so
// every primary adapter shares it.
import {
  claimHandle,
  deleteProfile,
  newUser,
  retype,
  type JudgeType,
  type Role,
  type User,
} from "#domain/identity/user.ts";
import { Jam, type ExtendBy, type NewJam, type Transition } from "#domain/jams/jam.ts";
import type { Phase } from "#domain/jams/phase.ts";
import { Team } from "#domain/teams/team.ts";
import {
  Submission,
  type AiDisclosure,
  type SubmissionContent,
} from "#domain/submissions/submission.ts";
import {
  assertCanWithdraw,
  Ballot,
  declareConflict as newConflict,
  type Scores,
} from "#domain/judging/ballot.ts";
import { ResultSheet } from "#domain/results/result-sheet.ts";
import { WebhookSubscription } from "#domain/notifications/webhook-subscription.ts";
import { DomainError, NotFoundError } from "#domain/shared/domain.ts";
import { authorize } from "./authorization.ts";
import type {
  Clock,
  Hasher,
  IdGenerator,
  Repositories,
  SecretGenerator,
  UnitContext,
  UnitOfWork,
} from "./ports.ts";
import { instant, jamView, ratingView, submissionView, teamView } from "./views.ts";

export interface Dependencies {
  uow: UnitOfWork;
  clock: Clock;
  ids: IdGenerator;
  secrets: SecretGenerator;
  hasher: Hasher;
  /** Presentation helper for the deterministic cover (spec domain §5). */
  cover(title: string): string | null;
}

export interface WebhookInput {
  url: string;
  eventTypes: string[];
  secret?: string;
}

/** Where and how one event must be delivered (CS3); the notifier adapter signs and sends it. */
export interface WebhookTarget {
  webhookId: string;
  url: string;
  secret: string;
}

export interface SubmissionInput extends Omit<SubmissionContent, "description"> {
  description?: string;
  aiDeclaration?: AiDisclosure;
}

/** Units a query may need while other requests apply the same scheduled transition. */
const QUERY_ATTEMPTS = 5;

const notFound = (what: string) => new NotFoundError(what);

export function createUseCases(d: Dependencies) {
  const { uow, clock, ids } = d;

  /**
   * Runs a unit again when it loses an optimistic race. For reads (reading a jam applies the
   * transitions due now, so two reads can compete for one) and for casting a rating, a PUT that
   * creates or replaces (domain.md §6): the loser finds the vote stored and replaces it. Other
   * commands are not repeated: their caller gets the 409 and decides on the state it can now read.
   */
  async function retrying<T>(ctx: UnitContext, work: (r: Repositories) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await uow.run(ctx, work);
      } catch (e) {
        const lost = e instanceof DomainError && e.code === "concurrent-modification";
        if (!lost || attempt === QUERY_ATTEMPTS) throw e;
      }
    }
  }

  /** Loads a jam, applies the scheduled transitions due now and their consequences (I1, I4, I8). */
  async function loadJam(r: Repositories, jam: Jam | null): Promise<Jam> {
    if (!jam) throw notFound("jam");
    const transitions = jam.refresh(clock.now());
    if (transitions.length) await settle(r, jam, transitions);
    return jam;
  }

  /** Saves a jam after transitions and applies what each transition implies for other aggregates. */
  async function settle(r: Repositories, jam: Jam, transitions: Transition[]): Promise<void> {
    await r.jams.save(jam);
    for (const t of transitions) {
      if (t.from === "running") {
        for (const sub of await r.submissions.ofJam(jam.id)) {
          sub.lock(t.at);
          await r.submissions.save(sub);
        }
      }
      if (t.to === "results") await publishResults(r, jam, t.at);
    }
  }

  /**
   * The jam a rating command decides on. The due transitions are applied first; then the jam is held
   * and read again, so it cannot close between this read and the commit. A transition that came due
   * in between is applied to the copy only: it refuses the command, and the next read stores it.
   */
  async function jamForRating(r: Repositories, jamId: string): Promise<Jam> {
    await loadJam(r, await r.jams.byId(jamId));
    await r.jams.hold(jamId);
    const jam = await r.jams.byId(jamId);
    jam.refresh(clock.now());
    return jam;
  }

  async function publishResults(r: Repositories, jam: Jam, at: Temporal.Instant): Promise<void> {
    const ballots = await r.ballots.ofJam(jam.id);
    const subs = await r.submissions.ofJam(jam.id);
    const scoring = [];
    const teams = new Map(
      (await r.teams.byIds([...new Set(subs.map((s) => s.state.teamId))])).map((t) => [t.id, t]),
    );
    for (const sub of subs) {
      scoring.push({
        id: sub.id,
        teamId: sub.state.teamId,
        teamName: teams.get(sub.state.teamId)!.state.name,
        createdAt: sub.state.createdAt.epochMilliseconds,
        ratings: ballots
          .filter((b) => b.submissionId === sub.id)
          .map((b) => ({ weight: b.weight, scores: { ...b.scores } })),
      });
    }
    await r.results.save(ResultSheet.publish(jam, scoring, at));
  }

  async function requireUser(r: Repositories, id: string): Promise<User> {
    const u = await r.users.byId(id);
    if (!u) throw notFound("participant");
    return u;
  }

  /** Handles of the members of the given teams, in one batch read. */
  async function handles(r: Repositories, ...teams: Team[]): Promise<Map<string, string>> {
    const ids = [...new Set(teams.flatMap((t) => t.state.members.map((m) => m.participantId)))];
    return new Map((await r.users.byIds(ids)).map((u) => [u.id, u.handle]));
  }

  /** Submission views of one jam with their team names, teams read in one batch. */
  async function subViews(r: Repositories, subs: Submission[], jam: Jam) {
    const teams = new Map(
      (await r.teams.byIds([...new Set(subs.map((s) => s.state.teamId))])).map((t) => [t.id, t]),
    );
    return subs.map((sub) =>
      submissionView(sub, jam, teams.get(sub.state.teamId)!.state.name, d.cover),
    );
  }

  async function subView(r: Repositories, sub: Submission, jam: Jam) {
    const team = await r.teams.byId(sub.state.teamId);
    return submissionView(sub, jam, team!.state.name, d.cover);
  }

  return {
    async demoUser(
      ctx: UnitContext,
      role: Role,
      handle: string,
      judgeType?: JudgeType,
    ): Promise<User> {
      return retrying(ctx, async (r) => {
        const existing = await r.users.byHandle(handle);
        // refuses a pseudonym even when the lookup found its deleted holder (code review B1)
        claimHandle(handle, existing, role, judgeType);
        if (existing) {
          const retyped = retype(existing, judgeType);
          if (retyped) await r.users.update(retyped);
          return retyped ?? existing;
        }
        const user = newUser(ids.next("usr"), handle, role, judgeType);
        await r.users.add(user);
        return user;
      });
    },

    /** The user behind a token; a deleted profile no longer authenticates (CS5). */
    async findUser(id: string): Promise<User | null> {
      const u = await uow.run({}, (r) => r.users.byId(id));
      return u && !u.deleted ? u : null;
    },

    async participant(id: string) {
      return uow.run({}, async (r) => {
        const u = await requireUser(r, id);
        return {
          id: u.id,
          handle: u.handle,
          role: u.role,
          judgeType: u.judgeType,
          deleted: u.deleted,
        };
      });
    },

    /** CS5, I9: pseudonymize the profile; ratings stay (anonymous), published results never change. */
    async deleteParticipant(ctx: UnitContext, actor: User, id: string) {
      return uow.run(ctx, async (r) => {
        const target = await r.users.byId(id);
        if (!target || target.deleted) throw notFound("participant");
        authorize(actor, "participant.delete");
        const now = clock.now();
        const { user, event } = deleteProfile(actor, target, d.hasher.sha256Hex(id), now);
        for (const team of await r.teams.ofParticipant(id)) {
          team.forgetDeleted(await loadJam(r, await r.jams.byId(team.state.jamId)), id, now);
          await r.teams.save(team);
        }
        // MemberLeft events first, then ParticipantDeleted (domain.md §9.1)
        await r.users.erase(user, event);
      });
    },

    // ---------------------------------------------------------------- jams
    async createJam(ctx: UnitContext, actor: User, input: NewJam) {
      authorize(actor, "jam.create");
      return uow.run(ctx, async (r) => {
        if (await r.jams.bySlug(input.slug))
          throw new DomainError("slug-taken", `slug ${input.slug} is taken`);
        const jam = Jam.schedule(ids.next("jam"), actor.id, input, clock.now());
        await r.jams.save(jam);
        return jamView(jam, actor.id);
      });
    },

    async getJam(ctx: UnitContext, viewer: User | null, slug: string) {
      return retrying(ctx, async (r) =>
        jamView(await loadJam(r, await r.jams.bySlug(slug)), viewer?.id ?? null),
      );
    },

    async listJams(ctx: UnitContext, viewer: User | null, afterKey: string | null, limit: number) {
      return retrying(ctx, async (r) => {
        const page = await r.jams.page(afterKey, limit);
        const items = [];
        for (const jam of page.items)
          items.push(jamView(await loadJam(r, jam), viewer?.id ?? null));
        return { items, lastKey: page.lastKey, keys: page.keys };
      });
    },

    async transition(ctx: UnitContext, actor: User, slug: string, to: Phase) {
      authorize(actor, "jam.transition");
      return uow.run(ctx, async (r) => {
        const jam = await loadJam(r, await r.jams.bySlug(slug));
        await settle(r, jam, jam.advance(actor.id, to, clock.now()));
        return jamView(jam, actor.id);
      });
    },

    /** CS4 */
    async extendDeadline(
      ctx: UnitContext,
      actor: User,
      slug: string,
      extendBy: ExtendBy,
      reason: string,
    ) {
      authorize(actor, "jam.extend");
      return uow.run(ctx, async (r) => {
        const jam = await loadJam(r, await r.jams.bySlug(slug));
        jam.extendDeadline(actor.id, extendBy, reason, clock.now());
        await r.jams.save(jam);
        return jamView(jam, actor.id);
      });
    },

    // ---------------------------------------------------------------- teams (I3)
    async formTeam(ctx: UnitContext, actor: User, slug: string, name: string) {
      authorize(actor, "team.form");
      return uow.run(ctx, async (r) => {
        const jam = await loadJam(r, await r.jams.bySlug(slug));
        jam.assertTeamsOpen();
        if (await r.teams.activeTeamOf(jam.id, actor.id))
          throw new DomainError(
            "already-in-team",
            "the participant already belongs to a team in this jam",
          );
        if (await r.teams.nameTaken(jam.id, name))
          throw new DomainError("team-name-taken", `team name ${name} is taken`);
        const team = Team.form(ids.next("team"), jam, actor, name, clock.now());
        await r.teams.save(team);
        return teamView(team, await handles(r, team));
      });
    },

    async getTeam(ctx: UnitContext, id: string) {
      return uow.run(ctx, async (r) => {
        const team = await r.teams.byId(id);
        if (!team) throw notFound("team");
        return teamView(team, await handles(r, team));
      });
    },

    async addMember(ctx: UnitContext, actor: User, teamId: string, participantId: string) {
      authorize(actor, "team.join");
      return uow.run(ctx, async (r) => {
        const team = await r.teams.byId(teamId);
        if (!team) throw notFound("team");
        const jam = await loadJam(r, await r.jams.byId(team.state.jamId));
        team.assertMayAdd(actor.id, participantId);
        const participant = await requireUser(r, participantId);
        if (participant.role === "participant") {
          jam.assertTeamsOpen();
          if (await r.teams.activeTeamOf(jam.id, participantId))
            throw new DomainError(
              "already-in-team",
              "the participant already belongs to a team in this jam",
            );
        }
        team.join(jam, actor, participant, clock.now());
        await r.teams.save(team);
        return teamView(team, await handles(r, team));
      });
    },

    async removeMember(ctx: UnitContext, actor: User, teamId: string, participantId: string) {
      authorize(actor, "team.leave");
      return uow.run(ctx, async (r) => {
        const team = await r.teams.byId(teamId);
        if (!team) throw notFound("team");
        const jam = await loadJam(r, await r.jams.byId(team.state.jamId));
        team.leave(jam, actor, participantId, clock.now());
        await r.teams.save(team);
      });
    },

    // ---------------------------------------------------------------- submissions (I4, I5)
    async putSubmission(
      ctx: UnitContext,
      actor: User,
      slug: string,
      teamId: string,
      input: SubmissionInput,
    ) {
      return uow.run(ctx, async (r) => {
        const jam = await loadJam(r, await r.jams.bySlug(slug));
        const team = await r.teams.byId(teamId);
        if (!team || team.state.jamId !== jam.id) throw notFound("team");
        Submission.assertMayChange(team, actor.id);
        authorize(actor, "submission.put");
        const content = {
          title: input.title,
          description: input.description ?? "",
          buildUrl: input.buildUrl,
          sourceUrl: input.sourceUrl,
        };
        const existing = await r.submissions.byTeam(teamId);
        const now = clock.now();
        const sub =
          existing ??
          Submission.submit(
            ids.next("sub"),
            jam,
            team,
            actor.id,
            content,
            input.aiDeclaration,
            now,
          );
        if (existing) existing.revise(jam, team, actor.id, content, input.aiDeclaration, now);
        await r.submissions.save(sub);
        return { created: !existing, submission: await subView(r, sub, jam) };
      });
    },

    async getSubmission(ctx: UnitContext, id: string) {
      return retrying(ctx, async (r) => {
        const sub = await r.submissions.byId(id);
        if (!sub) throw notFound("submission");
        return subView(r, sub, await loadJam(r, await r.jams.byId(sub.state.jamId)));
      });
    },

    /** Submission with its team and member handles in one unit (the "submission detail" screen). */
    async submissionDetail(ctx: UnitContext, id: string) {
      return retrying(ctx, async (r) => {
        const sub = await r.submissions.byId(id);
        if (!sub) return null;
        const jam = await loadJam(r, await r.jams.byId(sub.state.jamId));
        const team = (await r.teams.byId(sub.state.teamId))!;
        return {
          submission: submissionView(sub, jam, team.state.name, d.cover),
          team: teamView(team, await handles(r, team)),
        };
      });
    },

    /** Teams by id with member handles, two batch reads whatever the count (GraphQL loader). */
    async teamsByIds(ctx: UnitContext, ids: readonly string[]) {
      return uow.run(ctx, async (r) => {
        const teams = await r.teams.byIds(ids);
        const names = await handles(r, ...teams);
        return teams.map((t) => teamView(t, names));
      });
    },

    async listSubmissions(ctx: UnitContext, slug: string, afterKey: string | null, limit: number) {
      return retrying(ctx, async (r) => {
        const jam = await loadJam(r, await r.jams.bySlug(slug));
        const page = await r.submissions.page(jam.id, afterKey, limit);
        return {
          items: await subViews(r, page.items, jam),
          lastKey: page.lastKey,
          keys: page.keys,
        };
      });
    },

    // ---------------------------------------------------------------- evaluation (I6)
    async castRating(ctx: UnitContext, actor: User, submissionId: string, scores: Scores) {
      return retrying(ctx, async (r) => {
        await r.ballots.takeTurn(submissionId, actor.id);
        const submission = await r.submissions.byId(submissionId);
        if (!submission) throw notFound("submission");
        const jam = await jamForRating(r, submission.state.jamId);
        authorize(actor, "rating.cast");
        const team = (await r.teams.byId(submission.state.teamId))!;
        const rc = {
          jam,
          submission,
          team,
          rater: actor,
          conflicted: await r.conflicts.exists(submissionId, actor.id),
        };
        const existing = await r.ballots.get(submissionId, actor.id);
        const now = clock.now();
        const ballot = existing ?? Ballot.cast(rc, scores, now);
        if (existing) existing.replace(rc, scores, now);
        await r.ballots.save(ballot);
        return { created: !existing, rating: ratingView(ballot.state) };
      });
    },

    async getRating(ctx: UnitContext, actor: User, submissionId: string) {
      authorize(actor, "rating.read");
      return uow.run(ctx, async (r) => {
        if (!(await r.submissions.byId(submissionId))) throw notFound("submission");
        const ballot = await r.ballots.get(submissionId, actor.id);
        if (!ballot) throw notFound("rating");
        return ratingView(ballot.state);
      });
    },

    async withdrawRating(ctx: UnitContext, actor: User, submissionId: string) {
      return uow.run(ctx, async (r) => {
        await r.ballots.takeTurn(submissionId, actor.id);
        const submission = await r.submissions.byId(submissionId);
        if (!submission) throw notFound("submission");
        const jam = await jamForRating(r, submission.state.jamId);
        assertCanWithdraw(jam, actor);
        authorize(actor, "rating.withdraw");
        const ballot = await r.ballots.get(submissionId, actor.id);
        if (!ballot) throw notFound("rating");
        ballot.withdraw(jam, "withdrawn", clock.now());
        await r.ballots.remove(ballot);
      });
    },

    async declareConflict(
      ctx: UnitContext,
      actor: User,
      submissionId: string,
      reason: string | undefined,
    ) {
      authorize(actor, "conflict.declare");
      return uow.run(ctx, async (r) => {
        await r.ballots.takeTurn(submissionId, actor.id);
        const submission = await r.submissions.byId(submissionId);
        if (!submission) throw notFound("submission");
        const jam = await jamForRating(r, submission.state.jamId);
        const now = clock.now();
        const conflict = newConflict(
          ids.next("coi"),
          jam,
          actor,
          submissionId,
          await r.conflicts.exists(submissionId, actor.id),
          reason,
          now,
        );
        await r.conflicts.add(conflict);
        const ballot = await r.ballots.get(submissionId, actor.id);
        if (ballot) {
          ballot.withdraw(jam, "conflict-declared", now);
          await r.ballots.remove(ballot);
        }
        return {
          id: conflict.id,
          submissionId,
          raterId: actor.id,
          ...(conflict.reason ? { reason: conflict.reason } : {}),
          createdAt: instant(now),
        };
      });
    },

    // ---------------------------------------------------------------- notifications (CS3)
    async subscribeWebhook(ctx: UnitContext, actor: User, slug: string, input: WebhookInput) {
      authorize(actor, "webhook.subscribe");
      return uow.run(ctx, async (r) => {
        const jam = await loadJam(r, await r.jams.bySlug(slug));
        const sub = WebhookSubscription.subscribe(
          ids.next("whk"),
          jam,
          actor.id,
          {
            url: input.url,
            eventTypes: input.eventTypes,
            secret: input.secret ?? d.secrets.generate(),
          },
          clock.now(),
        );
        await r.webhooks.add(sub);
        const s = sub.state;
        // the secret is shown only in this response
        return {
          id: s.id,
          jamSlug: s.jamSlug,
          url: s.url,
          eventTypes: [...s.eventTypes],
          secret: s.secret,
          createdAt: instant(s.createdAt),
        };
      });
    },

    /** The subscriptions that want this published event: same jam, listed type. */
    async webhookTargets(event: Record<string, unknown>): Promise<WebhookTarget[]> {
      return (await this.webhookTargetsOf([event]))[0]!;
    },

    /** The targets of each event, reading the webhooks of each jam once. */
    async webhookTargetsOf(events: Record<string, unknown>[]): Promise<WebhookTarget[][]> {
      const slugs = events.map((event) => {
        const data = (event.data ?? {}) as Record<string, unknown>;
        const slug = data.slug ?? data.jamSlug;
        return typeof slug === "string" && typeof event.type === "string" ? slug : null;
      });
      const wanted = [...new Set(slugs.filter((slug) => slug !== null))];
      if (wanted.length === 0) return events.map(() => []);
      return uow.run({}, async (r) => {
        const hooks = new Map<string, Awaited<ReturnType<typeof r.webhooks.ofJam>>>();
        for (const slug of wanted) hooks.set(slug, await r.webhooks.ofJam(slug));
        return events.map((event, i) => {
          const slug = slugs[i];
          if (!slug) return [];
          return hooks
            .get(slug)!
            .filter((w) => w.wants(event.type as string, slug))
            .map((w) => ({ webhookId: w.id, url: w.state.url, secret: w.state.secret }));
        });
      });
    },

    // ---------------------------------------------------------------- results (I7, I8)
    async leaderboard(ctx: UnitContext, slug: string) {
      return retrying(ctx, async (r) => {
        const jam = await loadJam(r, await r.jams.bySlug(slug));
        const sheet = await r.results.get(jam.id);
        if (sheet)
          return {
            jamSlug: jam.slug,
            status: "final" as const,
            publishedAt: instant(sheet.state.publishedAt),
            entries: sheet.state.entries,
          };
        const counts = await r.ballots.countsOfJam(jam.id);
        const subs = await r.submissions.ofJam(jam.id);
        const teams = new Map(
          (await r.teams.byIds(subs.map((x) => x.state.teamId))).map((t) => [t.id, t.state.name]),
        );
        const rows = subs.map((sub) => ({
          sub,
          teamName: teams.get(sub.state.teamId)!,
          n: counts.get(sub.id) ?? 0,
        }));
        rows.sort(
          (a, b) =>
            b.n - a.n ||
            Temporal.Instant.compare(a.sub.state.createdAt, b.sub.state.createdAt) ||
            (a.sub.id < b.sub.id ? -1 : 1),
        );
        return {
          jamSlug: jam.slug,
          status: "provisional" as const,
          entries: rows.map(({ sub, teamName, n }) => ({
            submissionId: sub.id,
            teamId: sub.state.teamId,
            teamName,
            ratingsCount: n,
          })),
        };
      });
    },
  };
}

export type UseCases = ReturnType<typeof createUseCases>;
