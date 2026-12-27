// Layered control — HTTP layer: every route opens a transaction, calls one service function and
// shapes the response. Rules live in services; SQL lives in repositories.ts.
import type { Transaction } from "kysely";
import type { Chassis } from "#shared/chassis.ts";
import type { DB } from "#shared/db.ts";
import { decodeCursor, encodeCursor, invalid, limitOf, newId, Problem } from "#shared/http.ts";
import {
  ballots,
  conflicts,
  outbox,
  submissions,
  teams,
  users,
  type UserRow,
  type Tx,
} from "./repositories.ts";
import type { RequestContext, Services } from "./services/context.ts";
import {
  declareConflict,
  getRating,
  putRating,
  withdrawRating,
} from "./services/evaluation-service.ts";
import {
  createJam,
  extendDeadline,
  jamView,
  listJams,
  loadJam,
  transition,
  type CreateJamInput,
  type ExtendBy,
} from "./services/jam-service.ts";
import { leaderboard } from "./services/results-service.ts";
import {
  getSubmission,
  listSubmissions,
  putSubmission,
  type PutSubmissionInput,
} from "./services/submission-service.ts";
import {
  addMember,
  createTeam,
  deleteParticipant,
  removeMember,
  teamView,
} from "./services/team-service.ts";
import { createWebhook, type CreateWebhookInput } from "./services/webhook-service.ts";

const userView = (u: UserRow) => ({
  id: u.id,
  handle: u.handle,
  role: u.role,
  judgeType: u.judge_type,
  deleted: u.deleted,
});

