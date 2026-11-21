// Jam aggregate: schedule, phases (I1), hidden theme (I2), the submission window (I4) and the
// evaluation window and weights (I6). It never reads a clock: callers pass `now`.
import { AggregateRoot, DomainError, later, notBefore } from "../shared/domain.ts";
import type { Role, User } from "../identity/user.ts";
import { before, linearPhasePolicy, type Phase, type PhasePolicy } from "./phase.ts";

export type AiPolicy = "allowed" | "disclosed" | "forbidden";

export interface Criterion {
  readonly key: string;
  readonly name: string;
  readonly weight: number;
}

/** CS1: the reserved criterion rated only on submissions that declare AI use. */
export const AI_USAGE_KEY = "ai-usage";

export interface AiUsageCriterion {
  readonly enabled: boolean;
  readonly weight: number;
}

/** CS2: rating weight per judge type. */
export interface JudgeWeights {
  readonly staff: number;
  readonly guest: number;
}

/** CS2: guests weigh 3 unless the jam says otherwise. */
export const GUEST_JUDGE_DEFAULT_WEIGHT = 3;

export interface Schedule {
  readonly startsAt: Temporal.Instant;
  readonly submissionDeadline: Temporal.Instant;
  readonly judgingEndsAt: Temporal.Instant;
}

/** CS4: an extension; days are calendar days in the jam time zone, hours and minutes exact. */
export interface ExtendBy {
  readonly days?: number;
  readonly hours?: number;
  readonly minutes?: number;
}

/** CS4: one applied extension. */
export interface DeadlineExtension {
  readonly extendBy: ExtendBy;
  readonly reason: string;
  readonly at: Temporal.Instant;
}

export interface JamState {
  id: string;
  slug: string;
  title: string;
  ownerId: string;
  phase: Phase;
  theme: string;
  timeZone: string;
  maxTeamSize: number;
  aiPolicy: AiPolicy;
  graceMinutes: number;
  minRatings: number;
  judgeWeights: JudgeWeights;
  criteria: Criterion[];
  aiUsageCriterion: AiUsageCriterion | null;
  schedule: Schedule;
  extensions: DeadlineExtension[];
  lastTransitionAt: Temporal.Instant | null;
  createdAt: Temporal.Instant;
  version: number;
}

export interface Transition {
  readonly from: Phase;
  readonly to: Phase;
  readonly at: Temporal.Instant;
}

export interface NewJam {
  slug: string;
  title: string;
  theme: string;
  timeZone: string;
  maxTeamSize?: number;
  aiPolicy?: AiPolicy;
  graceMinutes?: number;
  minRatings?: number;
  judgeWeight?: number;
  judgeWeights?: JudgeWeights;
  criteria: Criterion[];
  aiUsageCriterion?: AiUsageCriterion;
  schedule: Schedule;
}

const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;

function isTimeZone(tz: string): boolean {
  try {
    Temporal.Now.zonedDateTimeISO(tz);
    return true;
  } catch {
    return false;
  }
}

export class Jam extends AggregateRoot {
  private readonly s: JamState;

  private constructor(state: JamState) {
    super(state.version);
    this.s = state;
  }

  static rehydrate(state: JamState): Jam {
    return new Jam(state);
  }

