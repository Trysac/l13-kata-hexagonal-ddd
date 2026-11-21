// Domain kernel: errors in the ubiquitous language, domain events and the aggregate root base.
// No imports: the domain depends on nothing but the language runtime (Temporal included).

/** Codes are the spec's problem codes (vendor/katajam-spec/openapi/problems.yaml). */
export type RuleCode =
  | "validation-failed"
  | "forbidden"
  | "not-found"
  | "slug-taken"
  | "handle-taken"
  | "invalid-phase-transition"
  | "team-name-taken"
  | "already-in-team"
  | "team-full"
  | "team-registration-closed"
  | "not-team-member"
  | "submissions-not-open"
  | "submission-locked"
  | "ai-declaration-required"
  | "ai-policy-violation"
  | "rating-closed"
  | "self-rating-forbidden"
  | "conflict-of-interest"
  | "conflict-already-declared"
  | "criteria-mismatch"
  | "reserved-criterion-key"
  | "extension-not-allowed"
  | "concurrent-modification";

/** A business rule was violated. Adapters translate the code into their protocol. */
export class DomainError extends Error {
  readonly code: RuleCode;
  readonly pointer: string | undefined;
  constructor(code: RuleCode, message: string, pointer?: string) {
    super(message);
    this.code = code;
    this.pointer = pointer;
  }
}

/** A not-found rule error that names what was not found, so adapters never parse the message. */
export class NotFoundError extends DomainError {
  readonly subject: string;
  constructor(subject: string) {
    super("not-found", `${subject} not found`);
    this.subject = subject;
  }
}

export interface DomainEvent {
  /** Bounded context, as in the published language: jams, teams, submissions, evaluation, results. */
  context: string;
  name: string;
  subject: string;
  data: Record<string, unknown>;
  at: Temporal.Instant;
}

export abstract class AggregateRoot {
  /** Optimistic concurrency version, incremented by the repository on save. */
  version: number;
  private pending: DomainEvent[] = [];

  protected constructor(version: number) {
    this.version = version;
  }

  protected record(event: DomainEvent): void {
    this.pending.push(event);
  }

  /** Events recorded since the last pull, in order; the repository stores them in the outbox. */
  pullEvents(): DomainEvent[] {
    const events = this.pending;
    this.pending = [];
    return events;
  }
}

export const later = (a: Temporal.Instant, b: Temporal.Instant) =>
  Temporal.Instant.compare(a, b) > 0;
export const notBefore = (a: Temporal.Instant, b: Temporal.Instant) =>
  Temporal.Instant.compare(a, b) >= 0;
