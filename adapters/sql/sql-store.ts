// SQL adapter for every repository port (Kysely over the shared schema). Each unit of work is one
// database transaction; aggregate events are written to `outbox` inside it; every root is saved
// with an optimistic version check (409 concurrent-modification).
import { randomBytes } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { User } from "#domain/identity/user.ts";
import { Jam, type AiPolicy, type DeadlineExtension } from "#domain/jams/jam.ts";
import type { Phase } from "#domain/jams/phase.ts";
import { Team } from "#domain/teams/team.ts";
import { Submission } from "#domain/submissions/submission.ts";
import { Ballot, type BallotState } from "#domain/judging/ballot.ts";
import { ResultSheet } from "#domain/results/result-sheet.ts";
import type { FinalEntry } from "#domain/results/scoring.ts";
import { WebhookSubscription } from "#domain/notifications/webhook-subscription.ts";
import { DomainError, type AggregateRoot, type DomainEvent } from "#domain/shared/domain.ts";
import { toCloudEvent } from "#application/events.ts";
import type {
  EventLog,
  DeliveryLog,
  NewDelivery,
  Repositories,
  StoredEvent,
  UnitContext,
  UnitOfWork,
} from "#application/ports.ts";
import type { DB } from "#shared/db.ts";
import { pruneDeliveries, sqlDeliveryQueue } from "#shared/delivery.ts";

type Tx = Transaction<DB>;
const inst = (d: Date | string) => Temporal.Instant.fromEpochMilliseconds(new Date(d).getTime());
const date = (i: Temporal.Instant) => new Date(i.epochMilliseconds);
const extensionsJson = (list: readonly DeadlineExtension[]) =>
  JSON.stringify(list.map((e) => ({ ...e, at: e.at.toString() })));
const json = (v: unknown) => JSON.stringify(v);

export class SqlStore implements UnitOfWork, EventLog, DeliveryLog {
  private readonly db: Kysely<DB>;
  constructor(db: Kysely<DB>) {
    this.db = db;
  }

  receivers(now: Date) {
    return sqlDeliveryQueue(this.db).receivers(now);
  }
  due(webhookId: string, now: Date, limit: number) {
    return sqlDeliveryQueue(this.db).due(webhookId, now, limit);
  }
  record(...args: Parameters<DeliveryLog["record"]>) {
    return sqlDeliveryQueue(this.db).record(...args);
  }
  pruneDeliveries(seconds: number, limit: number) {
    return pruneDeliveries(this.db, seconds, limit);
  }

