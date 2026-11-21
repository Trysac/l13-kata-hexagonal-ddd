import { sql } from "kysely";
import { afterAll } from "vitest";
import { openPGlite, type Database } from "#shared/db.ts";
import { SqlStore } from "#adapters/sql/sql-store.ts";
import { portContract } from "../../../packages/application/test/contracts/unit-of-work.contract.ts";

const open: Database[] = [];
afterAll(async () => {
  for (const d of open) await d.close();
});

// PostgreSQL (Testcontainers) runs the same contract in the Docker phase (odd/tasks/docker-phase.md D2).
const stores = new Map<unknown, Database>();

/** Every row of every table, read straight from the database. */
const dump = async (store: unknown) => {
  const { db } = stores.get(store)!;
  const tables = await sql<{
    tablename: string;
  }>`select tablename from pg_tables where schemaname = 'public' order by tablename`.execute(db);
  const rows = [];
  for (const { tablename } of tables.rows)
    rows.push(tablename, (await sql`select * from ${sql.table(tablename)}`.execute(db)).rows);
  return JSON.stringify(rows);
};

portContract(
  "sql on PGlite",
  async () => {
    const database = await openPGlite();
    open.push(database);
    const store = new SqlStore(database.db);
    stores.set(store, database);
    return store;
  },
  dump,
);
