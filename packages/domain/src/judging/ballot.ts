// Evaluation (I6): one Ballot per (rater, submission), replaceable until judging closes; declared
// conflicts of interest block the rater and withdraw an existing ballot.
import { AggregateRoot, DomainError } from "../shared/domain.ts";
import type { Jam } from "../jams/jam.ts";
import type { Team } from "../teams/team.ts";
import type { Submission } from "../submissions/submission.ts";
import type { User } from "../identity/user.ts";

export type Scores = Readonly<Record<string, number>>;

export interface BallotState {
  submissionId: string;
  raterId: string;
  raterRole: "participant" | "judge";
  weight: number;
  scores: Scores;
  createdAt: Temporal.Instant;
  updatedAt: Temporal.Instant;
  version: number;
}

/** Everything a rating decision needs, loaded by the application. */
export interface RatingContext {
  jam: Jam;
  submission: Submission;
  team: Team;
  rater: User;
  conflicted: boolean;
}

function assertCanRate(ctx: RatingContext): void {
  ctx.jam.assertRatingOpen(ctx.rater.role);
  if (ctx.team.wasEverMember(ctx.rater.id))
    throw new DomainError("self-rating-forbidden", "members may not rate their own submission");
  if (ctx.conflicted)
    throw new DomainError(
      "conflict-of-interest",
      "the rater declared a conflict with this submission",
    );
}

function assertScores(ctx: RatingContext, scores: Scores): void {
  const expected = ctx.jam.expectedCriteria(ctx.submission.usedAi).sort();
  const got = Object.keys(scores).sort();
  if (expected.join(",") !== got.join(","))
    throw new DomainError("criteria-mismatch", `expected scores for: ${expected.join(", ")}`);
  for (const [k, v] of Object.entries(scores)) {
    if (!Number.isInteger(v) || v < 1 || v > 5)
      throw new DomainError("validation-failed", "scores are integers 1-5", `/scores/${k}`);
  }
}

export class Ballot extends AggregateRoot {
  private readonly s: BallotState;

  private constructor(state: BallotState) {
    super(state.version);
    this.s = state;
  }

  static rehydrate(state: BallotState): Ballot {
    return new Ballot(state);
  }

  static cast(ctx: RatingContext, scores: Scores, now: Temporal.Instant): Ballot {
    assertCanRate(ctx);
    assertScores(ctx, scores);
    const b = new Ballot({
      submissionId: ctx.submission.id,
      raterId: ctx.rater.id,
      raterRole: ctx.rater.role as "participant" | "judge",
      weight: ctx.jam.raterWeight(ctx.rater.role),
      scores: { ...scores },
      createdAt: now,
      updatedAt: now,
      version: 0,
    });
    b.recordCast(ctx, false, now);
    return b;
  }

  replace(ctx: RatingContext, scores: Scores, now: Temporal.Instant): void {
    assertCanRate(ctx);
    assertScores(ctx, scores);
    Object.assign(this.s, {
      scores: { ...scores },
      weight: ctx.jam.raterWeight(ctx.rater.role),
      updatedAt: now,
    });
    this.recordCast(ctx, true, now);
  }

  /** The rater withdraws the ballot themself, or a conflict of interest withdraws it. */
  withdraw(jam: Jam, reason: "withdrawn" | "conflict-declared", now: Temporal.Instant): void {
    this.record({
      context: "evaluation",
      name: "RatingWithdrawn",
      subject: this.s.submissionId,
      data: {
        submissionId: this.s.submissionId,
        jamSlug: jam.slug,
        raterId: this.s.raterId,
        reason,
      },
      at: now,
    });
  }

  private recordCast(ctx: RatingContext, replaced: boolean, now: Temporal.Instant): void {
    this.record({
      context: "evaluation",
      name: "RatingCast",
      subject: this.s.submissionId,
      data: {
        submissionId: this.s.submissionId,
        jamSlug: ctx.jam.slug,
        raterId: this.s.raterId,
        raterRole: this.s.raterRole,
        weight: this.s.weight,
        scores: this.s.scores,
        replaced,
      },
      at: now,
    });
  }

  get state(): Readonly<BallotState> {
    return this.s;
  }
}

/** Withdrawing requires the same role and phase as rating (domain §6). */
export function assertCanWithdraw(jam: Jam, rater: User): void {
  jam.assertRatingOpen(rater.role);
}

export interface Conflict {
  readonly id: string;
  readonly submissionId: string;
  readonly raterId: string;
  readonly reason?: string;
  readonly createdAt: Temporal.Instant;
}

export function declareConflict(
  id: string,
  jam: Jam,
  rater: User,
  submissionId: string,
  alreadyDeclared: boolean,
  reason: string | undefined,
  now: Temporal.Instant,
): Conflict {
  jam.assertConflictsOpen(rater.role);
  if (alreadyDeclared) throw new DomainError("conflict-already-declared", "already declared");
  return { id, submissionId, raterId: rater.id, ...(reason ? { reason } : {}), createdAt: now };
}
