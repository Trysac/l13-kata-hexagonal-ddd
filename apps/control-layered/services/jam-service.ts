// Layered control — jams: creation, reads, phase transitions (I1) and the hidden theme (I2).
import { invalid, newId, Problem } from "#shared/http.ts";
import { fromDate, iso, isTimeZone, parseInstant, toDate } from "#shared/time.ts";
import { jams, submissions, type JamRow, type Tx, type UserRow } from "../repositories.ts";
import { emit, type RequestContext, type Services } from "./context.ts";
import { publishResults } from "./results-service.ts";

export const PHASES = [
  "draft",
  "registration",
  "running",
  "submissions_closed",
  "judging",
  "results",
  "archived",
] as const;
export type Phase = (typeof PHASES)[number];
/** CS1: the reserved criterion rated only on submissions that declare AI use. */
export const AI_USAGE_KEY = "ai-usage";

export const phaseIndex = (p: string) => PHASES.indexOf(p as Phase);

export interface CreateJamInput {
  slug: string;
  title: string;
  theme: string;
  timeZone: string;
  maxTeamSize?: number;
  aiPolicy?: string;
  graceMinutes?: number;
  minRatings?: number;
  judgeWeight?: number;
  judgeWeights?: { staff: number; guest: number };
  criteria: { key: string; name: string; weight: number }[];
  aiUsageCriterion?: { enabled: boolean; weight: number };
  schedule: { startsAt: string; submissionDeadline: string; judgingEndsAt: string };
}

export async function jamView(tx: Tx, jam: JamRow, viewer: UserRow | null) {
  const hidden = phaseIndex(jam.phase) < phaseIndex("running") && viewer?.id !== jam.owner_id;
  return {
    id: jam.id,
    slug: jam.slug,
    title: jam.title,
    ownerId: jam.owner_id,
    phase: jam.phase,
    theme: hidden ? null : jam.theme,
    timeZone: jam.time_zone,
    maxTeamSize: jam.max_team_size,
    aiPolicy: jam.ai_policy,
    graceMinutes: jam.grace_minutes,
    minRatings: jam.min_ratings,
    judgeWeight: jam.judge_weight,
    judgeWeights: { staff: jam.judge_weight, guest: jam.judge_weight_guest },
    criteria: await jams.criteria(tx, jam.id),
    ...(jam.ai_usage_enabled !== null && jam.ai_usage_weight !== null
      ? { aiUsageCriterion: { enabled: jam.ai_usage_enabled, weight: jam.ai_usage_weight } }
      : {}),
    schedule: {
      startsAt: iso(fromDate(jam.starts_at)),
      submissionDeadline: iso(fromDate(jam.submission_deadline)),
      judgingEndsAt: iso(fromDate(jam.judging_ends_at)),
    },
    extensions: jam.extensions,
    createdAt: iso(fromDate(jam.created_at)),
  };
}

