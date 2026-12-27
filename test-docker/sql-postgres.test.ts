// D2: the port contract of the SQL adapter against PostgreSQL 17 (Testcontainers).
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import { afterAll, beforeAll } from "vitest";
import { openPostgres, type Database } from "#shared/db.ts";
import { SqlStore } from "#adapters/sql/sql-store.ts";
import { portContract } from "../packages/application/test/contracts/unit-of-work.contract.ts";

const IMAGE = "postgres:17.12";
const MEMORY_BYTES = 512 * 1024 * 1024;

let container: StartedPostgreSqlContainer;
const open: Database[] = [];
const stores = new Map<unknown, Database>();
let count = 0;

beforeAll(async () => {
  container = await new PostgreSqlContainer(IMAGE)
    .withResourcesQuota({ memory: MEMORY_BYTES / 1024 ** 3 })
    .start();
}, 180_000);

afterAll(async () => {
  for (const d of open) await d.close();
  await container?.stop();
});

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
  "sql on PostgreSQL 17",
  async () => {
    // one database per store, so every test starts empty
    const name = `contract_${++count}`;
    await container.exec(["createdb", "-U", container.getUsername(), name]);
    const url = new URL(container.getConnectionUri());
    url.pathname = `/${name}`;
    const database = await openPostgres(url.href);
    open.push(database);
    const store = new SqlStore(database.db);
    stores.set(store, database);
    return store;
  },
  dump,
  { parallelUnits: true },
);
