// Submission aggregate (I4, I5): one per team, versioned revisions, lateness, AI disclosure.
import { AggregateRoot, DomainError } from "../shared/domain.ts";
import type { Jam } from "../jams/jam.ts";
import type { Team } from "../teams/team.ts";

export interface AiDisclosure {
  readonly used: boolean;
  readonly tools: readonly string[];
  readonly notes?: string;
}

export interface SubmissionContent {
  title: string;
  description: string;
  buildUrl: string;
  sourceUrl: string;
}

export interface SubmissionState extends SubmissionContent {
  id: string;
  jamId: string;
  jamSlug: string;
  teamId: string;
  aiDeclaration: AiDisclosure;
  revision: number;
  late: boolean;
  createdAt: Temporal.Instant;
  updatedAt: Temporal.Instant;
  version: number;
}

export class Submission extends AggregateRoot {
  private readonly s: SubmissionState;

  private constructor(state: SubmissionState) {
    super(state.version);
    this.s = state;
  }

  static rehydrate(state: SubmissionState): Submission {
    return new Submission(state);
  }

  /** First version of the team's submission. */
  static submit(
    id: string,
    jam: Jam,
    team: Team,
    authorId: string,
    content: SubmissionContent,
    decl: AiDisclosure | undefined,
    now: Temporal.Instant,
  ): Submission {
    const late = Submission.check(jam, team, authorId, decl, now);
    const sub = new Submission({
      id,
      jamId: jam.id,
      jamSlug: jam.slug,
      teamId: team.id,
      ...content,
      aiDeclaration: decl ?? { used: false, tools: [] },
      revision: 1,
      late,
      createdAt: now,
      updatedAt: now,
      version: 0,
    });
    sub.recordVersion("SubmissionCreated", now);
    return sub;
  }

  revise(
    jam: Jam,
    team: Team,
    authorId: string,
    content: SubmissionContent,
    decl: AiDisclosure | undefined,
    now: Temporal.Instant,
  ): void {
    const late = Submission.check(jam, team, authorId, decl, now);
    Object.assign(this.s, content, {
      aiDeclaration: decl ?? { used: false, tools: [] },
      late,
      updatedAt: now,
      revision: this.s.revision + 1,
    });
    this.recordVersion("SubmissionRevised", now);
  }

  /** The jam left `running`: the submission is final. */
  lock(at: Temporal.Instant): void {
    this.record({
      context: "submissions",
      name: "SubmissionLocked",
      subject: this.s.id,
      data: { submissionId: this.s.id, jamSlug: this.s.jamSlug, version: this.s.revision },
      at,
    });
  }

  /** Only members of the team may create or change its submission. */
  static assertMayChange(team: Team, authorId: string): void {
    if (!team.isMember(authorId))
      throw new DomainError("not-team-member", "only team members may change the submission");
  }

  private static check(
    jam: Jam,
    team: Team,
    authorId: string,
    decl: AiDisclosure | undefined,
    now: Temporal.Instant,
  ): boolean {
    Submission.assertMayChange(team, authorId);
    const late = jam.submissionLateness(now);
    jam.checkAiDeclaration(decl);
    return late;
  }

  private recordVersion(
    name: "SubmissionCreated" | "SubmissionRevised",
    at: Temporal.Instant,
  ): void {
    this.record({
      context: "submissions",
      name,
      subject: this.s.id,
      data: {
        submissionId: this.s.id,
        teamId: this.s.teamId,
        jamSlug: this.s.jamSlug,
        version: this.s.revision,
        late: this.s.late,
      },
      at,
    });
  }

  get state(): Readonly<SubmissionState> {
    return this.s;
  }
  get id() {
    return this.s.id;
  }
  /** CS1: whether the team declared AI use (decides if ai-usage is rated). */
  get usedAi(): boolean {
    return this.s.aiDeclaration.used;
  }
}
