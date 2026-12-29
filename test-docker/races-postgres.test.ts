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

  it("50 simultaneous first votes store one rating: one 201, the rest 200", async () => {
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
    // domain.md §6: PUT casts (201) or replaces (200); a vote that lost the race replaces
    expect(outcome.statuses).toEqual({ "201": 1, "200": 49 });
  });

  const rater = async (handle: string) => {
    const res = await post("/api/v1/auth/demo-token", { role: "participant", handle });
    return (await res.json()) as { accessToken: string; user: { id: string } };
  };
  const firstSubmission = async () => {
    const res = await fetch(`${base}/api/v1/jams/${SLUG}/submissions?limit=1`);
    return ((await res.json()) as { data: { id: string }[] }).data[0]!.id;
  };
  const vote = async (sid: string, token: string, score = 3) => {
    const res = await fetch(`${base}/api/v1/submissions/${sid}/ratings/me`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ scores: { fun: score, graphics: score, audio: score, theme: score } }),
    });
    await res.arrayBuffer();
    return res.status;
  };
  const conflict = async (sid: string, token: string) => {
    const res = await fetch(`${base}/api/v1/conflicts`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ submissionId: sid }),
    });
    await res.arrayBuffer();
    return res.status;
  };
  const sql = async (text: string, params: unknown[]) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const { rows } = await client.query(text, params);
    await client.end();
    return rows;
  };
  const stored = async (sid: string, user: string) =>
    (await sql("select 1 from ballots where submission_id = $1 and rater_id = $2", [sid, user]))
      .length;
  /** Locks one ballot row from outside, so the request that writes it waits until the release. */
  const holdBallot = async (sid: string, user: string) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query("begin");
    await client.query(
      "select 1 from ballots where submission_id = $1 and rater_id = $2 for update",
      [sid, user],
    );
    return async () => {
      await client.query("commit");
      await client.end();
    };
  };
  const pause = () => new Promise((r) => setTimeout(r, 400));

  it("25 bursts of 10 identical first votes: one 201 and nine 200 each time", async () => {
    await clock("2027-03-20T12:00:00Z");
    const sid = await firstSubmission();
    const bad: string[] = [];
    for (let burst = 0; burst < 25; burst++) {
      const { accessToken } = await rater(`burst-${burst}`);
      const got = tally(
        await Promise.all(Array.from({ length: 10 }, () => vote(sid, accessToken))),
      );
      if (got["201"] !== 1 || got["200"] !== 9) bad.push(JSON.stringify(got));
    }
    expect(bad).toEqual([]);
  }, 60_000);

  it("a vote queued behind a conflict of interest is refused and leaves no rating", async () => {
    await clock("2027-03-20T12:00:00Z");
    const sid = await firstSubmission();
    const { accessToken, user } = await rater("conflicted-voter");
    expect(await vote(sid, accessToken)).toBe(201);
    const release = await holdBallot(sid, user.id);
    const declared = conflict(sid, accessToken);
    await pause();
    const voted = vote(sid, accessToken, 5);
    await pause();
    await release();
    expect([await declared, await voted]).toEqual([201, 403]);
    expect(await stored(sid, user.id)).toBe(0);
  });

  it("a first vote and a conflict at once never leave both", async () => {
    await clock("2027-03-20T12:00:00Z");
    const sid = await firstSubmission();
    let both = 0;
    for (let i = 0; i < 40; i++) {
      const { accessToken, user } = await rater(`first-and-conflict-${i}`);
      const [declared] = await Promise.all([conflict(sid, accessToken), vote(sid, accessToken)]);
      expect(declared).toBe(201);
      both += await stored(sid, user.id);
    }
    expect(both).toBe(0);
  }, 60_000);

  const rating = (sid: string, token: string, init: RequestInit) =>
    fetch(`${base}/api/v1/submissions/${sid}/ratings/me`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    });

  it("reading a rating does not wait for the vote being written", async () => {
    await clock("2027-03-20T12:00:00Z");
    const sid = await firstSubmission();
    const { accessToken, user } = await rater("read-while-voting");
    expect(await vote(sid, accessToken)).toBe(201);
    const release = await holdBallot(sid, user.id);
    const voted = vote(sid, accessToken, 5);
    try {
      await pause();
      const res = await rating(sid, accessToken, { signal: AbortSignal.timeout(2000) });
      expect(res.status).toBe(200);
    } finally {
      await release();
      await voted;
    }
  });

  it("a vote that waits too long for a lock gets a 500 and can be repeated", async () => {
    await clock("2027-03-20T12:00:00Z");
    const sid = await firstSubmission();
    const { accessToken, user } = await rater("stuck-voter");
    expect(await vote(sid, accessToken)).toBe(201);
    const release = await holdBallot(sid, user.id);
    try {
      const res = await rating(sid, accessToken, {
        method: "PUT",
        body: JSON.stringify({ scores: { fun: 5, graphics: 5, audio: 5, theme: 5 } }),
        signal: AbortSignal.timeout(12_000),
      });
      expect(res.status).toBe(500);
      expect(await res.text()).toContain("internal");
    } finally {
      await release();
    }
    expect(await vote(sid, accessToken, 5)).toBe(200);
  });

  it("30 simultaneous reads at the close all get 200, with one sheet and one event", async () => {
    // a vote is still writing when judging ends: the close waits for it
    await clock("2027-03-20T12:00:00Z");
    const sid = await firstSubmission();
    const late = await rater("late-voter");
    expect(await vote(sid, late.accessToken)).toBe(201);
    const release = await holdBallot(sid, late.user.id);
    const voted = vote(sid, late.accessToken, 5);
    await pause();
    await clock("2027-03-26T12:00:00Z");
    let answered = 0;
    const reads = Promise.all(
      Array.from({ length: 30 }, async () => {
        const res = await fetch(`${base}/api/v1/jams/${SLUG}/leaderboard`);
        const body = (await res.json()) as {
          status?: string;
          entries: { submissionId: string; criteria: Record<string, number> }[];
        };
        answered += 1;
        return { status: res.status, body };
      }),
    );
    await pause();
    const answeredWhileVoting = answered;
    await release();
    const answers = await reads;
    expect({ answeredWhileVoting, vote: await voted }).toEqual({
      answeredWhileVoting: 0,
      vote: 200,
    });
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const one = async (text: string) =>
      Number((await client.query<{ n: string }>(text, [SLUG])).rows[0]!.n);
    const sheets = await one(
      "select count(*) n from result_sheets r join jams j on j.id = r.jam_id where j.slug = $1",
    );
    const published = await one(
      "select count(*) n from outbox where event->>'type' like '%.ResultsPublished.v1' and event->'data'->>'slug' = $1",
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
    // the vote that held its turn is in the sheet: its means are those of the stored scores
    const means = (await sql(
      "select s.criterion, round(sum(b.weight * s.score)::numeric / sum(b.weight), 4)::float8 mean from ballots b join ballot_scores s using (submission_id, rater_id) where b.submission_id = $1 group by s.criterion",
      [sid],
    )) as { criterion: string; mean: number }[];
    expect(answers[0]!.body.entries.find((e) => e.submissionId === sid)!.criteria).toEqual(
      Object.fromEntries(means.map((m) => [m.criterion, m.mean])),
    );
  });

  it("12 simultaneous commands for one unique key: one wins and no request gets a 5xx", async () => {
    await clock("2027-04-01T12:00:00Z");
    const N = 12;
    const send = async (method: string, path: string, body: object, token = "") => {
      const res = await fetch(base + path, {
        method,
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
    };
    const login = (role: string, handle: string) =>
      send("POST", "/api/v1/auth/demo-token", { role, handle });
    const race = async (what: string, one: (i: number) => ReturnType<typeof send>) => {
      const answers = await Promise.all(Array.from({ length: N }, (_, i) => one(i)));
      const statuses = tally(answers.map((a) => a.status));
      console.log(`${name} ${what}`, JSON.stringify(statuses));
      expect(
        Object.keys(statuses).filter((s) => Number(s) >= 500),
        what,
      ).toEqual([]);
      return { answers, statuses };
    };

    const same = await race("one handle", () => login("organizer", "race-olga"));
    expect(same.statuses).toEqual({ "200": N });
    expect(new Set(same.answers.map((a) => a.body.user.id)).size).toBe(1);
    const olga = same.answers[0]!.body.accessToken as string;

    const jam = {
      slug: "race-jam",
      title: "Race jam",
      theme: "Echoes",
      timeZone: "UTC",
      aiPolicy: "allowed",
      criteria: [{ key: "fun", name: "Fun", weight: 1 }],
      schedule: {
        startsAt: "2027-04-02T12:00:00Z",
        submissionDeadline: "2027-04-04T12:00:00Z",
        judgingEndsAt: "2027-04-08T12:00:00Z",
      },
    };
    const created = await race("one slug", () => send("POST", "/api/v1/jams", jam, olga));
    expect(created.statuses).toEqual({ "201": 1, "409": N - 1 });
    const opened = await send(
      "POST",
      "/api/v1/jams/race-jam/phase-transitions",
      { to: "registration" },
      olga,
    );
    expect(opened.status).toBeLessThan(300);

    const players: string[] = [];
    for (let i = 0; i <= N; i++)
      players.push((await login("participant", `race-player-${i}`)).body.accessToken as string);
    const teamsPath = "/api/v1/jams/race-jam/teams";
    const named = await race("one team name", (i) =>
      send("POST", teamsPath, { name: "Same name" }, players[i]),
    );
    expect(named.statuses).toEqual({ "201": 1, "409": N - 1 });
    const joined = await race("one membership", (i) =>
      send("POST", teamsPath, { name: `Team ${i}` }, players[N]),
    );
    expect(joined.statuses).toEqual({ "201": 1, "409": N - 1 });
    const teamId = joined.answers.find((a) => a.status === 201)!.body.id as string;

    await clock("2027-04-02T13:00:00Z");
    const put = (i: number) =>
      send(
        "PUT",
        `/api/v1/jams/race-jam/teams/${teamId}/submission`,
        {
          title: `Entry ${i}`,
          buildUrl: "https://b.example.test",
          sourceUrl: "https://c.example.test",
        },
        players[N],
      );
    const submitted = await race("one submission", put);
    expect(submitted.statuses["201"]).toBe(1);
    await race("one revision", put);
    const submissionId = submitted.answers.find((a) => a.status === 201)!.body.id as string;
    const declared = await race("one conflict", () =>
      send("POST", "/api/v1/conflicts", { submissionId }, players[0]),
    );
    expect(declared.statuses).toEqual({ "201": 1, "409": N - 1 });
  }, 60_000);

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
