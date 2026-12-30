// The outbox keeps up with the requests that feed it. When it did not, the hexagonal server queued work
// for every request until it ran out of heap (nightly load, 2026-12-29).
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSeed } from "../vendor/katajam-spec/seed/load-via-api.ts";
import { createServer } from "../apps/server/main.ts";

let container: StartedPostgreSqlContainer;
let server: Awaited<ReturnType<typeof createServer>>;
const base = "http://127.0.0.1:21340";
const post = async (path: string, body: object) => {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await res.json()) as { accessToken: string };
};

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:17.12")
    .withResourcesQuota({ memory: 0.5 })
    .start();
  server = await createServer({
    testMode: true,
    store: "postgres",
    databaseUrl: container.getConnectionUri(),
  });
  await server.listen(21340);
  expect((await loadSeed(base, () => undefined)).ok).toBe(true);
  await post("/__test__/clock", { now: "2027-03-20T12:00:00Z" });
}, 300_000);
afterAll(async () => {
  await server?.close();
  await container?.stop();
});

describe("the outbox under load", () => {
  it("has almost nothing left to dispatch when 100 voters stop", async () => {
    const list = await fetch(`${base}/api/v1/jams/tiny-worlds-2027/submissions?limit=100`);
    const ids = ((await list.json()) as { data: { id: string }[] }).data.map((s) => s.id);
    const tokens = await Promise.all(
      Array.from({ length: 100 }, async (_, i) => {
        const user = { role: "participant", handle: `outbox-${i}` };
        return (await post("/api/v1/auth/demo-token", user)).accessToken;
      }),
    );
    const client = new pg.Client({ connectionString: container.getConnectionUri() });
    await client.connect();
    const count = async (where: string) =>
      Number((await client.query(`select count(*) n from outbox ${where}`)).rows[0].n);
    const before = await count("");
    const until = Date.now() + 20_000;
    await Promise.all(
      tokens.map(async (token, voter) => {
        for (let i = 0; Date.now() < until; i++) {
          const res = await fetch(
            `${base}/api/v1/submissions/${ids[(voter + i) % ids.length]}/ratings/me`,
            {
              method: "PUT",
              headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
              body: JSON.stringify({ scores: { fun: 3, graphics: 3, audio: 3, theme: 3 } }),
            },
          );
          await res.arrayBuffer();
        }
      }),
    );
    const produced = (await count("")) - before;
    const pending = await count("where not dispatched");
    await client.end();
    console.log("outbox", JSON.stringify({ produced, pending }));
    expect(pending).toBeLessThan(produced / 10);
  }, 120_000);
});