  async settle(seqs: number[], deliveries: NewDelivery[]): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const now = new Date();
      // chunked: one statement takes a limited number of parameters
      for (let i = 0; i < deliveries.length; i += 1000)
        await tx
          .insertInto("webhook_deliveries")
          .values(
            deliveries.slice(i, i + 1000).map((d) => ({
              webhook_id: d.webhookId,
              url: d.url,
              headers: json(d.headers),
              body: d.body,
              at: d.at,
              next_attempt_at: now,
            })),
          )
          .execute();
      if (seqs.length > 0)
        await tx
          .updateTable("outbox")
          .set({ dispatched: true })
          .where("seq", "in", seqs.map(String))
          .execute();
    });
  }

  run<T>(ctx: UnitContext, work: (r: Repositories) => Promise<T>): Promise<T> {
    return this.db.transaction().execute((tx) => work(this.repositories(tx, ctx)));
  }

  async after(seq: number): Promise<StoredEvent[]> {
    const rows = await this.db
      .selectFrom("outbox")
      .select(["seq", "event"])
      .where("seq", ">", String(seq))
      .orderBy("seq")
      .execute();
    return rows.map((r) => ({ seq: Number(r.seq), event: r.event }));
  }
  async undispatched(limit?: number): Promise<StoredEvent[]> {
    let query = this.db
      .selectFrom("outbox")
      .select(["seq", "event"])
      .where("dispatched", "=", false)
      .orderBy("seq");
    if (limit !== undefined) query = query.limit(limit);
    const rows = await query.execute();
    return rows.map((r) => ({ seq: Number(r.seq), event: r.event }));
  }
  async prune(seconds: number, limit: number): Promise<number> {
    const gone = await sql`delete from outbox where seq in (
      select seq from outbox
      where dispatched and recorded_at <= now() - make_interval(secs => ${seconds})
      order by recorded_at limit ${limit} for update skip locked)`.execute(this.db);
    return Number(gone.numAffectedRows ?? 0);
  }
  async markDispatched(...seqs: number[]): Promise<void> {
    if (seqs.length === 0) return;
    await this.db
      .updateTable("outbox")
      .set({ dispatched: true })
      .where("seq", "in", seqs.map(String))
      .execute();
  }

  async fingerprint() {
    const db = this.db;
    const n = async (q: Promise<{ n: string | number | bigint } | undefined>) =>
      Number((await q)?.n ?? 0);
    const jams = await db.selectFrom("jams").select(["slug", "phase"]).execute();
    const subs = await db.selectFrom("submissions").select(["late", "ai_used"]).execute();
    const sum = await db
      .selectFrom("ballot_scores")
      .select((eb) => eb.fn.sum<string>("score").as("s"))
      .executeTakeFirst();
    return {
      counts: {
        users: await n(
          db
            .selectFrom("users")
            .select(db.fn.countAll().as("n"))
            .where("deleted", "=", false)
            .executeTakeFirst(),
        ),
        jams: jams.length,
        teams: await n(db.selectFrom("teams").select(db.fn.countAll().as("n")).executeTakeFirst()),
        members: await n(
          db
            .selectFrom("memberships")
            .select(db.fn.countAll().as("n"))
            .where("active", "=", true)
            .executeTakeFirst(),
        ),
        submissions: subs.length,
        lateSubmissions: subs.filter((s) => s.late).length,
        aiDeclaredSubmissions: subs.filter((s) => s.ai_used).length,
        ratings: await n(
          db.selectFrom("ballots").select(db.fn.countAll().as("n")).executeTakeFirst(),
        ),
        conflicts: await n(
          db.selectFrom("conflicts").select(db.fn.countAll().as("n")).executeTakeFirst(),
        ),
      },
      checksums: {
        phases: jams
          .map((j) => `${j.slug}:${j.phase}`)
          .sort()
          .join(","),
        ratingScoreSum: String(Number(sum?.s ?? 0)),
      },
    };
  }

  private repositories(tx: Tx, ctx: UnitContext): Repositories {
    const outbox = (agg: AggregateRoot) => store(agg.pullEvents());
    const store = async (events: DomainEvent[]) => {
      for (const e of events) {
        await tx
          .insertInto("outbox")
          .values({ event: json(toCloudEvent(e, `evt_${randomBytes(6).toString("hex")}`, ctx)) })
          .execute();
      }
    };
    /**
     * Runs an `on conflict do nothing` insert. No row inserted means another unit took one of the unique
     * keys first: a unique violation (23505) would abort the PostgreSQL transaction and surface as a 500.
     */
    const unlessTaken = async (
      insert: Promise<{ numInsertedOrUpdatedRows?: bigint }>,
    ): Promise<void> => {
      if (!(await insert).numInsertedOrUpdatedRows)
        throw new DomainError("concurrent-modification", "the same key was stored concurrently");
    };
    /** Inserts when new (version 0), otherwise updates only if the stored version still matches. */
    const versioned = async (
      agg: AggregateRoot,
      insert: () => Promise<unknown>,
      update: (expected: number) => Promise<{ numUpdatedRows: bigint }>,
    ) => {
      if (agg.version === 0) await insert();
      else if (Number((await update(agg.version)).numUpdatedRows) !== 1) {
        throw new DomainError("concurrent-modification", "the aggregate changed concurrently");
      }
      agg.version += 1;
    };

    // one query per aggregate: the criteria come as a JSON array (GraphQL N+1 budget, ADR-0005)
    const jamQuery = () =>
      tx
        .selectFrom("jams")
        .selectAll("jams")
        .select((eb) =>
          jsonArrayFrom(
            eb
              .selectFrom("jam_criteria")
              .select(["jam_criteria.key", "jam_criteria.name", "jam_criteria.weight"])
              .whereRef("jam_criteria.jam_id", "=", "jams.id")
              .orderBy("jam_criteria.position"),
          ).as("criteria"),
        );
    type JamRow = Awaited<ReturnType<ReturnType<typeof jamQuery>["executeTakeFirstOrThrow"]>>;
    const jamFrom = (j: JamRow): Jam =>
      Jam.rehydrate({
        id: j.id,
        slug: j.slug,
        title: j.title,
        ownerId: j.owner_id,
        phase: j.phase as Phase,
        theme: j.theme,
        timeZone: j.time_zone,
        maxTeamSize: j.max_team_size,
        aiPolicy: j.ai_policy as AiPolicy,
        graceMinutes: j.grace_minutes,
        minRatings: j.min_ratings,
        judgeWeights: { staff: j.judge_weight, guest: j.judge_weight_guest },
        criteria: j.criteria,
        aiUsageCriterion:
          j.ai_usage_enabled === null || j.ai_usage_weight === null
            ? null
            : { enabled: j.ai_usage_enabled, weight: j.ai_usage_weight },
        schedule: {
          startsAt: inst(j.starts_at),
          submissionDeadline: inst(j.submission_deadline),
          judgingEndsAt: inst(j.judging_ends_at),
        },
        extensions: j.extensions.map((e) => ({ ...e, at: Temporal.Instant.from(e.at) })),
        lastTransitionAt: j.last_transition_at ? inst(j.last_transition_at) : null,
        createdAt: inst(j.created_at),
        version: j.version,
      });
    const loadJam = async (where: "slug" | "id", value: string): Promise<Jam | null> => {
      const j = await jamQuery().where(`jams.${where}`, "=", value).executeTakeFirst();
      return j ? jamFrom(j) : null;
    };

    const loadTeams = async (ids: readonly string[]): Promise<Team[]> => {
      if (ids.length === 0) return [];
      const rows = await tx
        .selectFrom("teams")
        .innerJoin("jams", "jams.id", "teams.jam_id")
        .select([
          "teams.id",
          "teams.jam_id",
          "jams.slug",
          "teams.name",
          "teams.captain_id",
          "teams.created_at",
          "teams.version",
        ])
        .select((eb) =>
          jsonArrayFrom(
            eb
              .selectFrom("memberships")
              .select(["memberships.participant_id", "memberships.joined_at", "memberships.active"])
              .whereRef("memberships.team_id", "=", "teams.id")
              .orderBy("memberships.seq"),
          ).as("ms"),
        )
        .where("teams.id", "in", [...ids])
        .execute();
      return rows.map((t) =>
        Team.rehydrate({
          id: t.id,
          jamId: t.jam_id,
          jamSlug: t.slug,
          name: t.name,
          captainId: t.captain_id,
          members: t.ms
            .filter((m) => m.active)
            .map((m) => ({ participantId: m.participant_id, joinedAt: inst(m.joined_at) })),
          everMembers: new Set(t.ms.map((m) => m.participant_id)),
          createdAt: inst(t.created_at),
          version: t.version,
        }),
      );
    };
    const loadTeam = async (id: string): Promise<Team | null> => (await loadTeams([id]))[0] ?? null;

    const subColumns = [
      "submissions.id",
      "submissions.seq",
      "submissions.jam_id",
      "jams.slug",
      "submissions.team_id",
      "submissions.title",
      "submissions.description",
      "submissions.build_url",
      "submissions.source_url",
      "submissions.ai_used",
      "submissions.ai_tools",
      "submissions.ai_notes",
      "submissions.version",
      "submissions.late",
      "submissions.created_at",
      "submissions.updated_at",
    ] as const;
    const subQuery = () =>
      tx
        .selectFrom("submissions")
        .innerJoin("jams", "jams.id", "submissions.jam_id")
        .select(subColumns);
    type SubRow = Awaited<ReturnType<ReturnType<typeof subQuery>["executeTakeFirstOrThrow"]>>;
    // `submissions.version` stores the revision (the API "version"), which is also the optimistic version
    const subFrom = (s: SubRow) =>
      Submission.rehydrate({
        id: s.id,
        jamId: s.jam_id,
        jamSlug: s.slug,
        teamId: s.team_id,
        title: s.title,
        description: s.description,
        buildUrl: s.build_url,
        sourceUrl: s.source_url,
        aiDeclaration: {
          used: s.ai_used,
          tools: s.ai_tools,
          ...(s.ai_notes !== null ? { notes: s.ai_notes } : {}),
        },
        revision: s.version,
        late: s.late,
        createdAt: inst(s.created_at),
        updatedAt: inst(s.updated_at),
        version: s.version,
      });

    const ballotState = async (
      submissionId: string,
      raterId: string,
    ): Promise<BallotState | null> => {
      const b = await tx
        .selectFrom("ballots")
        .selectAll()
        .where("submission_id", "=", submissionId)
        .where("rater_id", "=", raterId)
        .executeTakeFirst();
      if (!b) return null;
      const scores = await tx
        .selectFrom("ballot_scores")
        .select(["criterion", "score"])
        .where("submission_id", "=", submissionId)
        .where("rater_id", "=", raterId)
        .execute();
      return {
        submissionId,
        raterId,
        raterRole: b.rater_role,
        weight: b.weight,
        scores: Object.fromEntries(scores.map((s) => [s.criterion, s.score])),
        createdAt: inst(b.created_at),
        updatedAt: inst(b.updated_at),
        version: b.version,
      };
    };

    // Advisory locks until the end of the transaction. Waiters queue, so the close of a jam is not
    // overtaken for ever by new votes, as it could be with `for share` on the row.
    const lockPhase = (jamId: string) =>
      sql`select pg_advisory_xact_lock(hashtextextended(${`phase|${jamId}`}, 0))`.execute(tx);

    return {
      users: {
        byId: async (id) =>
          (await tx
            .selectFrom("users")
            .select(["id", "handle", "role", "judge_type as judgeType", "deleted"])
            .where("id", "=", id)
            .executeTakeFirst()) ?? null,
        byIds: async (ids) =>
          ids.length === 0
            ? []
            : await tx
                .selectFrom("users")
                .select(["id", "handle", "role", "judge_type as judgeType", "deleted"])
                .where("id", "in", [...ids])
                .execute(),
        byHandle: async (h) =>
          (await tx
            .selectFrom("users")
            .select(["id", "handle", "role", "judge_type as judgeType", "deleted"])
            .where("handle", "=", h)
            .executeTakeFirst()) ?? null,
        add: async (u: User) =>
          unlessTaken(
            tx
              .insertInto("users")
              .values({ id: u.id, handle: u.handle, role: u.role, judge_type: u.judgeType })
              .onConflict((oc) => oc.doNothing())
              .executeTakeFirst(),
          ),
        update: async (u: User) =>
          void (await tx
            .updateTable("users")
            .set({ judge_type: u.judgeType })
            .where("id", "=", u.id)
            .execute()),
        // CS5: the handle is overwritten in place by the pseudonym, freeing the original
        erase: async (u, event) => {
          await tx
            .updateTable("users")
            .set({ handle: u.handle, deleted: true })
            .where("id", "=", u.id)
            .execute();
          await store([event]);
        },
      },
      jams: {
        hold: async (id) =>
          void (await sql`select pg_advisory_xact_lock_shared(hashtextextended(${`phase|${id}`}, 0))`.execute(
            tx,
          )),
        bySlug: (slug) => loadJam("slug", slug),
        byId: async (id) => {
          const jam = await loadJam("id", id);
          if (!jam) throw new DomainError("not-found", "jam not found");
          return jam;
        },
        page: async (afterKey, limit) => {
          let q = jamQuery()
            .orderBy("jams.seq", "desc")
            .limit(limit + 1);
          if (afterKey) q = q.where("jams.seq", "<", afterKey);
          const rows = await q.execute();
          const page = rows.slice(0, limit);
          return {
            items: page.map(jamFrom),
            lastKey: rows.length > limit ? String(page[limit - 1]!.seq) : null,
            keys: page.map((r) => String(r.seq)),
          };
        },
        save: async (jam) => {
          const s = jam.state;
          if (jam.version > 0) await lockPhase(s.id);
          await versioned(
            jam,
            async () => {
              await unlessTaken(
                tx
                  .insertInto("jams")
                  .values({
                    id: s.id,
                    slug: s.slug,
                    title: s.title,
                    owner_id: s.ownerId,
                    phase: s.phase,
                    theme: s.theme,
                    time_zone: s.timeZone,
                    max_team_size: s.maxTeamSize,
                    ai_policy: s.aiPolicy,
                    grace_minutes: s.graceMinutes,
                    min_ratings: s.minRatings,
                    judge_weight: s.judgeWeights.staff,
                    judge_weight_guest: s.judgeWeights.guest,
                    ai_usage_enabled: s.aiUsageCriterion?.enabled ?? null,
                    ai_usage_weight: s.aiUsageCriterion?.weight ?? null,
                    starts_at: date(s.schedule.startsAt),
                    submission_deadline: date(s.schedule.submissionDeadline),
                    judging_ends_at: date(s.schedule.judgingEndsAt),
                    extensions: extensionsJson(s.extensions),
                    last_transition_at: s.lastTransitionAt ? date(s.lastTransitionAt) : null,
                    created_at: date(s.createdAt),
                    version: 1,
                  })
                  .onConflict((oc) => oc.doNothing())
                  .executeTakeFirst(),
              );
              await tx
                .insertInto("jam_criteria")
                .values(
                  s.criteria.map((c, position) => ({
                    jam_id: s.id,
                    position,
                    key: c.key,
                    name: c.name,
                    weight: c.weight,
                  })),
                )
                .execute();
            },
            (expected) =>
              tx
                .updateTable("jams")
                .set({
                  phase: s.phase,
                  submission_deadline: date(s.schedule.submissionDeadline),
                  judging_ends_at: date(s.schedule.judgingEndsAt),
                  extensions: extensionsJson(s.extensions),
                  last_transition_at: s.lastTransitionAt ? date(s.lastTransitionAt) : null,
                  version: expected + 1,
                })
                .where("id", "=", s.id)
                .where("version", "=", expected)
                .executeTakeFirst(),
          );
          await outbox(jam);
        },
      },
      teams: {
        byId: loadTeam,
        byIds: loadTeams,
        activeTeamOf: async (jamId, participantId) =>
          (
            await tx
              .selectFrom("memberships")
              .select("team_id")
              .where("jam_id", "=", jamId)
              .where("participant_id", "=", participantId)
              .where("active", "=", true)
              .executeTakeFirst()
          )?.team_id ?? null,
        ofParticipant: async (participantId) => {
          const ids = (
            await tx
              .selectFrom("memberships")
              .innerJoin("teams", "teams.id", "memberships.team_id")
              .select("teams.id")
              .where("memberships.participant_id", "=", participantId)
              .groupBy(["teams.id", "teams.seq"])
              .orderBy("teams.seq")
              .execute()
          ).map((t) => t.id);
          const teams = new Map((await loadTeams(ids)).map((t) => [t.id, t]));
          return ids.map((id) => teams.get(id)!);
        },
        nameTaken: async (jamId, name) =>
          (await tx
            .selectFrom("teams")
            .select("id")
            .where("jam_id", "=", jamId)
            .where((eb) => eb(eb.fn("lower", ["name"]), "=", name.toLowerCase()))
            .executeTakeFirst()) !== undefined,
        save: async (team) => {
          const s = team.state;
          await versioned(
            team,
            () =>
              unlessTaken(
                tx
                  .insertInto("teams")
                  .values({
                    id: s.id,
                    jam_id: s.jamId,
                    name: s.name,
                    captain_id: s.captainId,
                    created_at: date(s.createdAt),
                    version: 1,
                  })
                  .onConflict((oc) => oc.doNothing())
                  .executeTakeFirst(),
              ),
            (expected) =>
              tx
                .updateTable("teams")
                .set({ captain_id: s.captainId, version: expected + 1 })
                .where("id", "=", s.id)
                .where("version", "=", expected)
                .executeTakeFirst(),
          );
          const active = await tx
            .selectFrom("memberships")
            .select(["seq", "participant_id"])
            .where("team_id", "=", s.id)
            .where("active", "=", true)
            .execute();
          // CS5: memberships of someone the team forgot (a deleted participant) are erased
          const known = [...s.everMembers];
          await tx
            .deleteFrom("memberships")
            .where("team_id", "=", s.id)
            .$if(known.length > 0, (q) => q.where("participant_id", "not in", known))
            .execute();
          const now = new Set(s.members.map((m) => m.participantId));
          for (const row of active)
            if (!now.has(row.participant_id))
              await tx
                .updateTable("memberships")
                .set({ active: false })
                .where("seq", "=", row.seq)
                .execute();
          const had = new Set(active.map((r) => r.participant_id));
          for (const m of s.members) {
            if (!had.has(m.participantId)) {
              await unlessTaken(
                tx
                  .insertInto("memberships")
                  .values({
                    team_id: s.id,
                    jam_id: s.jamId,
                    participant_id: m.participantId,
                    joined_at: date(m.joinedAt),
                  })
                  .onConflict((oc) => oc.doNothing())
                  .executeTakeFirst(),
              );
            }
          }
          await outbox(team);
        },
      },
      submissions: {
        byId: async (id) => {
          const s = await subQuery().where("submissions.id", "=", id).executeTakeFirst();
          return s ? subFrom(s) : null;
        },
        byTeam: async (teamId) => {
          const s = await subQuery().where("submissions.team_id", "=", teamId).executeTakeFirst();
          return s ? subFrom(s) : null;
        },
        ofJam: async (jamId) =>
          (
            await subQuery()
              .where("submissions.jam_id", "=", jamId)
              .orderBy("submissions.seq")
              .execute()
          ).map(subFrom),
        page: async (jamId, afterKey, limit) => {
          let q = subQuery()
            .where("submissions.jam_id", "=", jamId)
            .orderBy("submissions.seq")
            .limit(limit + 1);
          if (afterKey) q = q.where("submissions.seq", ">", afterKey);
          const rows = await q.execute();
          return {
            items: rows.slice(0, limit).map(subFrom),
            lastKey: rows.length > limit ? String(rows[limit - 1]!.seq) : null,
            keys: rows.slice(0, limit).map((r) => String(r.seq)),
          };
        },
        save: async (sub) => {
          const s = sub.state;
          const values = {
            title: s.title,
            description: s.description,
            build_url: s.buildUrl,
            source_url: s.sourceUrl,
            ai_used: s.aiDeclaration.used,
            ai_tools: json(s.aiDeclaration.tools),
            ai_notes: s.aiDeclaration.notes ?? null,
            late: s.late,
            updated_at: date(s.updatedAt),
            version: s.revision,
          };
          const existing = await tx
            .selectFrom("submissions")
            .select("version")
            .where("id", "=", s.id)
            .executeTakeFirst();
          if (!existing) {
            await unlessTaken(
              tx
                .insertInto("submissions")
                .values({
                  id: s.id,
                  jam_id: s.jamId,
                  team_id: s.teamId,
                  created_at: date(s.createdAt),
                  ...values,
                })
                .onConflict((oc) => oc.doNothing())
                .executeTakeFirst(),
            );
          } else if (existing.version !== sub.version) {
            // another unit saved the submission since it was loaded
            throw new DomainError("concurrent-modification", "the submission changed concurrently");
          } else if (s.revision !== sub.version) {
            const res = await tx
              .updateTable("submissions")
              .set(values)
              .where("id", "=", s.id)
              .where("version", "=", sub.version)
              .executeTakeFirst();
            if (Number(res.numUpdatedRows) !== 1)
              throw new DomainError(
                "concurrent-modification",
                "the submission changed concurrently",
              );
          }
          if (!existing || s.revision !== sub.version) {
            await tx
              .insertInto("submission_revisions")
              .values({
                submission_id: s.id,
                version: s.revision,
                title: s.title,
                build_url: s.buildUrl,
                late: s.late,
                at: date(s.updatedAt),
              })
              .execute();
          }
          sub.version = s.revision;
          await outbox(sub);
        },
      },
      ballots: {
        takeTurn: async (submissionId, raterId) =>
          void (await sql`select pg_advisory_xact_lock(hashtextextended(${`rating|${submissionId}|${raterId}`}, 0))`.execute(
            tx,
          )),
        get: async (submissionId, raterId) => {
          const st = await ballotState(submissionId, raterId);
          return st ? Ballot.rehydrate(st) : null;
        },
        ofJam: async (jamId) => {
          const rows = await tx
            .selectFrom("ballots")
            .innerJoin("submissions", "submissions.id", "ballots.submission_id")
            .innerJoin("ballot_scores", (j) =>
              j
                .onRef("ballot_scores.submission_id", "=", "ballots.submission_id")
                .onRef("ballot_scores.rater_id", "=", "ballots.rater_id"),
            )
            .select([
              "ballots.submission_id",
              "ballots.rater_id",
              "ballots.rater_role",
              "ballots.weight",
              "ballots.created_at",
              "ballots.updated_at",
              "ballots.version",
              "ballot_scores.criterion",
              "ballot_scores.score",
            ])
            .where("submissions.jam_id", "=", jamId)
            .execute();
          const map = new Map<string, BallotState>();
          for (const r of rows) {
            const key = `${r.submission_id}|${r.rater_id}`;
            const b = map.get(key) ?? {
              submissionId: r.submission_id,
              raterId: r.rater_id,
              raterRole: r.rater_role,
              weight: r.weight,
              scores: {},
              createdAt: inst(r.created_at),
              updatedAt: inst(r.updated_at),
              version: r.version,
            };
            (b.scores as Record<string, number>)[r.criterion] = r.score;
            map.set(key, b);
          }
          return [...map.values()];
        },
        countsOfJam: async (jamId) =>
          new Map(
            (
              await tx
                .selectFrom("ballots")
                .innerJoin("submissions", "submissions.id", "ballots.submission_id")
                .select(["ballots.submission_id", (eb) => eb.fn.countAll().as("n")])
                .where("submissions.jam_id", "=", jamId)
                .groupBy("ballots.submission_id")
                .execute()
            ).map((r) => [r.submission_id, Number(r.n)]),
          ),
        save: async (ballot) => {
          const s = ballot.state;
          await versioned(
            ballot,
            () =>
              unlessTaken(
                tx
                  .insertInto("ballots")
                  .values({
                    submission_id: s.submissionId,
                    rater_id: s.raterId,
                    rater_role: s.raterRole,
                    weight: s.weight,
                    created_at: date(s.createdAt),
                    updated_at: date(s.updatedAt),
                    version: 1,
                  })
                  .onConflict((oc) => oc.doNothing())
                  .executeTakeFirst(),
              ),
            (expected) =>
              tx
                .updateTable("ballots")
                .set({ weight: s.weight, updated_at: date(s.updatedAt), version: expected + 1 })
                .where("submission_id", "=", s.submissionId)
                .where("rater_id", "=", s.raterId)
                .where("version", "=", expected)
                .executeTakeFirst(),
          );
          await tx
            .deleteFrom("ballot_scores")
            .where("submission_id", "=", s.submissionId)
            .where("rater_id", "=", s.raterId)
            .execute();
          await tx
            .insertInto("ballot_scores")
            .values(
              Object.entries(s.scores).map(([criterion, score]) => ({
                submission_id: s.submissionId,
                rater_id: s.raterId,
                criterion,
                score,
              })),
            )
            .execute();
          await outbox(ballot);
        },
        remove: async (ballot) => {
          await tx
            .deleteFrom("ballots")
            .where("submission_id", "=", ballot.state.submissionId)
            .where("rater_id", "=", ballot.state.raterId)
            .execute();
          await outbox(ballot);
        },
      },
      conflicts: {
        exists: async (submissionId, raterId) =>
          (await tx
            .selectFrom("conflicts")
            .select("id")
            .where("submission_id", "=", submissionId)
            .where("rater_id", "=", raterId)
            .executeTakeFirst()) !== undefined,
        add: async (c) =>
          unlessTaken(
            tx
              .insertInto("conflicts")
              .values({
                id: c.id,
                submission_id: c.submissionId,
                rater_id: c.raterId,
                reason: c.reason ?? null,
                created_at: date(c.createdAt),
              })
              .onConflict((oc) => oc.doNothing())
              .executeTakeFirst(),
          ),
      },
      results: {
        get: async (jamId) => {
          const r = await tx
            .selectFrom("result_sheets")
            .selectAll()
            .where("jam_id", "=", jamId)
            .executeTakeFirst();
          return r
            ? ResultSheet.rehydrate({
                jamId,
                publishedAt: inst(r.published_at),
                entries: r.entries as FinalEntry[],
                version: 1,
              })
            : null;
        },
        save: async (sheet) => {
          if (sheet.version !== 0)
            throw new DomainError("concurrent-modification", "published results are immutable");
          await unlessTaken(
            tx
              .insertInto("result_sheets")
              .values({
                jam_id: sheet.state.jamId,
                published_at: date(sheet.state.publishedAt),
                entries: json(sheet.state.entries),
              })
              .onConflict((oc) => oc.doNothing())
              .executeTakeFirst(),
          );
          sheet.version = 1;
          await outbox(sheet);
        },
      },
      webhooks: {
        add: async (w) =>
          void (await tx
            .insertInto("webhooks")
            .values({
              id: w.state.id,
              jam_id: w.state.jamId,
              jam_slug: w.state.jamSlug,
              url: w.state.url,
              event_types: json(w.state.eventTypes),
              secret: w.state.secret,
              created_at: date(w.state.createdAt),
            })
            .execute()),
        ofJam: async (jamSlug) =>
          (
            await tx
              .selectFrom("webhooks")
              .selectAll()
              .where("jam_slug", "=", jamSlug)
              .orderBy("seq")
              .execute()
          ).map((r) =>
            WebhookSubscription.rehydrate({
              id: r.id,
              jamId: r.jam_id,
              jamSlug: r.jam_slug,
              url: r.url,
              eventTypes: r.event_types as string[],
              secret: r.secret,
              createdAt: inst(r.created_at),
            }),
          ),
      },
    };
  }
}