export async function createJam(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  b: CreateJamInput,
) {
  if (actor.role !== "organizer")
    throw new Problem(403, "forbidden", "only organizers create jams");
  if (await jams.bySlug(tx, b.slug))
    throw new Problem(409, "slug-taken", `slug ${b.slug} is taken`);
  if (!isTimeZone(b.timeZone)) throw invalid("/timeZone", `unknown time zone ${b.timeZone}`);
  const seen = new Set<string>();
  b.criteria.forEach((c, i) => {
    if (seen.has(c.key)) throw invalid(`/criteria/${i}/key`, `duplicate criterion key ${c.key}`);
    if (c.key === AI_USAGE_KEY)
      throw new Problem(422, "reserved-criterion-key", "use aiUsageCriterion to add ai-usage");
    seen.add(c.key);
  });
  const instant = (field: keyof CreateJamInput["schedule"]) => {
    const i = parseInstant(b.schedule[field]);
    if (!i) throw invalid(`/schedule/${field}`, "not a representable RFC 3339 instant");
    return i;
  };
  const startsAt = instant("startsAt");
  const deadline = instant("submissionDeadline");
  const judgingEndsAt = instant("judgingEndsAt");
  const grace = b.graceMinutes ?? 30;
  if (Temporal.Instant.compare(startsAt, deadline) >= 0) {
    throw invalid("/schedule/submissionDeadline", "submissionDeadline must be after startsAt");
  }
  if (Temporal.Instant.compare(deadline.add({ minutes: grace }), judgingEndsAt) >= 0) {
    throw invalid(
      "/schedule/judgingEndsAt",
      "judgingEndsAt must be after submissionDeadline + graceMinutes",
    );
  }
  const now = s.clock.now();
  const row = {
    id: newId("jam"),
    slug: b.slug,
    title: b.title,
    owner_id: actor.id,
    phase: "draft",
    theme: b.theme,
    time_zone: b.timeZone,
    max_team_size: b.maxTeamSize ?? 4,
    ai_policy: b.aiPolicy ?? "disclosed",
    grace_minutes: grace,
    min_ratings: b.minRatings ?? 3,
    // CS2: judgeWeights.staff wins over judgeWeight; guests weigh 3 by default
    judge_weight: b.judgeWeights?.staff ?? b.judgeWeight ?? 2,
    judge_weight_guest: b.judgeWeights?.guest ?? 3,
    ai_usage_enabled: b.aiUsageCriterion?.enabled ?? null,
    ai_usage_weight: b.aiUsageCriterion?.weight ?? null,
    starts_at: toDate(startsAt),
    submission_deadline: toDate(deadline),
    judging_ends_at: toDate(judgingEndsAt),
    created_at: toDate(now),
  };
  await jams.insert(tx, row);
  const ai = b.aiUsageCriterion?.enabled ? b.aiUsageCriterion : null;
  await jams.insertCriteria(tx, row.id, [
    ...b.criteria,
    ...(ai ? [{ key: AI_USAGE_KEY, name: "AI usage", weight: ai.weight }] : []),
  ]);
  const jam = await jams.byId(tx, row.id);
  const view = await jamView(tx, jam, actor);
  await emit(
    tx,
    rc,
    "jams",
    "JamScheduled",
    jam.id,
    {
      jamId: jam.id,
      slug: jam.slug,
      title: jam.title,
      timeZone: jam.time_zone,
      schedule: view.schedule,
    },
    now,
  );
  return view;
}

/** Loads a jam and applies every scheduled transition due at the domain clock (I1). */
export async function loadJam(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  slug: string,
): Promise<JamRow> {
  const jam = await jams.bySlug(tx, slug);
  if (!jam) throw new Problem(404, "not-found", "jam not found");
  return refresh(s, tx, rc, jam);
}

export async function loadJamById(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  id: string,
): Promise<JamRow> {
  return refresh(s, tx, rc, await jams.byId(tx, id));
}

/**
 * The jam a rating command decides on. Due transitions are applied first; then the phase is held and
 * read again, so the jam cannot close between this read and the commit. Lock order: the rating pair,
 * then the phase.
 */
export async function loadJamForRating(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  id: string,
): Promise<JamRow> {
  await loadJamById(s, tx, rc, id);
  await jams.hold(tx, id);
  const jam = await jams.byId(tx, id);
  // judging ended between the two reads: refuse the command; the next read publishes
  return dueTransition(jam, s.clock.now())?.to === "results" ? { ...jam, phase: "results" } : jam;
}

/** The scheduled transition due now, if any. */
function dueTransition(
  jam: JamRow,
  now: Temporal.Instant,
): { to: Phase; at: Temporal.Instant } | null {
  const startsAt = fromDate(jam.starts_at);
  const closeAt = fromDate(jam.submission_deadline).add({ minutes: jam.grace_minutes });
  const judgingEndsAt = fromDate(jam.judging_ends_at);
  if (jam.phase === "registration" && Temporal.Instant.compare(now, startsAt) >= 0)
    return { to: "running", at: startsAt };
  if (jam.phase === "running" && Temporal.Instant.compare(now, closeAt) > 0)
    return { to: "submissions_closed", at: closeAt };
  if (jam.phase === "judging" && Temporal.Instant.compare(now, judgingEndsAt) >= 0)
    return { to: "results", at: judgingEndsAt };
  return null;
}

async function refresh(s: Services, tx: Tx, rc: RequestContext, jam: JamRow): Promise<JamRow> {
  const now = s.clock.now();
  if (!dueTransition(jam, now)) return jam;
  // concurrent requests see the same transition due: the row lock lets one apply it, and the others
  // read the phase it left
  jam = await jams.lock(tx, jam.id);
  for (let due = dueTransition(jam, now); due; due = dueTransition(jam, now))
    jam = await enter(s, tx, rc, jam, due.to, "schedule", due.at);
  return jam;
}