  static schedule(id: string, ownerId: string, input: NewJam, now: Temporal.Instant): Jam {
    if (!SLUG.test(input.slug)) throw new DomainError("validation-failed", "invalid slug", "/slug");
    if (!isTimeZone(input.timeZone))
      throw new DomainError(
        "validation-failed",
        `unknown time zone ${input.timeZone}`,
        "/timeZone",
      );
    const keys = new Set<string>();
    input.criteria.forEach((c, i) => {
      if (keys.has(c.key))
        throw new DomainError(
          "validation-failed",
          `duplicate criterion key ${c.key}`,
          `/criteria/${i}/key`,
        );
      if (c.key === AI_USAGE_KEY)
        throw new DomainError("reserved-criterion-key", "use aiUsageCriterion to add ai-usage");
      keys.add(c.key);
    });
    const grace = input.graceMinutes ?? 30;
    const { startsAt, submissionDeadline, judgingEndsAt } = input.schedule;
    if (notBefore(startsAt, submissionDeadline)) {
      throw new DomainError(
        "validation-failed",
        "submissionDeadline must be after startsAt",
        "/schedule/submissionDeadline",
      );
    }
    if (notBefore(submissionDeadline.add({ minutes: grace }), judgingEndsAt)) {
      throw new DomainError(
        "validation-failed",
        "judgingEndsAt must be after submissionDeadline + graceMinutes",
        "/schedule/judgingEndsAt",
      );
    }
    const jam = new Jam({
      id,
      slug: input.slug,
      title: input.title,
      ownerId,
      phase: "draft",
      theme: input.theme,
      timeZone: input.timeZone,
      maxTeamSize: input.maxTeamSize ?? 4,
      aiPolicy: input.aiPolicy ?? "disclosed",
      graceMinutes: grace,
      minRatings: input.minRatings ?? 3,
      judgeWeights: {
        staff: input.judgeWeights?.staff ?? input.judgeWeight ?? 2,
        guest: input.judgeWeights?.guest ?? GUEST_JUDGE_DEFAULT_WEIGHT,
      },
      criteria: [
        ...input.criteria.map((c) => ({ ...c })),
        ...(input.aiUsageCriterion?.enabled
          ? [{ key: AI_USAGE_KEY, name: "AI usage", weight: input.aiUsageCriterion.weight }]
          : []),
      ],
      aiUsageCriterion: input.aiUsageCriterion ? { ...input.aiUsageCriterion } : null,
      schedule: input.schedule,
      extensions: [],
      lastTransitionAt: null,
      createdAt: now,
      version: 0,
    });
    jam.record({
      context: "jams",
      name: "JamScheduled",
      subject: id,
      data: {
        jamId: id,
        slug: input.slug,
        title: input.title,
        timeZone: input.timeZone,
        schedule: jam.scheduleView(),
      },
      at: now,
    });
    return jam;
  }

  get state(): Readonly<JamState> {
    return this.s;
  }
  get id() {
    return this.s.id;
  }
  get slug() {
    return this.s.slug;
  }
  get phase() {
    return this.s.phase;
  }

  scheduleView() {
    const f = (i: Temporal.Instant) =>
      i.round({ smallestUnit: "second", roundingMode: "floor" }).toString();
    return {
      startsAt: f(this.s.schedule.startsAt),
      submissionDeadline: f(this.s.schedule.submissionDeadline),
      judgingEndsAt: f(this.s.schedule.judgingEndsAt),
    };
  }

  private get closesAt(): Temporal.Instant {
    return this.s.schedule.submissionDeadline.add({ minutes: this.s.graceMinutes });
  }

  /** I1: applies every scheduled transition due at `now` (cascading), in order. */
  refresh(now: Temporal.Instant): Transition[] {
    const done: Transition[] = [];
    for (;;) {
      const { phase, schedule } = this.s;
      if (phase === "registration" && notBefore(now, schedule.startsAt))
        done.push(this.enter("running", "schedule", schedule.startsAt));
      else if (phase === "running" && later(now, this.closesAt))
        done.push(this.enter("submissions_closed", "schedule", this.closesAt));
      else if (phase === "judging" && notBefore(now, schedule.judgingEndsAt))
        done.push(this.enter("results", "schedule", schedule.judgingEndsAt));
      else return done;
    }
  }

  /** Manual transition by the owner to the next phase only; scheduled ones due afterwards follow. */
  advance(
    actorId: string,
    to: Phase,
    now: Temporal.Instant,
    policy: PhasePolicy = linearPhasePolicy,
  ): Transition[] {
    this.assertOwner(actorId);
    policy.assertManualTransition(this.s.phase, to);
    return [this.enter(to, "manual", now), ...this.refresh(now)];
  }

  private enter(to: Phase, trigger: "manual" | "schedule", at: Temporal.Instant): Transition {
    const from = this.s.phase;
    const last = this.s.lastTransitionAt;
    const when = last && later(last, at) ? last : at; // event times never go back (domain §9.1)
    this.s.phase = to;
    this.s.lastTransitionAt = when;
    this.record({
      context: "jams",
      name: "JamPhaseChanged",
      subject: this.s.id,
      data: { jamId: this.s.id, slug: this.s.slug, from, to, trigger },
      at: when,
    });
    if (to === "running") {
      this.record({
        context: "jams",
        name: "ThemeRevealed",
        subject: this.s.id,
        data: { jamId: this.s.id, slug: this.s.slug, theme: this.s.theme },
        at: when,
      });
    }
    return { from, to, at: when };
  }

