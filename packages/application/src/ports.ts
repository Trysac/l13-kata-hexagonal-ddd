// Driven ports of the application. Every port has a contract suite (packages/application/test/
// contracts) that runs against every adapter: memory and SQL (PGlite now, PostgreSQL in the
// Docker phase).
import type { User } from "#domain/identity/user.ts";
import type { Jam } from "#domain/jams/jam.ts";
import type { Team } from "#domain/teams/team.ts";
import type { Submission } from "#domain/submissions/submission.ts";
import type { Ballot, BallotState, Conflict } from "#domain/judging/ballot.ts";
import type { ResultSheet } from "#domain/results/result-sheet.ts";
import type { WebhookSubscription } from "#domain/notifications/webhook-subscription.ts";
import type { DomainEvent } from "#domain/shared/domain.ts";

export interface Clock {
  now(): Temporal.Instant;
}

export interface IdGenerator {
  next(prefix: string): string;
}

/** CS3: unguessable webhook secrets (at least 32 characters). */
export interface SecretGenerator {
  generate(): string;
}

/** CS5: SHA-256 of a text as lowercase hex (the pseudonym of a deleted profile derives from it). */
export interface Hasher {
  sha256Hex(text: string): string;
}

export interface Page<T> {
  items: T[];
  /** Opaque key of the last item when more items follow; the REST adapter signs it. */
  lastKey: string | null;
  /** Key of each item, in order: paging after `keys[i]` continues with item i + 1 (GraphQL edge cursors). */
  keys: string[];
}

export interface UserRepository {
  byId(id: string): Promise<User | null>;
  /** Batch read (one query in SQL); unknown ids are skipped, order is not guaranteed. */
  byIds(ids: readonly string[]): Promise<User[]>;
  byHandle(handle: string): Promise<User | null>;
  add(user: User): Promise<void>;
  /** CS2: a judge's type can change when the handle is claimed again. */
  update(user: User): Promise<void>;
  /** CS5: replaces the profile by its pseudonymized form (the old handle is gone and free) and stores the event in the outbox. */
  erase(user: User, event: DomainEvent): Promise<void>;
}

/** `save` checks the aggregate version (409 concurrent-modification) and stores its pending events in the outbox, in the same transaction. */
export interface JamRepository {
  /**
   * Keeps the jam as it is until the unit ends: saving it waits for every holder. Holders do not
   * wait for each other. Read the jam after this call, and do not save it while holding it.
   */
  hold(id: string): Promise<void>;
  bySlug(slug: string): Promise<Jam | null>;
  byId(id: string): Promise<Jam>;
  /** Newest first (creation order). */
  page(afterKey: string | null, limit: number): Promise<Page<Jam>>;
  save(jam: Jam): Promise<void>;
}

export interface TeamRepository {
  byId(id: string): Promise<Team | null>;
  /** Batch read (one query in SQL); unknown ids are skipped, order is not guaranteed. */
  byIds(ids: readonly string[]): Promise<Team[]>;
  activeTeamOf(jamId: string, participantId: string): Promise<string | null>;
  /** CS5: teams the participant is or ever was a member of, oldest first. */
  ofParticipant(participantId: string): Promise<Team[]>;
  nameTaken(jamId: string, name: string): Promise<boolean>;
  save(team: Team): Promise<void>;
}

export interface SubmissionRepository {
  byId(id: string): Promise<Submission | null>;
  byTeam(teamId: string): Promise<Submission | null>;
  /** Oldest first (creation order). */
  ofJam(jamId: string): Promise<Submission[]>;
  page(jamId: string, afterKey: string | null, limit: number): Promise<Page<Submission>>;
  save(submission: Submission): Promise<void>;
}