async function enter(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  jam: JamRow,
  to: Phase,
  trigger: "manual" | "schedule",
  at: Temporal.Instant,
): Promise<JamRow> {
  const from = jam.phase;
  const last = jam.last_transition_at ? fromDate(jam.last_transition_at) : null;
  const when = last && Temporal.Instant.compare(at, last) < 0 ? last : at;
  await jams.setPhase(tx, jam.id, to, toDate(when));
  await emit(
    tx,
    rc,
    "jams",
    "JamPhaseChanged",
    jam.id,
    { jamId: jam.id, slug: jam.slug, from, to, trigger },
    when,
  );
  if (to === "running")
    await emit(
      tx,
      rc,
      "jams",
      "ThemeRevealed",
      jam.id,
      { jamId: jam.id, slug: jam.slug, theme: jam.theme },
      when,
    );
  if (from === "running") {
    for (const sub of await submissions.ofJam(tx, jam.id)) {
      await emit(
        tx,
        rc,
        "submissions",
        "SubmissionLocked",
        sub.id,
        { submissionId: sub.id, jamSlug: jam.slug, version: sub.version },
        when,
      );
    }
  }
  const updated = await jams.byId(tx, jam.id);
  if (to === "results") await publishResults(s, tx, rc, updated, when);
  return updated;
}

export async function transition(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  slug: string,
  to: string,
) {
  let jam = await loadJam(s, tx, rc, slug);
  if (actor.id !== jam.owner_id)
    throw new Problem(403, "forbidden", "only the owner changes the jam");
  jam = await jams.lock(tx, jam.id); // two requests must not both enter the next phase
  const next = PHASES[phaseIndex(jam.phase) + 1];
  if (to !== next)
    throw new Problem(
      409,
      "invalid-phase-transition",
      `jam is ${jam.phase}; the next phase is ${next ?? "none"}`,
    );
  jam = await enter(s, tx, rc, jam, to, "manual", s.clock.now());
  jam = await loadJamById(s, tx, rc, jam.id);
  return jamView(tx, jam, actor);
}

export interface ExtendBy {
  days?: number;
  hours?: number;
  minutes?: number;
}

/**
 * CS4: the owner extends the deadline before submissions close; judging moves by the same amount.
 * Days are calendar days in the jam time zone (wall clock kept across DST), then hours and minutes.
 */
export async function extendDeadline(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  slug: string,
  extendBy: ExtendBy,
  reason: string,
) {
  const jam = await loadJam(s, tx, rc, slug);
  if (actor.id !== jam.owner_id)
    throw new Problem(403, "forbidden", "only the owner changes the jam");
  if (phaseIndex(jam.phase) > phaseIndex("running"))
    throw new Problem(409, "extension-not-allowed", `jam is ${jam.phase}`);
  if (!((extendBy.days ?? 0) > 0 || (extendBy.hours ?? 0) > 0 || (extendBy.minutes ?? 0) > 0))
    throw invalid("/extendBy", "an extension needs a unit above zero");
  const shift = (d: Date) =>
    fromDate(d)
      .toZonedDateTimeISO(jam.time_zone)
      .add({ days: extendBy.days ?? 0 })
      .add({ hours: extendBy.hours ?? 0, minutes: extendBy.minutes ?? 0 })
      .toInstant();
  const now = s.clock.now();
  const deadline = shift(jam.submission_deadline);
  const judgingEndsAt = shift(jam.judging_ends_at);
  await jams.extend(tx, jam.id, toDate(deadline), toDate(judgingEndsAt), [
    ...jam.extensions,
    { extendBy, reason, at: iso(now) },
  ]);
  const view = await jamView(tx, await jams.byId(tx, jam.id), actor);
  await emit(
    tx,
    rc,
    "jams",
    "DeadlineExtended",
    jam.id,
    { jamId: jam.id, slug: jam.slug, extendBy, reason, schedule: view.schedule },
    now,
  );
  return view;
}

export async function listJams(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  viewer: UserRow | null,
  beforeSeq: string | null,
  limit: number,
) {
  const rows = await jams.page(tx, beforeSeq, limit);
  const page = rows.slice(0, limit);
  const data = [];
  for (const row of page)
    data.push(await jamView(tx, await loadJamById(s, tx, rc, row.id), viewer));
  return { data, lastKey: rows.length > limit ? String(page[page.length - 1]!.seq) : null };
}