  /**
   * CS4: the owner extends the submission deadline before submissions close; every later instant
   * moves by the same amount (days keep the wall clock of the jam time zone), startsAt does not.
   * Callers refresh the jam first, so a jam past its grace period is already submissions_closed.
   */
  extendDeadline(actorId: string, extendBy: ExtendBy, reason: string, now: Temporal.Instant): void {
    this.assertOwner(actorId);
    if (this.s.phase !== "draft" && this.s.phase !== "registration" && this.s.phase !== "running")
      throw new DomainError("extension-not-allowed", `jam is ${this.s.phase}`);
    const units = [extendBy.days, extendBy.hours, extendBy.minutes];
    if (units.some((u) => u !== undefined && (!Number.isInteger(u) || u < 0)))
      throw new DomainError("validation-failed", "extension units are whole numbers", "/extendBy");
    if (!units.some((u) => (u ?? 0) > 0))
      throw new DomainError(
        "validation-failed",
        "an extension needs a unit above zero",
        "/extendBy",
      );
    const shift = (i: Temporal.Instant) =>
      i
        .toZonedDateTimeISO(this.s.timeZone)
        .add({ days: extendBy.days ?? 0 })
        .add({ hours: extendBy.hours ?? 0, minutes: extendBy.minutes ?? 0 })
        .toInstant();
    const { startsAt, submissionDeadline, judgingEndsAt } = this.s.schedule;
    this.s.schedule = {
      startsAt,
      submissionDeadline: shift(submissionDeadline),
      judgingEndsAt: shift(judgingEndsAt),
    };
    const record = { extendBy: { ...extendBy }, reason, at: now };
    this.s.extensions = [...this.s.extensions, record];
    this.record({
      context: "jams",
      name: "DeadlineExtended",
      subject: this.s.id,
      data: {
        jamId: this.s.id,
        slug: this.s.slug,
        extendBy: { ...extendBy },
        reason,
        schedule: this.scheduleView(),
      },
      at: now,
    });
  }

  /** The instant of the last transition (used to stamp locks and the result sheet). */
  get lastTransitionAt(): Temporal.Instant {
    return this.s.lastTransitionAt ?? this.s.createdAt;
  }

  assertOwner(actorId: string): void {
    if (actorId !== this.s.ownerId)
      throw new DomainError("forbidden", "only the owner changes the jam");
  }

  /** I2: the theme stays hidden for everyone but the owner until the jam is running. */
  themeFor(viewerId: string | null): string | null {
    return before(this.s.phase, "running") && viewerId !== this.s.ownerId ? null : this.s.theme;
  }

  /** I3: teams change only during registration or running. */
  assertTeamsOpen(): void {
    if (this.s.phase !== "registration" && this.s.phase !== "running") {
      throw new DomainError("team-registration-closed", `jam is ${this.s.phase}`);
    }
  }

  /** I4: returns whether a submission accepted at `now` is late, or throws when it is not accepted. */
  submissionLateness(now: Temporal.Instant): boolean {
    if (before(this.s.phase, "running"))
      throw new DomainError("submissions-not-open", `jam is ${this.s.phase}`);
    if (this.s.phase !== "running")
      throw new DomainError("submission-locked", "the deadline and the grace period are over");
    return later(now, this.s.schedule.submissionDeadline);
  }

  /** I5 */
  checkAiDeclaration(decl: { used: boolean; tools: readonly string[] } | undefined): void {
    if (this.s.aiPolicy === "disclosed" && !decl)
      throw new DomainError("ai-declaration-required", "this jam requires an AI usage declaration");
    if (this.s.aiPolicy === "forbidden" && decl && (decl.used || decl.tools.length > 0)) {
      throw new DomainError("ai-policy-violation", "this jam forbids the use of AI tools");
    }
  }

  /** I6: only judges and participants rate, only during judging. */
  assertRatingOpen(role: Role): void {
    if (role === "organizer") throw new DomainError("forbidden", "organizers do not rate");
    if (this.s.phase !== "judging")
      throw new DomainError("rating-closed", `jam is ${this.s.phase}`);
  }

  assertConflictsOpen(role: Role): void {
    if (role === "organizer") throw new DomainError("forbidden", "organizers do not rate");
    if (!before(this.s.phase, "results"))
      throw new DomainError("rating-closed", `jam is ${this.s.phase}`);
  }

  /** I6 + CS2: participants weigh 1; judges weigh what the jam gives their judge type. */
  raterWeight(rater: User): number {
    if (rater.role !== "judge") return 1;
    return rater.judgeType === "guest" ? this.s.judgeWeights.guest : this.s.judgeWeights.staff;
  }

  /** I6: the scores must cover exactly the jam's criteria; CS1: ai-usage only when AI was used. */
  expectedCriteria(usedAi: boolean): string[] {
    return this.s.criteria.map((c) => c.key).filter((k) => k !== AI_USAGE_KEY || usedAi);
  }

  get isPublished(): boolean {
    return !before(this.s.phase, "results");
  }
}