export function registerRoutes(s: Services, c: Chassis<UserRow>): void {
  const tx = <T>(fn: (t: Transaction<DB>) => Promise<T>) => s.db.transaction().execute(fn);
  const rc = (traceparent?: string): RequestContext => (traceparent ? { traceparent } : {});
  const me = (u: UserRow | null) => u!;

  c.route(
    "POST",
    "/api/v1/auth/demo-token",
    { schema: "auth.schema.json#/$defs/DemoTokenRequest" },
    async (ctx) => {
      const b = ctx.body as {
        role: UserRow["role"];
        handle: string;
        judgeType?: "staff" | "guest";
      };
      // CS2: judgeType applies only to judges (default staff)
      if (b.judgeType && b.role !== "judge")
        throw invalid("/judgeType", "judgeType applies only to judges");
      // CS5: deleted-* handles are reserved for pseudonyms
      if (b.handle.startsWith("deleted-"))
        throw invalid("/handle", "handles starting with deleted- are reserved for pseudonyms");
      const findOrCreate = async (t: Tx) => {
        const existing = await users.byHandle(t, b.handle);
        if (existing) {
          if (existing.role !== b.role)
            throw new Problem(
              409,
              "handle-taken",
              // never echo the handle: problem bodies can be stored (CS5, security review M2)
              `the handle is used by a ${existing.role}`,
            );
          if (b.judgeType && existing.judge_type !== b.judgeType) {
            await users.setJudgeType(t, existing.id, b.judgeType);
            return { ...existing, judge_type: b.judgeType };
          }
          return existing;
        }
        const u: UserRow = {
          id: newId("usr"),
          handle: b.handle,
          role: b.role,
          judge_type: b.role === "judge" ? (b.judgeType ?? "staff") : null,
          deleted: false,
        };
        await users.insert(t, u);
        return u;
      };
      // a concurrent login that created the user first is found by the second attempt
      const user = await tx(findOrCreate).catch((e: unknown) => {
        if (e instanceof Problem && e.code === "concurrent-modification") return tx(findOrCreate);
        throw e;
      });
      return {
        status: 200,
        body: {
          accessToken: c.issuer().issue(user.id, user.role, user.handle),
          tokenType: "Bearer",
          expiresIn: 3600,
          user: userView(user),
        },
      };
    },
  );

  c.route(
    "POST",
    "/api/v1/jams",
    { schema: "jam-requests.schema.json#/$defs/CreateJam", auth: true },
    async (ctx) => {
      const jam = await tx((t) =>
        createJam(s, t, rc(ctx.traceparent), me(ctx.user), ctx.body as CreateJamInput),
      );
      return { status: 201, body: jam, headers: { location: `/api/v1/jams/${jam.slug}` } };
    },
  );
  c.route("GET", "/api/v1/jams", {}, async (ctx) => {
    const page = await tx((t) =>
      listJams(
        s,
        t,
        rc(ctx.traceparent),
        ctx.user,
        decodeCursor(ctx.query.cursor, "jams"),
        limitOf(ctx.query.limit),
      ),
    );
    return {
      status: 200,
      body: { data: page.data, nextCursor: encodeCursor(page.lastKey, "jams") },
    };
  });
  c.route("GET", "/api/v1/jams/:slug", {}, async (ctx) => ({
    status: 200,
    body: await tx(async (t) =>
      jamView(t, await loadJam(s, t, rc(ctx.traceparent), ctx.params.slug!), ctx.user),
    ),
  }));
  c.route(
    "POST",
    "/api/v1/jams/:slug/webhooks",
    { schema: "webhook.schema.json#/$defs/CreateWebhook", auth: true },
    async (ctx) => {
      const hook = await tx((t) =>
        createWebhook(
          s,
          t,
          rc(ctx.traceparent),
          me(ctx.user),
          ctx.params.slug!,
          ctx.body as CreateWebhookInput,
        ),
      );
      return {
        status: 201,
        body: hook,
        headers: { location: `/api/v1/jams/${hook.jamSlug}/webhooks/${hook.id}` },
      };
    },
  );
  c.route(
    "POST",
    "/api/v1/jams/:slug/phase-transitions",
    { schema: "jam-requests.schema.json#/$defs/PhaseTransition", auth: true },
    async (ctx) => ({
      status: 200,
      body: await tx((t) =>
        transition(
          s,
          t,
          rc(ctx.traceparent),
          me(ctx.user),
          ctx.params.slug!,
          (ctx.body as { to: string }).to,
        ),
      ),
    }),
  );
  c.route(
    "POST",
    "/api/v1/jams/:slug/deadline-extensions",
    { schema: "jam-requests.schema.json#/$defs/DeadlineExtension", auth: true },
    async (ctx) => {
      const b = ctx.body as { extendBy: ExtendBy; reason: string };
      return {
        status: 200,
        body: await tx((t) =>
          extendDeadline(
            s,
            t,
            rc(ctx.traceparent),
            me(ctx.user),
            ctx.params.slug!,
            b.extendBy,
            b.reason,
          ),
        ),
      };
    },
  );

  c.route(
    "POST",
    "/api/v1/jams/:slug/teams",
    { schema: "team.schema.json#/$defs/CreateTeam", auth: true },
    async (ctx) => {
      const team = await tx((t) =>
        createTeam(
          s,
          t,
          rc(ctx.traceparent),
          me(ctx.user),
          ctx.params.slug!,
          (ctx.body as { name: string }).name,
        ),
      );
      return { status: 201, body: team, headers: { location: `/api/v1/teams/${team.id}` } };
    },
  );
  c.route("GET", "/api/v1/teams/:teamId", {}, async (ctx) => ({
    status: 200,
    body: await tx((t) => teamView(t, ctx.params.teamId!)),
  }));
  c.route(
    "POST",
    "/api/v1/teams/:teamId/members",
    { schema: "team.schema.json#/$defs/AddMember", auth: true },
    async (ctx) => ({
      status: 200,
      body: await tx((t) =>
        addMember(
          s,
          t,
          rc(ctx.traceparent),
          me(ctx.user),
          ctx.params.teamId!,
          (ctx.body as { participantId: string }).participantId,
        ),
      ),
    }),
  );
  c.route("DELETE", "/api/v1/teams/:teamId/members/:participantId", { auth: true }, async (ctx) => {
    await tx((t) =>
      removeMember(
        s,
        t,
        rc(ctx.traceparent),
        me(ctx.user),
        ctx.params.teamId!,
        ctx.params.participantId!,
      ),
    );
    return { status: 204 };
  });

  c.route(
    "PUT",
    "/api/v1/jams/:slug/teams/:teamId/submission",
    { schema: "submission.schema.json#/$defs/PutSubmission", auth: true },
    async (ctx) => {
      const { created, submission } = await tx((t) =>
        putSubmission(
          s,
          t,
          rc(ctx.traceparent),
          me(ctx.user),
          ctx.params.slug!,
          ctx.params.teamId!,
          ctx.body as PutSubmissionInput,
        ),
      );
      return created
        ? {
            status: 201,
            body: submission,
            headers: { location: `/api/v1/submissions/${submission.id}` },
          }
        : { status: 200, body: submission };
    },
  );
  c.route("GET", "/api/v1/submissions/:submissionId", {}, async (ctx) => ({
    status: 200,
    body: await tx((t) => getSubmission(s, t, rc(ctx.traceparent), ctx.params.submissionId!)),
  }));
  c.route("GET", "/api/v1/jams/:slug/submissions", {}, async (ctx) => {
    const list = `submissions:${ctx.params.slug!}`;
    const page = await tx((t) =>
      listSubmissions(
        s,
        t,
        rc(ctx.traceparent),
        ctx.params.slug!,
        decodeCursor(ctx.query.cursor, list),
        limitOf(ctx.query.limit),
      ),
    );
    return { status: 200, body: { data: page.data, nextCursor: encodeCursor(page.lastKey, list) } };
  });

  c.route("GET", "/api/v1/submissions/:submissionId/ratings/me", { auth: true }, async (ctx) => ({
    status: 200,
    body: await tx((t) => getRating(t, me(ctx.user), ctx.params.submissionId!)),
  }));
  c.route(
    "PUT",
    "/api/v1/submissions/:submissionId/ratings/me",
    { schema: "rating.schema.json#/$defs/PutRating", auth: true },
    async (ctx) => {
      const { created, rating } = await tx((t) =>
        putRating(
          s,
          t,
          rc(ctx.traceparent),
          me(ctx.user),
          ctx.params.submissionId!,
          (ctx.body as { scores: Record<string, number> }).scores,
        ),
      );
      return { status: created ? 201 : 200, body: rating };
    },
  );
  c.route("DELETE", "/api/v1/submissions/:submissionId/ratings/me", { auth: true }, async (ctx) => {
    await tx((t) =>
      withdrawRating(s, t, rc(ctx.traceparent), me(ctx.user), ctx.params.submissionId!),
    );
    return { status: 204 };
  });
  c.route(
    "POST",
    "/api/v1/conflicts",
    { schema: "rating.schema.json#/$defs/DeclareConflict", auth: true },
    async (ctx) => {
      const b = ctx.body as { submissionId: string; reason?: string };
      return {
        status: 201,
        body: await tx((t) =>
          declareConflict(s, t, rc(ctx.traceparent), me(ctx.user), b.submissionId, b.reason),
        ),
      };
    },
  );

  c.route("GET", "/api/v1/jams/:slug/leaderboard", {}, async (ctx) => ({
    status: 200,
    body: await tx(async (t) =>
      leaderboard(t, await loadJam(s, t, rc(ctx.traceparent), ctx.params.slug!)),
    ),
  }));
  c.route("GET", "/api/v1/participants/:participantId", {}, async (ctx) => {
    const u = await users.byId(s.db, ctx.params.participantId!);
    if (!u) throw new Problem(404, "not-found", "participant not found");
    return { status: 200, body: userView(u) };
  });
  c.route("DELETE", "/api/v1/participants/:participantId", { auth: true }, async (ctx) => {
    await tx((t) =>
      deleteParticipant(s, t, rc(ctx.traceparent), me(ctx.user), ctx.params.participantId!),
    );
    return { status: 204 };
  });
}

/** Test-mode views over the same tables (fingerprint and event log). */
export async function fingerprint(s: Services) {
  const db = s.db;
  const subs = await submissions.stats(db);
  const jamsAll = await db.selectFrom("jams").select(["slug", "phase"]).execute();
  return {
    counts: {
      users: await users.count(db),
      jams: jamsAll.length,
      teams: await teams.count(db),
      members: await teams.activeMemberships(db),
      submissions: Number(subs.n),
      lateSubmissions: Number(subs.late),
      aiDeclaredSubmissions: Number(subs.ai),
      ratings: await ballots.count(db),
      conflicts: await conflicts.count(db),
    },
    checksums: {
      phases: jamsAll
        .map((j) => `${j.slug}:${j.phase}`)
        .sort()
        .join(","),
      ratingScoreSum: String(Number((await ballots.stats(db)).sum ?? 0)),
    },
  };
}

export async function events(s: Services, after: number) {
  return (await outbox.after(s.db, after)).map((r) => ({ seq: Number(r.seq), event: r.event }));
}
