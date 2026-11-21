// Read models returned by the use cases: the shapes of the published contract, independent of the
// delivery mechanism (REST serializes them as JSON; GraphQL resolves fields from them).
import type { Jam } from "#domain/jams/jam.ts";
import type { Team } from "#domain/teams/team.ts";
import type { Submission } from "#domain/submissions/submission.ts";
import type { BallotState } from "#domain/judging/ballot.ts";

export const instant = (i: Temporal.Instant) =>
  i.round({ smallestUnit: "second", roundingMode: "floor" }).toString();

export function jamView(jam: Jam, viewerId: string | null) {
  const s = jam.state;
  return {
    id: s.id,
    slug: s.slug,
    title: s.title,
    ownerId: s.ownerId,
    phase: s.phase,
    theme: jam.themeFor(viewerId),
    timeZone: s.timeZone,
    maxTeamSize: s.maxTeamSize,
    aiPolicy: s.aiPolicy,
    graceMinutes: s.graceMinutes,
    minRatings: s.minRatings,
    judgeWeight: s.judgeWeights.staff,
    judgeWeights: { ...s.judgeWeights },
    criteria: s.criteria.map((c) => ({ key: c.key, name: c.name, weight: c.weight })),
    ...(s.aiUsageCriterion ? { aiUsageCriterion: { ...s.aiUsageCriterion } } : {}),
    schedule: jam.scheduleView(),
    extensions: s.extensions.map((e) => ({
      extendBy: { ...e.extendBy },
      reason: e.reason,
      at: instant(e.at),
    })),
    createdAt: instant(s.createdAt),
  };
}
export type JamView = ReturnType<typeof jamView>;

export function teamView(team: Team, handles: Map<string, string>) {
  const s = team.state;
  return {
    id: s.id,
    jamSlug: s.jamSlug,
    name: s.name,
    captainId: s.captainId,
    members: s.members.map((m) => ({
      participantId: m.participantId,
      handle: handles.get(m.participantId) ?? "",
      joinedAt: instant(m.joinedAt),
    })),
    createdAt: instant(s.createdAt),
  };
}
export type TeamView = ReturnType<typeof teamView>;

export function submissionView(
  sub: Submission,
  jam: Jam,
  teamName: string,
  cover: (title: string) => string | null,
) {
  const s = sub.state;
  return {
    id: s.id,
    jamSlug: s.jamSlug,
    teamId: s.teamId,
    teamName,
    title: s.title,
    description: s.description,
    buildUrl: s.buildUrl,
    sourceUrl: s.sourceUrl,
    aiDeclaration: {
      used: s.aiDeclaration.used,
      tools: [...s.aiDeclaration.tools],
      ...(s.aiDeclaration.notes !== undefined ? { notes: s.aiDeclaration.notes } : {}),
    },
    version: s.revision,
    late: s.late,
    status: jam.phase === "running" ? "open" : "locked",
    coverSvg: cover(s.title),
    createdAt: instant(s.createdAt),
    updatedAt: instant(s.updatedAt),
  };
}
export type SubmissionView = ReturnType<typeof submissionView>;

export function ratingView(b: Readonly<BallotState>) {
  return {
    submissionId: b.submissionId,
    raterId: b.raterId,
    raterRole: b.raterRole,
    weight: b.weight,
    scores: { ...b.scores },
    createdAt: instant(b.createdAt),
    updatedAt: instant(b.updatedAt),
  };
}
export type RatingView = ReturnType<typeof ratingView>;
