// Layered control — data access layer. Plain Kysely queries over the shared schema; services pass
// the transaction in. No ports, no mapping layer: rows are mapped where they are used.
import { sql, type Kysely, type Transaction } from "kysely";
import { issuesTokenFor, pseudonymizeBody, type StoredResponse } from "#shared/chassis.ts";
import { IDEMPOTENCY_TTL_MS, Problem } from "#shared/http.ts";
import { json, type DB, type JamExtensionRow } from "#shared/db.ts";

export type Tx = Kysely<DB> | Transaction<DB>;

/**
 * Runs an `on conflict do nothing` insert; no row inserted means a concurrent request stored the same
 * unique key first, which is a 409 and not a failure of the server.
 */
async function unlessTaken(insert: Promise<{ numInsertedOrUpdatedRows?: bigint }>): Promise<void> {
  if (!(await insert).numInsertedOrUpdatedRows)
    throw new Problem(409, "concurrent-modification", "the same key was stored concurrently");
}

export interface UserRow {
  id: string;
  handle: string;
  role: "organizer" | "participant" | "judge";
  judge_type: "staff" | "guest" | null;
  /** CS5 */
  deleted: boolean;
}
export interface JamRow {
  id: string;
  seq: string;
  slug: string;
  title: string;
  owner_id: string;
  phase: string;
  theme: string;
  time_zone: string;
  max_team_size: number;
  ai_policy: string;
  grace_minutes: number;
  min_ratings: number;
  judge_weight: number;
  judge_weight_guest: number;
  ai_usage_enabled: boolean | null;
  ai_usage_weight: number | null;
  starts_at: Date;
  submission_deadline: Date;
  judging_ends_at: Date;
  extensions: JamExtensionRow[];
  last_transition_at: Date | null;
  created_at: Date;
}
export interface CriterionRow {
  key: string;
  name: string;
  weight: number;
}

// ---------------------------------------------------------------- users
export const users = {
  byHandle: (tx: Tx, handle: string) =>
    tx
      .selectFrom("users")
      .select(["id", "handle", "role", "judge_type", "deleted"])
      .where("handle", "=", handle)
      .executeTakeFirst(),
  byId: (tx: Tx, id: string) =>
    tx
      .selectFrom("users")
      .select(["id", "handle", "role", "judge_type", "deleted"])
      .where("id", "=", id)
      .executeTakeFirst(),
  insert: (tx: Tx, u: UserRow) =>
    unlessTaken(
      tx
        .insertInto("users")
        .values(u)
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst(),
    ),
  setJudgeType: (tx: Tx, id: string, judgeType: "staff" | "guest") =>
    tx.updateTable("users").set({ judge_type: judgeType }).where("id", "=", id).execute(),
  /** CS5: the handle is overwritten by the pseudonym, freeing the original. */
  pseudonymize: (tx: Tx, id: string, pseudonym: string) =>
    tx
      .updateTable("users")
      .set({ handle: pseudonym, deleted: true })
      .where("id", "=", id)
      .execute(),
  count: async (tx: Tx) =>
    Number(
      (
        await tx
          .selectFrom("users")
          .select(tx.fn.countAll().as("n"))
          .where("deleted", "=", false)
          .executeTakeFirstOrThrow()
      ).n,
    ),
};

// ---------------------------------------------------------------- jams
const jamColumns = [
  "id",
  "seq",
  "slug",
  "title",
  "owner_id",
  "phase",
  "theme",
  "time_zone",
  "max_team_size",
  "ai_policy",
  "grace_minutes",
  "min_ratings",
  "judge_weight",
  "judge_weight_guest",
  "ai_usage_enabled",
  "ai_usage_weight",
  "starts_at",
  "submission_deadline",
  "judging_ends_at",
  "extensions",
  "last_transition_at",
  "created_at",
] as const;

