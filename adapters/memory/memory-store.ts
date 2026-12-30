// In-memory adapter for every repository port, with a unit of work that snapshots the state and
// restores it when the work fails (all or nothing, like the SQL adapter). Used by the fast test
// suites and by `STORE=memory`.
import { randomBytes } from "node:crypto";
import type { User } from "#domain/identity/user.ts";
import { Jam, type JamState } from "#domain/jams/jam.ts";
import { Team, type TeamState } from "#domain/teams/team.ts";
import { Submission, type SubmissionState } from "#domain/submissions/submission.ts";
import { Ballot, type BallotState, type Conflict } from "#domain/judging/ballot.ts";
import { ResultSheet, type ResultSheetState } from "#domain/results/result-sheet.ts";
import {
  WebhookSubscription,
  type WebhookSubscriptionState,
} from "#domain/notifications/webhook-subscription.ts";
import { DomainError, type AggregateRoot, type DomainEvent } from "#domain/shared/domain.ts";
import { toCloudEvent } from "#application/events.ts";
import type {
  EventLog,
  Page,
  Repositories,
  DeliveryLog,
  NewDelivery,
  SavedDelivery,
  StoredEvent,
  UnitContext,
  UnitOfWork,
} from "#application/ports.ts";

interface Tables {
  users: Map<string, User>;
  jams: Map<string, { state: JamState; seq: number }>;
  teams: Map<string, TeamState>;
  submissions: Map<string, { state: SubmissionState; seq: number }>;
  ballots: Map<string, BallotState>;
  conflicts: Map<string, Conflict>;
  results: Map<string, ResultSheetState>;
  webhooks: WebhookSubscriptionState[];
  outbox: {
    seq: number;
    event: Record<string, unknown>;
    dispatched: boolean;
    recordedAt: number;
  }[];
  deliveries: (SavedDelivery & {
    status: "pending" | "delivered" | "failed";
    nextAttemptAt: number;
    recordedAt: number;
  })[];
  counters: { seq: number; outbox: number; delivery: number };
}

const empty = (): Tables => ({
  users: new Map(),
  jams: new Map(),
  teams: new Map(),
  submissions: new Map(),
  ballots: new Map(),
  conflicts: new Map(),
  results: new Map(),
  webhooks: [],
  outbox: [],
  deliveries: [],
  counters: { seq: 0, outbox: 0, delivery: 0 },
});

/** Deep copy that keeps Temporal instants, Sets and Maps (structuredClone cannot copy Temporal). */
function copy<T>(v: T): T {
  if (v instanceof Temporal.Instant) return v;
  if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, copy(x)])) as T;
  if (v instanceof Set) return new Set([...v].map(copy)) as T;
  if (Array.isArray(v)) return v.map(copy) as T;
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) as T;
  return v;
}

export class MemoryStore implements UnitOfWork, EventLog, DeliveryLog {
  private t: Tables = empty();
  private queue: Promise<unknown> = Promise.resolve();

  reset(): void {
    this.t = empty();
  }

