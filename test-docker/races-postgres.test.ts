// Requests that race on PostgreSQL 17, against both implementations over HTTP: the close of a jam
// publishes once and every reader gets an answer; the first vote is stored once without a 5xx; and a
// restart of the database does not end the server process.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSeed } from "../vendor/katajam-spec/seed/load-via-api.ts";
import { raceExact, tally } from "../scripts/lib/race.ts";
import { createServer } from "../apps/server/main.ts";
import { createControl } from "../apps/control-layered/main.ts";

const ROOT = join(import.meta.dirname, "..");
const SLUG = "tiny-worlds-2027";

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createTcpServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

let container: StartedPostgreSqlContainer;
beforeAll(async () => {
  // a fixed host port: the restart test needs the same one afterwards
  container = await new PostgreSqlContainer("postgres:17.12")
    .withResourcesQuota({ memory: 0.5 })
    .withExposedPorts({ container: 5432, host: await freePort() })
    .start();
}, 180_000);
afterAll(async () => void (await container?.stop()));

async function database(name: string): Promise<string> {
  await container.exec(["createdb", "-U", container.getUsername(), name]);
  const url = new URL(container.getConnectionUri());
  url.pathname = `/${name}`;
  return url.href;
}

const apps = [
  {
    name: "hexagonal",
    entry: "apps/server/main.ts",
    start: (databaseUrl: string) =>
      createServer({ testMode: true, store: "postgres", databaseUrl }),
  },
  {
    name: "control",
    entry: "apps/control-layered/main.ts",
    start: (databaseUrl: string) => createControl({ testMode: true, databaseUrl }),
  },
];

describe.each(apps)("$name on PostgreSQL 17", ({ name, entry, start }) => {
  let base: string;
  let url: string;
  let server: Awaited<ReturnType<typeof start>>;
  const post = (path: string, body: object) =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const clock = (now: string) => post("/__test__/clock", { now });

  beforeAll(async () => {
    url = await database(`race_${name}`);
    server = await start(url);
    const port = await freePort();
    await server.listen(port);
    base = `http://127.0.0.1:${port}`;
    expect((await loadSeed(base, () => undefined)).ok).toBe(true);
  }, 120_000);
  afterAll(async () => void (await server?.close()));

  it("50 simultaneous first votes store one rating and answer no 5xx", async () => {
    await clock("2027-03-20T12:00:00Z");
    const ratings = async () =>
      (
        (await (await fetch(`${base}/__test__/fingerprint`)).json()) as {
          counts: { ratings: number };
        }
      ).counts.ratings;
    const login = (await (
      await post("/api/v1/auth/demo-token", { role: "participant", handle: "race-probe" })
    ).json()) as { accessToken: string };
    const list = (await (
      await fetch(`${base}/api/v1/jams/${SLUG}/submissions?limit=1`)
    ).json()) as {
      data: { id: string }[];
    };
    const before = await ratings();
    const statuses = await Promise.all(
      Array.from({ length: 50 }, async () => {
        const res = await fetch(`${base}/api/v1/submissions/${list.data[0]!.id}/ratings/me`, {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${login.accessToken}`,
          },
          body: JSON.stringify({ scores: { fun: 3, graphics: 3, audio: 3, theme: 3 } }),
        });
        await res.arrayBuffer();
        return res.status;
      }),
    );
    const outcome = { stored: (await ratings()) - before, statuses: tally(statuses) };
    console.log(`${name} first vote`, JSON.stringify(outcome));
    expect(raceExact([outcome]), JSON.stringify(outcome)).toBe(true);
  });

  it("30 simultaneous reads at the close all get 200, with one sheet and one event", async () => {
    await clock("2027-03-26T12:00:00Z");
    const answers = await Promise.all(
      Array.from({ length: 30 }, async () => {
        const res = await fetch(`${base}/api/v1/jams/${SLUG}/leaderboard`);
        return { status: res.status, body: (await res.json()) as { status?: string } };
      }),
    );
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const one = async (text: string) =>
      Number((await client.query<{ n: string }>(text, [SLUG])).rows[0]!.n);
    const sheets = await one(
      "select count(*) n from result_sheets r join jams j on j.id = r.jam_id where j.slug = $1",
    );
    const published = await one(
      "select count(*) n from outbox where event->>'type' like '%.ResultsPublished.v1' and event->'data'->>'jamSlug' = $1",
    );
    const closed = await one(
      "select count(*) n from outbox where event->>'type' like '%.JamPhaseChanged.v1' and event->'data'->>'slug' = $1 and event->'data'->>'to' = 'results'",
    );
    await client.end();
    const statuses = tally(answers.map((a) => a.status));
    console.log(`${name} close`, JSON.stringify({ statuses, sheets, published, closed }));
    expect({ statuses, sheets, published, closed }).toEqual({
      statuses: { "200": 30 },
      sheets: 1,
      published: 1,
      closed: 1,
    });
    expect(new Set(answers.map((a) => a.body.status))).toEqual(new Set(["final"]));
  });

  it("the process survives a restart of PostgreSQL and answers again", async () => {
    const port = await freePort();
    const child: ChildProcess = spawn(process.execPath, [entry], {
      cwd: ROOT,
      env: {
        ...process.env,
        STORE: "postgres",
        KATAJAM_PORT: String(port),
        DATABASE_URL: await database(`restart_${name}`),
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr!.on("data", (d) => (stderr += String(d)));
    const jams = async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/jams`, {
          signal: AbortSignal.timeout(2000),
        });
        await res.arrayBuffer();
        return res.status;
      } catch {
        return 0;
      }
    };
    const until200 = async () => {
      for (let i = 0; i < 120 && child.exitCode === null; i++) {
        if ((await jams()) === 200) return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    };
    try {
      expect(await until200(), stderr).toBe(true);
      // requests during the restart: some connections are lost idle, some in the middle of a unit
      let restarting = true;
      const traffic = (async () => {
        while (restarting) {
          await Promise.all(Array.from({ length: 8 }, jams));
          await new Promise((r) => setTimeout(r, 20));
        }
      })();
      await container.restart();
      restarting = false;
      await traffic;
      expect(await until200(), stderr).toBe(true);
      expect(child.exitCode).toBeNull();
      expect(stderr).toContain("postgres connection lost");
    } finally {
      child.kill();
    }
  }, 120_000);
});
