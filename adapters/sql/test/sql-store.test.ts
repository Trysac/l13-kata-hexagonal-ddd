import { afterAll } from "vitest";
import { openPGlite, type Database } from "#shared/db.ts";
import { SqlStore } from "#adapters/sql/sql-store.ts";
import { portContract } from "../../../packages/application/test/contracts/unit-of-work.contract.ts";

const open: Database[] = [];
afterAll(async () => {
  for (const d of open) await d.close();
});

// PostgreSQL (Testcontainers) runs the same contract in the Docker phase (odd/tasks/docker-phase.md D2).
portContract("sql on PGlite", async () => {
  const database = await openPGlite();
  open.push(database);
  return new SqlStore(database.db);
});