  /** Units run one at a time, like a serializable transaction. */
  run<T>(ctx: UnitContext, work: (r: Repositories) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const snapshot = copy(this.t);
      try {
        return await work(this.repositories(ctx));
      } catch (e) {
        this.t = snapshot;
        throw e;
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Outbox reads and marks wait in the same queue: no event of a running unit is seen early. */
  private queued<T>(work: () => T): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  after(seq: number): Promise<StoredEvent[]> {
    return this.queued(() =>
      this.t.outbox.filter((e) => e.seq > seq).map(({ seq: s, event }) => ({ seq: s, event })),
    );
  }
  undispatched(limit?: number): Promise<StoredEvent[]> {
    return this.queued(() =>
      this.t.outbox.filter((e) => !e.dispatched).map(({ seq, event }) => ({ seq, event })),
    ).then((list) => list.slice(0, limit));
  }
  prune(seconds: number, limit: number): Promise<number> {
    return this.queued(() => {
      const before = Date.now() - seconds * 1000;
      let gone = 0;
      this.t.outbox = this.t.outbox.filter(
        (e) => !(e.dispatched && e.recordedAt <= before && gone < limit && ++gone),
      );
      return gone;
    });
  }
  settle(seqs: number[], deliveries: NewDelivery[]): Promise<void> {
    return this.queued(() => {
      for (const d of deliveries) {
        this.t.counters.delivery += 1;
        this.t.deliveries.push({
          ...d,
          seq: String(this.t.counters.delivery),
          attempts: 0,
          status: "pending",
          nextAttemptAt: Date.now(),
          recordedAt: Date.now(),
        });
      }
      for (const e of this.t.outbox) if (seqs.includes(e.seq)) e.dispatched = true;
    });
  }

  receivers(now: Date): Promise<string[]> {
    return this.queued(() => [
      ...new Set(
        this.t.deliveries
          .filter((d) => d.status === "pending" && d.nextAttemptAt <= now.getTime())
          .map((d) => d.webhookId),
      ),
    ]);
  }

  due(webhookId: string, now: Date, limit: number): Promise<SavedDelivery[]> {
    return this.queued(() =>
      this.t.deliveries
        .filter(
          (d) =>
            d.webhookId === webhookId && d.status === "pending" && d.nextAttemptAt <= now.getTime(),
        )
        .slice(0, limit)
        .map((d) => ({ ...d })),
    );
  }

  record(seq: string, outcome: Parameters<DeliveryLog["record"]>[1]): Promise<void> {
    return this.queued(() => {
      const d = this.t.deliveries.find((x) => x.seq === seq);
      if (!d) return;
      d.status = outcome.status;
      d.attempts = outcome.attempts;
      d.nextAttemptAt = outcome.nextAttemptAt.getTime();
    });
  }

  pruneDeliveries(seconds: number, limit: number): Promise<number> {
    return this.queued(() => {
      const before = Date.now() - seconds * 1000;
      let gone = 0;
      this.t.deliveries = this.t.deliveries.filter(
        (d) => !(d.status !== "pending" && d.recordedAt <= before && gone < limit && ++gone),
      );
      return gone;
    });
  }

  async markDispatched(...seqs: number[]): Promise<void> {
    for (const seq of seqs) await this.markOne(seq);
  }

  private markOne(seq: number): Promise<void> {
    return this.queued(() => {
      const e = this.t.outbox.find((x) => x.seq === seq);
      if (e) e.dispatched = true;
    });
  }

  /** Test-mode fingerprint counts (spec seed/README.md). */
  fingerprint() {
    const subs = [...this.t.submissions.values()].map((s) => s.state);
    const ballots = [...this.t.ballots.values()];
    return {
      counts: {
        users: [...this.t.users.values()].filter((u) => !u.deleted).length,
        jams: this.t.jams.size,
        teams: this.t.teams.size,
        members: [...this.t.teams.values()].reduce((n, team) => n + team.members.length, 0),
        submissions: subs.length,
        lateSubmissions: subs.filter((s) => s.late).length,
        aiDeclaredSubmissions: subs.filter((s) => s.aiDeclaration.used).length,
        ratings: ballots.length,
        conflicts: this.t.conflicts.size,
      },
      checksums: {
        phases: [...this.t.jams.values()]
          .map((j) => `${j.state.slug}:${j.state.phase}`)
          .sort()
          .join(","),
        ratingScoreSum: String(
          ballots.reduce((n, b) => n + Object.values(b.scores).reduce((a, x) => a + x, 0), 0),
        ),
      },
    };
  }

  private repositories(ctx: UnitContext): Repositories {
    const t = this.t;
    const outbox = (agg: AggregateRoot) => store(agg.pullEvents());
    const store = (events: DomainEvent[]) => {
      for (const e of events) {
        t.counters.outbox += 1;
        t.outbox.push({
          seq: t.counters.outbox,
          event: toCloudEvent(e, `evt_${randomBytes(6).toString("hex")}`, ctx),
          dispatched: false,
          recordedAt: Date.now(),
        });
      }
    };
    const checkVersion = (stored: number | undefined, agg: AggregateRoot) => {
      if (stored !== undefined && stored !== agg.version)
        throw new DomainError("concurrent-modification", "the aggregate changed concurrently");
      agg.version += 1;
    };
    /** The unique keys of the SQL schema: a unit that stores a taken key loses. */
    const unique = (taken: boolean) => {
      if (taken)
        throw new DomainError("concurrent-modification", "the same key was stored concurrently");
    };
    const page = <T>(
      all: T[],
      key: (x: T) => number,
      afterKey: string | null,
      limit: number,
      asc: boolean,
    ): Page<T> => {
      const after = afterKey === null ? null : Number(afterKey);
      const rest =
        after === null ? all : all.filter((x) => (asc ? key(x) > after : key(x) < after));
      const items = rest.slice(0, limit);
      return {
        items,
        lastKey: rest.length > limit ? String(key(items[items.length - 1]!)) : null,
        keys: items.map((x) => String(key(x))),
      };
    };

    return {
      users: {
        byId: async (id) => t.users.get(id) ?? null,
        byIds: async (ids) => ids.flatMap((id) => t.users.get(id) ?? []),
        byHandle: async (handle) => [...t.users.values()].find((u) => u.handle === handle) ?? null,
        add: async (u) => {
          unique([...t.users.values()].some((x) => x.id === u.id || x.handle === u.handle));
          t.users.set(u.id, u);
        },
        update: async (u) => void t.users.set(u.id, u),
        // the stored profile is replaced: the original handle is no longer kept anywhere
        erase: async (u, event) => {
          t.users.set(u.id, u);
          store([event]);
        },
      },
      jams: {
        hold: async () => undefined,
        bySlug: async (slug) => {
          const row = [...t.jams.values()].find((j) => j.state.slug === slug);
          return row ? Jam.rehydrate(copy(row.state)) : null;
        },
        byId: async (id) => {
          const row = [...t.jams.values()].find((j) => j.state.id === id);
          if (!row) throw new DomainError("not-found", "jam not found");
          return Jam.rehydrate(copy(row.state));
        },
        page: async (afterKey, limit) => {
          const all = [...t.jams.values()].sort((a, b) => b.seq - a.seq);
          const p = page(all, (j) => j.seq, afterKey, limit, false);
          return {
            items: p.items.map((j) => Jam.rehydrate(copy(j.state))),
            lastKey: p.lastKey,
            keys: p.keys,
          };
        },
        save: async (jam) => {
          const row = [...t.jams.values()].find((j) => j.state.id === jam.id);
          unique([...t.jams.values()].some((j) => j !== row && j.state.slug === jam.slug));
          checkVersion(row?.state.version, jam);
          t.jams.set(jam.id, {
            state: copy({ ...jam.state, version: jam.version }),
            seq: row?.seq ?? ++t.counters.seq,
          });
          outbox(jam);
        },
      },
      teams: {
        byId: async (id) => {
          const s = t.teams.get(id);
          return s ? Team.rehydrate(copy(s)) : null;
        },
        byIds: async (ids) =>
          ids.flatMap((id) => {
            const s = t.teams.get(id);
            return s ? [Team.rehydrate(copy(s))] : [];
          }),
        activeTeamOf: async (jamId, participantId) =>
          [...t.teams.values()].find(
            (team) =>
              team.jamId === jamId && team.members.some((m) => m.participantId === participantId),
          )?.id ?? null,
        ofParticipant: async (participantId) =>
          [...t.teams.values()]
            .filter((team) => team.everMembers.has(participantId))
            .map((s) => Team.rehydrate(copy(s))),
        nameTaken: async (jamId, name) =>
          [...t.teams.values()].some(
            (team) => team.jamId === jamId && team.name.toLowerCase() === name.toLowerCase(),
          ),
        save: async (team) => {
          const s = team.state;
          const members = new Set(s.members.map((x) => x.participantId));
          unique(
            [...t.teams.values()].some(
              (x) =>
                x.id !== s.id &&
                x.jamId === s.jamId &&
                (x.name.toLowerCase() === s.name.toLowerCase() ||
                  x.members.some((y) => members.has(y.participantId))),
            ),
          );
          checkVersion(t.teams.get(team.id)?.version, team);
          t.teams.set(team.id, copy({ ...team.state, version: team.version }));
          outbox(team);
        },
      },
      submissions: {
        byId: async (id) => {
          const row = t.submissions.get(id);
          return row ? Submission.rehydrate(copy(row.state)) : null;
        },
        byTeam: async (teamId) => {
          const row = [...t.submissions.values()].find((s) => s.state.teamId === teamId);
          return row ? Submission.rehydrate(copy(row.state)) : null;
        },
        ofJam: async (jamId) =>
          [...t.submissions.values()]
            .filter((s) => s.state.jamId === jamId)
            .sort((a, b) => a.seq - b.seq)
            .map((s) => Submission.rehydrate(copy(s.state))),
        page: async (jamId, afterKey, limit) => {
          const all = [...t.submissions.values()]
            .filter((s) => s.state.jamId === jamId)
            .sort((a, b) => a.seq - b.seq);
          const p = page(all, (s) => s.seq, afterKey, limit, true);
          return {
            items: p.items.map((s) => Submission.rehydrate(copy(s.state))),
            lastKey: p.lastKey,
            keys: p.keys,
          };
        },
        save: async (sub) => {
          const row = t.submissions.get(sub.id);
          unique(
            [...t.submissions.values()].some(
              (x) => x !== row && x.state.teamId === sub.state.teamId,
            ),
          );
          checkVersion(row?.state.version, sub);
          t.submissions.set(sub.id, {
            state: copy({ ...sub.state, version: sub.version }),
            seq: row?.seq ?? ++t.counters.seq,
          });
          outbox(sub);
        },
      },
      ballots: {
        // units already run one at a time (see `run`)
        takeTurn: async () => undefined,
        get: async (submissionId, raterId) => {
          const s = t.ballots.get(`${submissionId}|${raterId}`);
          return s ? Ballot.rehydrate(copy(s)) : null;
        },
        ofJam: async (jamId) => {
          const subs = new Set(
            [...t.submissions.values()]
              .filter((s) => s.state.jamId === jamId)
              .map((s) => s.state.id),
          );
          return [...t.ballots.values()].filter((b) => subs.has(b.submissionId)).map(copy);
        },
        countsOfJam: async (jamId) => {
          const counts = new Map<string, number>();
          for (const b of t.ballots.values())
            if (t.submissions.get(b.submissionId)?.state.jamId === jamId)
              counts.set(b.submissionId, (counts.get(b.submissionId) ?? 0) + 1);
          return counts;
        },
        save: async (ballot) => {
          const key = `${ballot.state.submissionId}|${ballot.state.raterId}`;
          checkVersion(t.ballots.get(key)?.version, ballot);
          t.ballots.set(key, copy({ ...ballot.state, version: ballot.version }));
          outbox(ballot);
        },
        remove: async (ballot) => {
          t.ballots.delete(`${ballot.state.submissionId}|${ballot.state.raterId}`);
          outbox(ballot);
        },
      },
      conflicts: {
        exists: async (submissionId, raterId) => t.conflicts.has(`${submissionId}|${raterId}`),
        add: async (c) => {
          const key = `${c.submissionId}|${c.raterId}`;
          unique(t.conflicts.has(key));
          t.conflicts.set(key, c);
        },
      },
      results: {
        get: async (jamId) => {
          const s = t.results.get(jamId);
          return s ? ResultSheet.rehydrate(copy(s)) : null;
        },
        save: async (sheet) => {
          checkVersion(t.results.get(sheet.state.jamId)?.version, sheet);
          t.results.set(sheet.state.jamId, copy({ ...sheet.state, version: sheet.version }));
          outbox(sheet);
        },
      },
      webhooks: {
        add: async (w) => void t.webhooks.push(copy(w.state)),
        ofJam: async (jamSlug) =>
          t.webhooks
            .filter((w) => w.jamSlug === jamSlug)
            .map((w) => WebhookSubscription.rehydrate(copy(w))),
      },
    };
  }
}