export const jams = {
  bySlug: (tx: Tx, slug: string) =>
    tx.selectFrom("jams").select(jamColumns).where("slug", "=", slug).executeTakeFirst() as Promise<
      JamRow | undefined
    >,
  byId: (tx: Tx, id: string) =>
    tx
      .selectFrom("jams")
      .select(jamColumns)
      .where("id", "=", id)
      .executeTakeFirstOrThrow() as Promise<JamRow>,
  /** Holds the row until the transaction ends, and returns its latest committed version. */
  lock: (tx: Tx, id: string) =>
    tx
      .selectFrom("jams")
      .select(jamColumns)
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirstOrThrow() as Promise<JamRow>,
  page: (tx: Tx, beforeSeq: string | null, limit: number) => {
    let q = tx
      .selectFrom("jams")
      .select(jamColumns)
      .orderBy("seq", "desc")
      .limit(limit + 1);
    if (beforeSeq) q = q.where("seq", "<", beforeSeq);
    return q.execute() as Promise<JamRow[]>;
  },
  insert: (tx: Tx, row: Omit<JamRow, "seq" | "last_transition_at" | "extensions">) =>
    unlessTaken(
      tx
        .insertInto("jams")
        .values({ ...row, last_transition_at: null })
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst(),
    ),
  /** Keeps the phase until the transaction ends: `setPhase` waits for every holder. */
  hold: async (tx: Tx, id: string) =>
    void (await sql`select pg_advisory_xact_lock_shared(hashtextextended(${`phase|${id}`}, 0))`.execute(
      tx,
    )),
  setPhase: async (tx: Tx, id: string, phase: string, at: Date) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`phase|${id}`}, 0))`.execute(tx);
    await tx
      .updateTable("jams")
      .set((eb) => ({ phase, last_transition_at: at, version: eb("version", "+", 1) }))
      .where("id", "=", id)
      .execute();
  },
  /** CS4 */
  extend: (tx: Tx, id: string, deadline: Date, judgingEndsAt: Date, list: JamExtensionRow[]) =>
    tx
      .updateTable("jams")
      .set((eb) => ({
        submission_deadline: deadline,
        judging_ends_at: judgingEndsAt,
        extensions: JSON.stringify(list),
        version: eb("version", "+", 1),
      }))
      .where("id", "=", id)
      .execute(),
  criteria: (tx: Tx, jamId: string) =>
    tx
      .selectFrom("jam_criteria")
      .select(["key", "name", "weight"])
      .where("jam_id", "=", jamId)
      .orderBy("position")
      .execute(),
  insertCriteria: (tx: Tx, jamId: string, criteria: CriterionRow[]) =>
    tx
      .insertInto("jam_criteria")
      .values(criteria.map((c, position) => ({ jam_id: jamId, position, ...c })))
      .execute(),
  all: (tx: Tx) => tx.selectFrom("jams").select(jamColumns).execute() as Promise<JamRow[]>,
};

// ---------------------------------------------------------------- teams and memberships
export const teams = {
  byId: (tx: Tx, id: string) =>
    tx.selectFrom("teams").selectAll().where("id", "=", id).executeTakeFirst(),
  nameTaken: async (tx: Tx, jamId: string, name: string) =>
    (await tx
      .selectFrom("teams")
      .select("id")
      .where("jam_id", "=", jamId)
      .where((eb) => eb(eb.fn("lower", ["name"]), "=", name.toLowerCase()))
      .executeTakeFirst()) !== undefined,
  insert: (
    tx: Tx,
    t: { id: string; jam_id: string; name: string; captain_id: string; created_at: Date },
  ) =>
    unlessTaken(
      tx
        .insertInto("teams")
        .values(t)
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst(),
    ),
  setCaptain: (tx: Tx, id: string, captainId: string | null) =>
    tx
      .updateTable("teams")
      .set((eb) => ({ captain_id: captainId, version: eb("version", "+", 1) }))
      .where("id", "=", id)
      .execute(),
  members: (tx: Tx, teamId: string) =>
    tx
      .selectFrom("memberships")
      .innerJoin("users", "users.id", "memberships.participant_id")
      .select(["memberships.participant_id", "users.handle", "memberships.joined_at"])
      .where("team_id", "=", teamId)
      .where("active", "=", true)
      .orderBy("memberships.seq")
      .execute(),
  activeTeamOf: async (tx: Tx, jamId: string, participantId: string) =>
    (
      await tx
        .selectFrom("memberships")
        .select("team_id")
        .where("jam_id", "=", jamId)
        .where("participant_id", "=", participantId)
        .where("active", "=", true)
        .executeTakeFirst()
    )?.team_id,
  everMember: async (tx: Tx, teamId: string, participantId: string) =>
    (await tx
      .selectFrom("memberships")
      .select("seq")
      .where("team_id", "=", teamId)
      .where("participant_id", "=", participantId)
      .executeTakeFirst()) !== undefined,
  join: (tx: Tx, teamId: string, jamId: string, participantId: string, at: Date) =>
    unlessTaken(
      tx
        .insertInto("memberships")
        .values({ team_id: teamId, jam_id: jamId, participant_id: participantId, joined_at: at })
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst(),
    ),
  leave: (tx: Tx, teamId: string, participantId: string) =>
    tx
      .updateTable("memberships")
      .set({ active: false })
      .where("team_id", "=", teamId)
      .where("participant_id", "=", participantId)
      .where("active", "=", true)
      .execute(),
  /** CS5: teams the participant is or was a member of, with their jam, oldest first. */
  ofParticipant: (tx: Tx, participantId: string) =>
    tx
      .selectFrom("teams")
      .select(["teams.id", "teams.jam_id", "teams.captain_id"])
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("memberships")
            .select("memberships.seq")
            .whereRef("memberships.team_id", "=", "teams.id")
            .where("memberships.participant_id", "=", participantId),
        ),
      )
      .orderBy("teams.seq")
      .execute(),
  /** CS5: erases every membership row (active or former) of the participant in the team. */
  eraseMemberships: (tx: Tx, teamId: string, participantId: string) =>
    tx
      .deleteFrom("memberships")
      .where("team_id", "=", teamId)
      .where("participant_id", "=", participantId)
      .execute(),
  count: async (tx: Tx) =>
    Number(
      (await tx.selectFrom("teams").select(tx.fn.countAll().as("n")).executeTakeFirstOrThrow()).n,
    ),
  activeMemberships: async (tx: Tx) =>
    Number(
      (
        await tx
          .selectFrom("memberships")
          .select(tx.fn.countAll().as("n"))
          .where("active", "=", true)
          .executeTakeFirstOrThrow()
      ).n,
    ),
};

// ---------------------------------------------------------------- submissions
export const submissions = {
  byId: (tx: Tx, id: string) =>
    tx.selectFrom("submissions").selectAll().where("id", "=", id).executeTakeFirst(),
  byTeam: (tx: Tx, teamId: string) =>
    tx.selectFrom("submissions").selectAll().where("team_id", "=", teamId).executeTakeFirst(),
  ofJam: (tx: Tx, jamId: string) =>
    tx.selectFrom("submissions").selectAll().where("jam_id", "=", jamId).orderBy("seq").execute(),
  page: (tx: Tx, jamId: string, afterSeq: string | null, limit: number) => {
    let q = tx
      .selectFrom("submissions")
      .selectAll()
      .where("jam_id", "=", jamId)
      .orderBy("seq")
      .limit(limit + 1);
    if (afterSeq) q = q.where("seq", ">", afterSeq);
    return q.execute();
  },
  insert: (
    tx: Tx,
    s: {
      id: string;
      jam_id: string;
      team_id: string;
      title: string;
      description: string;
      build_url: string;
      source_url: string;
      ai_used: boolean;
      ai_tools: string[];
      ai_notes: string | null;
      late: boolean;
      at: Date;
    },
  ) =>
    unlessTaken(
      tx
        .insertInto("submissions")
        .values({
          id: s.id,
          jam_id: s.jam_id,
          team_id: s.team_id,
          title: s.title,
          description: s.description,
          build_url: s.build_url,
          source_url: s.source_url,
          ai_used: s.ai_used,
          ai_tools: json(s.ai_tools),
          ai_notes: s.ai_notes,
          version: 1,
          late: s.late,
          created_at: s.at,
          updated_at: s.at,
        })
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst(),
    ),
  update: (
    tx: Tx,
    id: string,
    s: {
      title: string;
      description: string;
      build_url: string;
      source_url: string;
      ai_used: boolean;
      ai_tools: string[];
      ai_notes: string | null;
      late: boolean;
      at: Date;
      version: number;
    },
  ) =>
    tx
      .updateTable("submissions")
      .set({
        title: s.title,
        description: s.description,
        build_url: s.build_url,
        source_url: s.source_url,
        ai_used: s.ai_used,
        ai_tools: json(s.ai_tools),
        ai_notes: s.ai_notes,
        late: s.late,
        updated_at: s.at,
        version: s.version,
      })
      .where("id", "=", id)
      .execute(),
  revision: (
    tx: Tx,
    r: {
      submission_id: string;
      version: number;
      title: string;
      build_url: string;
      late: boolean;
      at: Date;
    },
  ) =>
    unlessTaken(
      tx
        .insertInto("submission_revisions")
        .values(r)
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst(),
    ),
  stats: (tx: Tx) =>
    tx
      .selectFrom("submissions")
      .select((eb) => [
        eb.fn.countAll().as("n"),
        eb.fn.count("id").filterWhere("late", "=", true).as("late"),
        eb.fn.count("id").filterWhere("ai_used", "=", true).as("ai"),
      ])
      .executeTakeFirstOrThrow(),
};

// ---------------------------------------------------------------- ballots and conflicts
export const ballots = {
  /** Rating commands of one (submission, rater) pair take turns until their transaction ends. */
  takeTurn: async (tx: Tx, submissionId: string, raterId: string) =>
    void (await sql`select pg_advisory_xact_lock(hashtextextended(${`rating|${submissionId}|${raterId}`}, 0))`.execute(
      tx,
    )),
  get: (tx: Tx, submissionId: string, raterId: string) =>
    tx
      .selectFrom("ballots")
      .selectAll()
      .where("submission_id", "=", submissionId)
      .where("rater_id", "=", raterId)
      .executeTakeFirst(),
  scores: async (tx: Tx, submissionId: string, raterId: string) =>
    Object.fromEntries(
      (
        await tx
          .selectFrom("ballot_scores")
          .select(["criterion", "score"])
          .where("submission_id", "=", submissionId)
          .where("rater_id", "=", raterId)
          .execute()
      ).map((r) => [r.criterion, r.score]),
    ) as Record<string, number>,
  upsert: async (
    tx: Tx,
    b: {
      submission_id: string;
      rater_id: string;
      rater_role: "participant" | "judge";
      weight: number;
      created_at: Date;
      updated_at: Date;
    },
    scores: Record<string, number>,
  ) => {
    await tx
      .insertInto("ballots")
      .values(b)
      .onConflict((oc) =>
        oc
          .columns(["submission_id", "rater_id"])
          .doUpdateSet({ weight: b.weight, updated_at: b.updated_at }),
      )
      .execute();
    await tx
      .deleteFrom("ballot_scores")
      .where("submission_id", "=", b.submission_id)
      .where("rater_id", "=", b.rater_id)
      .execute();
    await tx
      .insertInto("ballot_scores")
      .values(
        Object.entries(scores).map(([criterion, score]) => ({
          submission_id: b.submission_id,
          rater_id: b.rater_id,
          criterion,
          score,
        })),
      )
      .execute();
  },
  remove: async (tx: Tx, submissionId: string, raterId: string) =>
    Number(
      (
        await tx
          .deleteFrom("ballots")
          .where("submission_id", "=", submissionId)
          .where("rater_id", "=", raterId)
          .executeTakeFirst()
      ).numDeletedRows,
    ) > 0,
  countBySubmission: async (tx: Tx, jamId: string) =>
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
  ofJamWithScores: async (tx: Tx, jamId: string) => {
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
        "ballots.weight",
        "ballot_scores.criterion",
        "ballot_scores.score",
      ])
      .where("submissions.jam_id", "=", jamId)
      .execute();
    const map = new Map<string, Map<string, { weight: number; scores: Record<string, number> }>>();
    for (const r of rows) {
      const bySub = map.get(r.submission_id) ?? new Map();
      map.set(r.submission_id, bySub);
      const b = bySub.get(r.rater_id) ?? { weight: r.weight, scores: {} };
      bySub.set(r.rater_id, b);
      b.scores[r.criterion] = r.score;
    }
    return map;
  },
  stats: (tx: Tx) =>
    tx
      .selectFrom("ballot_scores")
      .select((eb) => [eb.fn.sum<string>("score").as("sum")])
      .executeTakeFirstOrThrow(),
  count: async (tx: Tx) =>
    Number(
      (await tx.selectFrom("ballots").select(tx.fn.countAll().as("n")).executeTakeFirstOrThrow()).n,
    ),
};

export const conflicts = {
  exists: async (tx: Tx, submissionId: string, raterId: string) =>
    (await tx
      .selectFrom("conflicts")
      .select("id")
      .where("submission_id", "=", submissionId)
      .where("rater_id", "=", raterId)
      .executeTakeFirst()) !== undefined,
  insert: (
    tx: Tx,
    c: {
      id: string;
      submission_id: string;
      rater_id: string;
      reason: string | null;
      created_at: Date;
    },
  ) =>
    unlessTaken(
      tx
        .insertInto("conflicts")
        .values(c)
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst(),
    ),
  count: async (tx: Tx) =>
    Number(
      (await tx.selectFrom("conflicts").select(tx.fn.countAll().as("n")).executeTakeFirstOrThrow())
        .n,
    ),
};

export const resultSheets = {
  get: (tx: Tx, jamId: string) =>
    tx.selectFrom("result_sheets").selectAll().where("jam_id", "=", jamId).executeTakeFirst(),
  insert: (tx: Tx, jamId: string, publishedAt: Date, entries: unknown[]) =>
    tx
      .insertInto("result_sheets")
      .values({ jam_id: jamId, published_at: publishedAt, entries: json(entries) })
      .execute(),
};

export const outbox = {
  append: (tx: Tx, event: Record<string, unknown>) =>
    tx
      .insertInto("outbox")
      .values({ event: json(event) })
      .returning("seq")
      .executeTakeFirstOrThrow(),
  after: (tx: Tx, seq: number) =>
    tx
      .selectFrom("outbox")
      .select(["seq", "event"])
      .where("seq", ">", String(seq))
      .orderBy("seq")
      .execute(),
  /** Every row is already delivered: its webhook deliveries were queued in the same transaction. */
  prune: async (tx: Tx, seconds: number, limit: number) => {
    const gone = await sql`delete from outbox where seq in (
      select seq from outbox where recorded_at <= now() - make_interval(secs => ${seconds})
      order by recorded_at limit ${limit} for update skip locked)`.execute(tx);
    return Number(gone.numAffectedRows ?? 0);
  },
};

/** CS3: webhook subscriptions (the secret signs every delivery). */
export const webhooks = {
  insert: (
    tx: Tx,
    w: {
      id: string;
      jam_id: string;
      jam_slug: string;
      url: string;
      event_types: string[];
      secret: string;
      created_at: Date;
    },
  ) =>
    tx
      .insertInto("webhooks")
      .values({ ...w, event_types: json(w.event_types) })
      .execute(),
  ofJam: (tx: Tx, jamSlug: string) =>
    tx.selectFrom("webhooks").selectAll().where("jam_slug", "=", jamSlug).orderBy("seq").execute(),
};

export const webhookDeliveries = {
  insert: (
    tx: Tx,
    d: {
      webhook_id: string;
      url: string;
      headers: Record<string, string>;
      body: string;
      at: string;
    },
  ) =>
    tx
      .insertInto("webhook_deliveries")
      .values({ ...d, headers: json(d.headers) })
      .execute(),
  all: (tx: Tx) => tx.selectFrom("webhook_deliveries").selectAll().orderBy("seq").execute(),
  due: (tx: Tx, now: Date, limit: number) =>
    tx
      .selectFrom("webhook_deliveries")
      .selectAll()
      .where("status", "=", "pending")
      .where("next_attempt_at", "<=", now)
      .orderBy("seq")
      .limit(limit)
      .execute(),
  update: (
    tx: Tx,
    seq: string,
    v: { status: "pending" | "delivered" | "failed"; attempts: number; next_attempt_at: Date },
  ) => tx.updateTable("webhook_deliveries").set(v).where("seq", "=", seq).execute(),
};

export const idempotencyKeys = {
  get: (tx: Tx, scope: string) =>
    tx.selectFrom("idempotency_keys").selectAll().where("scope", "=", scope).executeTakeFirst(),
  put: async (tx: Tx, scope: string, hash: string, response: unknown, at: number) => {
    // expired keys are never replayed; drop them so stored bodies do not outlive the window
    await tx
      .deleteFrom("idempotency_keys")
      .where("created_ms", "<", at - IDEMPOTENCY_TTL_MS)
      .execute();
    await tx
      .insertInto("idempotency_keys")
      .values({ scope, hash, response: json(response), created_ms: at })
      .onConflict((oc) =>
        oc.column("scope").doUpdateSet({ hash, response: json(response), created_ms: at }),
      )
      .execute();
  },
  /** CS5 (I9): rewrites the stored responses that mention the participant. */
  pseudonymize: async (tx: Tx, participantId: string, pseudonym: string) => {
    const rows = await tx
      .selectFrom("idempotency_keys")
      .select(["scope", "response"])
      .where(sql<boolean>`response::text like ${"%" + participantId + "%"}`)
      .execute();
    for (const row of rows) {
      const stored = row.response as unknown as StoredResponse;
      if (issuesTokenFor(stored.res.body, participantId)) {
        await tx.deleteFrom("idempotency_keys").where("scope", "=", row.scope).execute();
        continue;
      }
      await tx
        .updateTable("idempotency_keys")
        .set({ response: json(pseudonymizeBody(row.response, participantId, pseudonym)) })
        .where("scope", "=", row.scope)
        .execute();
    }
  },
};
