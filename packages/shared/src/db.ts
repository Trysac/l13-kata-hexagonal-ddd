// Database access shared by both implementations: PGlite in local-lite mode (no Docker), or a
// PostgreSQL URL in the Docker phase (odd/tasks/docker-phase.md). Tables in schema.sql.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { Kysely, PostgresDialect, type ColumnType, type Generated } from "kysely";
import pg from "pg";
import { PGliteDialect } from "./pglite-dialect.ts";

type Ts = ColumnType<Date, Date | string, Date | string>;
type Json<T> = ColumnType<T, string, string>;

export interface UsersTable {
  id: string;
  seq: Generated<string>;
  handle: string;
  role: "organizer" | "participant" | "judge";
  judge_type: "staff" | "guest" | null;
  /** CS5 */
  deleted: Generated<boolean>;
}
export interface JamsTable {
  id: string;
  seq: Generated<string>;
  slug: string;
  title: string;
  owner_id: string;
  phase: string;
  theme: string;
  time_zone: string;
  max_team_size: number;
  ai_policy: string;
  grace_minutes: number;
  min_ratings: number;
  judge_weight: number;
  judge_weight_guest: ColumnType<number, number | undefined, number>;
  ai_usage_enabled: boolean | null;
  ai_usage_weight: number | null;
  starts_at: Ts;
  submission_deadline: Ts;
  judging_ends_at: Ts;
  /** CS4 */
  extensions: ColumnType<JamExtensionRow[], string | undefined, string>;
  last_transition_at: Ts | null;
  created_at: Ts;
  version: Generated<number>;
}
/** CS4: one applied extension as stored; `at` is an RFC 3339 instant. */
export interface JamExtensionRow {
  extendBy: { days?: number; hours?: number; minutes?: number };
  reason: string;
  at: string;
}
export interface JamCriteriaTable {
  jam_id: string;
  position: number;
  key: string;
  name: string;
  weight: number;
}
export interface TeamsTable {
  id: string;
  seq: Generated<string>;
  jam_id: string;
  name: string;
  captain_id: string | null;
  created_at: Ts;
  version: Generated<number>;
}
export interface MembershipsTable {
  seq: Generated<string>;
  team_id: string;
  jam_id: string;
  participant_id: string;
  joined_at: Ts;
  active: Generated<boolean>;
}
export interface SubmissionsTable {
  id: string;
  seq: Generated<string>;
  jam_id: string;
  team_id: string;
  title: string;
  description: string;
  build_url: string;
  source_url: string;
  ai_used: boolean;
  ai_tools: Json<string[]>;
  ai_notes: string | null;
  version: number;
  late: boolean;
  created_at: Ts;
  updated_at: Ts;
}
export interface SubmissionRevisionsTable {
  submission_id: string;
  version: number;
  title: string;
  build_url: string;
  late: boolean;
  at: Ts;
}
export interface BallotsTable {
  submission_id: string;
  rater_id: string;
  rater_role: "participant" | "judge";
  weight: number;
  created_at: Ts;
  updated_at: Ts;
  version: Generated<number>;
}
export interface BallotScoresTable {
  submission_id: string;
  rater_id: string;
  criterion: string;
  score: number;
}
export interface ConflictsTable {
  id: string;
  submission_id: string;
  rater_id: string;
  reason: string | null;
  created_at: Ts;
}
export interface ResultSheetsTable {
  jam_id: string;
  published_at: Ts;
  entries: Json<unknown[]>;
}
export interface WebhooksTable {
  seq: Generated<string>;
  id: string;
  jam_id: string;
  jam_slug: string;
  url: string;
  event_types: Json<string[]>;
  secret: string;
  created_at: Ts;
}
export interface WebhookDeliveriesTable {
  seq: Generated<string>;
  webhook_id: string;
  url: string;
  headers: Json<Record<string, string>>;
  body: string;
  at: string;
  status: Generated<"pending" | "delivered" | "failed">;
  attempts: Generated<number>;
  next_attempt_at: ColumnType<Date, Date | string | undefined, Date | string>;
  recorded_at: ColumnType<Date, Date | string | undefined, never>;
}
export interface OutboxTable {
  seq: Generated<string>;
  event: Json<Record<string, unknown>>;
  dispatched: Generated<boolean>;
}
export interface IdempotencyTable {
  scope: string;
  hash: string;
  response: Json<Record<string, unknown>>;
  created_ms: string | number;
}

