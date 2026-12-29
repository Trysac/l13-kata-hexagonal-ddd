// Layered control — ratings and conflicts of interest (I6).
import { newId, Problem } from "#shared/http.ts";
import { fromDate, iso, toDate } from "#shared/time.ts";
import {
  ballots,
  conflicts,
  jams,
  submissions,
  teams,
  type JamRow,
  type Tx,
  type UserRow,
} from "../repositories.ts";
import { emit, type RequestContext, type Services } from "./context.ts";
import { AI_USAGE_KEY, loadJamForRating, phaseIndex } from "./jam-service.ts";

async function loadSubmission(s: Services, tx: Tx, rc: RequestContext, id: string) {
  const sub = await submissions.byId(tx, id);
  if (!sub) throw new Problem(404, "not-found", "submission not found");
  return { sub, jam: await loadJamForRating(s, tx, rc, sub.jam_id) };
}

function assertCanRate(actor: UserRow, jam: JamRow) {
  if (actor.role === "organizer") throw new Problem(403, "forbidden", "organizers do not rate");
  if (jam.phase !== "judging") throw new Problem(409, "rating-closed", `jam is ${jam.phase}`);
}

async function ratingView(tx: Tx, submissionId: string, raterId: string) {
  const b = await ballots.get(tx, submissionId, raterId);
  if (!b) throw new Problem(404, "not-found", "rating not found");
  return {
    submissionId,
    raterId,
    raterRole: b.rater_role,
    weight: b.weight,
    scores: await ballots.scores(tx, submissionId, raterId),
    createdAt: iso(fromDate(b.created_at)),
    updatedAt: iso(fromDate(b.updated_at)),
  };
}

export async function putRating(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  submissionId: string,
  scores: Record<string, number>,
) {
  await ballots.takeTurn(tx, submissionId, actor.id);
  const { sub, jam } = await loadSubmission(s, tx, rc, submissionId);
  assertCanRate(actor, jam);
  if (await teams.everMember(tx, sub.team_id, actor.id)) {
    throw new Problem(403, "self-rating-forbidden", "members may not rate their own submission");
  }
  if (await conflicts.exists(tx, sub.id, actor.id)) {
    throw new Problem(
      403,
      "conflict-of-interest",
      "the rater declared a conflict with this submission",
    );
  }
  const expected = (await jams.criteria(tx, jam.id))
    .map((c) => c.key)
    .filter((k) => k !== AI_USAGE_KEY || sub.ai_used)
    .sort();
  if (expected.join(",") !== Object.keys(scores).sort().join(",")) {
    throw new Problem(422, "criteria-mismatch", `expected scores for: ${expected.join(", ")}`);
  }
  const previous = await ballots.get(tx, sub.id, actor.id);
  const now = s.clock.now();
  // CS2: a judge weighs what the jam gives their judge type at the time of rating
  const weight =
    actor.role !== "judge"
      ? 1
      : actor.judge_type === "guest"
        ? jam.judge_weight_guest
        : jam.judge_weight;
  await ballots.upsert(
    tx,
    {
      submission_id: sub.id,
      rater_id: actor.id,
      rater_role: actor.role as "participant" | "judge",
      weight,
      created_at: previous?.created_at ?? toDate(now),
      updated_at: toDate(now),
    },
    scores,
  );
  await emit(
    tx,
    rc,
    "evaluation",
    "RatingCast",
    sub.id,
    {
      submissionId: sub.id,
      jamSlug: jam.slug,
      raterId: actor.id,
      raterRole: actor.role,
      weight,
      scores,
      replaced: Boolean(previous),
    },
    now,
  );
  return { created: !previous, rating: await ratingView(tx, sub.id, actor.id) };
}

export async function getRating(tx: Tx, actor: UserRow, submissionId: string) {
  if (!(await submissions.byId(tx, submissionId)))
    throw new Problem(404, "not-found", "submission not found");
  return ratingView(tx, submissionId, actor.id);
}

export async function withdrawRating(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  submissionId: string,
) {
  await ballots.takeTurn(tx, submissionId, actor.id);
  const { sub, jam } = await loadSubmission(s, tx, rc, submissionId);
  assertCanRate(actor, jam);
  if (!(await ballots.remove(tx, sub.id, actor.id)))
    throw new Problem(404, "not-found", "rating not found");
  await emit(
    tx,
    rc,
    "evaluation",
    "RatingWithdrawn",
    sub.id,
    { submissionId: sub.id, jamSlug: jam.slug, raterId: actor.id, reason: "withdrawn" },
    s.clock.now(),
  );
}

export async function declareConflict(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  submissionId: string,
  reason: string | undefined,
) {
  if (actor.role === "organizer") throw new Problem(403, "forbidden", "organizers do not rate");
  await ballots.takeTurn(tx, submissionId, actor.id);
  const { sub, jam } = await loadSubmission(s, tx, rc, submissionId);
  if (phaseIndex(jam.phase) >= phaseIndex("results"))
    throw new Problem(409, "rating-closed", `jam is ${jam.phase}`);
  if (await conflicts.exists(tx, sub.id, actor.id))
    throw new Problem(409, "conflict-already-declared", "already declared");
  const now = s.clock.now();
  const id = newId("coi");
  await conflicts.insert(tx, {
    id,
    submission_id: sub.id,
    rater_id: actor.id,
    reason: reason ?? null,
    created_at: toDate(now),
  });
  if (await ballots.remove(tx, sub.id, actor.id)) {
    await emit(
      tx,
      rc,
      "evaluation",
      "RatingWithdrawn",
      sub.id,
      { submissionId: sub.id, jamSlug: jam.slug, raterId: actor.id, reason: "conflict-declared" },
      now,
    );
  }
  return {
    id,
    submissionId: sub.id,
    raterId: actor.id,
    ...(reason ? { reason } : {}),
    createdAt: iso(now),
  };
}