export interface BallotRepository {
  /**
   * Makes the rating commands of one (submission, rater) pair take turns until their unit ends.
   * Call it before reading anything they decide on. Lock order: the pair, then the jam (`hold`).
   */
  takeTurn(submissionId: string, raterId: string): Promise<void>;
  get(submissionId: string, raterId: string): Promise<Ballot | null>;
  ofJam(jamId: string): Promise<BallotState[]>;
  /** Ratings per submission of the jam, without loading them (provisional leaderboard). */
  countsOfJam(jamId: string): Promise<ReadonlyMap<string, number>>;
  save(ballot: Ballot): Promise<void>;
  /** Removes the ballot and stores its pending events (the withdrawal). */
  remove(ballot: Ballot): Promise<void>;
}

export interface ConflictRepository {
  exists(submissionId: string, raterId: string): Promise<boolean>;
  add(conflict: Conflict): Promise<void>;
}

export interface ResultsRepository {
  get(jamId: string): Promise<ResultSheet | null>;
  save(sheet: ResultSheet): Promise<void>;
}

/** CS3: webhook subscriptions of a jam, secret included (the notifier signs with it). */
export interface WebhookRepository {
  add(subscription: WebhookSubscription): Promise<void>;
  /** Oldest first (creation order). */
  ofJam(jamSlug: string): Promise<WebhookSubscription[]>;
}

export interface Repositories {
  users: UserRepository;
  jams: JamRepository;
  teams: TeamRepository;
  submissions: SubmissionRepository;
  ballots: BallotRepository;
  conflicts: ConflictRepository;
  results: ResultsRepository;
  webhooks: WebhookRepository;
}

export interface UnitContext {
  /** W3C trace context of the request; copied into every event of the unit. */
  traceparent?: string;
}

/** One transaction: all or nothing, events included (transactional outbox). */
export interface UnitOfWork {
  run<T>(ctx: UnitContext, work: (r: Repositories) => Promise<T>): Promise<T>;
}

/** An event as stored in the outbox, with its CloudEvent envelope. */
export interface StoredEvent {
  seq: number;
  event: Record<string, unknown>;
}

/** One signed webhook request, to be saved and sent. */
export interface NewDelivery {
  webhookId: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  at: string;
}

export interface SavedDelivery extends NewDelivery {
  seq: string;
  attempts: number;
}

/** The saved deliveries, until a receiver accepts them or the attempts run out. */
export interface DeliveryLog {
  /** The webhooks that have a delivery due. */
  receivers(now: Date): Promise<string[]>;
  /** The oldest due deliveries of one webhook, at most `limit`. */
  due(webhookId: string, now: Date, limit: number): Promise<SavedDelivery[]>;
  record(
    seq: string,
    outcome: { status: "pending" | "delivered" | "failed"; attempts: number; nextAttemptAt: Date },
  ): Promise<void>;
  /** Removes up to `limit` finished deliveries saved `seconds` ago or earlier; returns how many. */
  pruneDeliveries(seconds: number, limit: number): Promise<number>;
}

export interface EventLog {
  after(seq: number): Promise<StoredEvent[]>;
  /** Oldest first; at most `limit` of them. */
  undispatched(limit?: number): Promise<StoredEvent[]>;
  markDispatched(...seqs: number[]): Promise<void>;
  /** Marks the events and saves their deliveries, all or nothing. */
  settle(seqs: number[], deliveries: NewDelivery[]): Promise<void>;
  /**
   * Removes up to `limit` dispatched events recorded `seconds` ago or earlier; returns how many.
   * Events still waiting for dispatch are never removed.
   */
  prune(seconds: number, limit: number): Promise<number>;
}

/** Integration side: e-mail and webhooks. Called by the outbox dispatcher after commit. */
export interface Notifier {
  /** Optional: reads once what `notify` will need for these events. */
  prepare?(events: Record<string, unknown>[]): Promise<void>;
  /** What it returns is saved in the same write that marks the event. */
  notify(event: Record<string, unknown>): Promise<NewDelivery[] | void>;
}

export type { DomainEvent };