export interface DB {
  users: UsersTable;
  jams: JamsTable;
  jam_criteria: JamCriteriaTable;
  teams: TeamsTable;
  memberships: MembershipsTable;
  submissions: SubmissionsTable;
  submission_revisions: SubmissionRevisionsTable;
  ballots: BallotsTable;
  ballot_scores: BallotScoresTable;
  conflicts: ConflictsTable;
  result_sheets: ResultSheetsTable;
  webhooks: WebhooksTable;
  webhook_deliveries: WebhookDeliveriesTable;
  outbox: OutboxTable;
  idempotency_keys: IdempotencyTable;
}

const SCHEMA = readFileSync(join(import.meta.dirname, "schema.sql"), "utf8");

export interface Database {
  db: Kysely<DB>;
  /** Drops every table and recreates the schema (test mode reset). */
  reset(): Promise<void>;
  close(): Promise<void>;
}

/** Opens PGlite in memory (default) or in a data directory, and applies the schema. */
export async function openPGlite(
  dataDir?: string,
  opts: { onQuery?: (sql: string) => void } = {},
): Promise<Database> {
  const pg = new PGlite(dataDir);
  const db = new Kysely<DB>({
    dialect: new PGliteDialect(pg),
    // every statement issued through Kysely, transaction control (begin/commit/rollback) included
    ...(opts.onQuery
      ? { log: (e) => void (e.level === "query" && opts.onQuery!(e.query.sql)) }
      : {}),
  });
  // multi-statement scripts go through PGlite's simple-query protocol, not a prepared statement
  const migrate = async () => {
    await pg.exec(SCHEMA);
  };
  await migrate();
  return {
    db,
    async reset() {
      await pg.exec("drop schema public cascade; create schema public;");
      await migrate();
    },
    close: () => db.destroy(),
  };
}

/** JSON columns are written as strings (see Json<T>). */
export const json = (v: unknown): string => JSON.stringify(v);

/** int8 (bigserial, count) arrives as a number, as PGlite returns it. */
const INT8_OID = 20;
const types: pg.CustomTypesConfig = {
  getTypeParser: (oid, format) =>
    oid === INT8_OID ? Number : pg.types.getTypeParser(oid, format as "text"),
};

/** Opens a PostgreSQL database (Docker phase) and applies the schema. */
export async function openPostgres(url: string, connections = 10): Promise<Database> {
  // Nothing waits for a lock for ever: a stuck vote would hold back the close of its jam and fill the
  // pool. The request that gives up answers 500 `internal`, which is not stored and can be repeated.
  const pool = new pg.Pool({ connectionString: url, max: connections, types, lock_timeout: 5000 });
  // A lost connection is an "error" event, and Node ends the process when nobody listens. The pool drops
  // that client and opens another on the next query; a query in flight still rejects for its caller.
  // The client listener covers a connection lost while a unit of work holds it, the pool's an idle one.
  pool.on("connect", (client) =>
    client.on("error", (e: Error & { code?: string }) =>
      console.error("postgres connection lost", e.code ?? e.message),
    ),
  );
  pool.on("error", () => undefined);
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  const migrate = async () => {
    await pool.query(SCHEMA);
  };
  await migrate();
  return {
    db,
    async reset() {
      await pool.query("drop schema public cascade; create schema public;");
      await migrate();
    },
    close: () => db.destroy(),
  };
}
