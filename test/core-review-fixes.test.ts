// Regressions for the core findings of the 2026-11-21 reviews (docs/reviews/), through the public
// interfaces: the composition roots over app.inject, the chassis, the GraphQL adapter, the
// webhook transports and the pre-push hook.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createChassis, MemoryIdempotencyStore } from "#shared/chassis.ts";
import { Problem } from "#shared/http.ts";
import { TestableClock } from "#shared/time.ts";
import type { WebhookDelivery } from "#shared/webhook-signature.ts";
import { FetchTransport } from "#adapters/notifications/webhook.ts";
import { createServer } from "../apps/server/main.ts";
import { createControl } from "../apps/control-layered/main.ts";
import { httpPost } from "../apps/control-layered/services/webhook-delivery.ts";

type Reply = {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json(): any;
};
type App = { app: { inject: (o: object) => Promise<Reply> }; close(): Promise<void> };

const apps: [string, () => Promise<App>][] = [
  ["hexagonal memory", () => createServer({ testMode: true, store: "memory" })],
  ["hexagonal pglite", () => createServer({ testMode: true, store: "pglite" })],
  ["control", () => createControl({ testMode: true })],
];

function client(server: App) {
  const call = (
    method: string,
    url: string,
    body?: object,
    token?: string,
    headers: Record<string, string> = {},
  ) =>
    server.app.inject({
      method,
      url,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
  const token = async (role: string, handle: string) =>
    (await call("POST", "/api/v1/auth/demo-token", { role, handle })).json() as {
      accessToken: string;
      user: { id: string };
    };
  return { call, token };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

for (const [name, make] of apps) {
  describe(`core review fixes (${name})`, () => {
    it("code-B1: a deleted- pseudonym is not claimable, whatever the role", async () => {
      const server = await make();
      const { call, token } = client(server);
      const ana = await token("participant", "zz-b1-ana");
      const del = await call(
        "DELETE",
        `/api/v1/participants/${ana.user.id}`,
        undefined,
        ana.accessToken,
      );
      expect(del.statusCode).toBe(204);
      await settle();
      const pseudonym = (await call("GET", `/api/v1/participants/${ana.user.id}`)).json()
        .handle as string;
      expect(pseudonym).toMatch(/^deleted-[0-9a-f]{8}$/);
      for (const role of ["participant", "judge"]) {
        const res = await call("POST", "/api/v1/auth/demo-token", { role, handle: pseudonym });
        expect(res.statusCode).toBe(400);
        expect(res.json().code).toBe("validation-failed");
        expect(res.json().errors[0].pointer).toBe("/handle");
      }
      await server.close();
    }, 60_000);

    it("sec-M2: the handle-taken problem does not echo the handle", async () => {
      const server = await make();
      const { call, token } = client(server);
      await token("participant", "zz-m2-carla");
      const res = await call("POST", "/api/v1/auth/demo-token", {
        role: "judge",
        handle: "zz-m2-carla",
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("handle-taken");
      expect(res.body).not.toContain("zz-m2-carla");
      await server.close();
    }, 60_000);

    it("sec-m2: test mode rejects a foreign Host or Origin and non-JSON test bodies", async () => {
      const server = await make();
      const { call } = client(server);
      expect(
        (await call("GET", "/healthz", undefined, undefined, { host: "127.0.0.1:21300" }))
          .statusCode,
      ).toBe(200);
      expect(
        (await call("GET", "/healthz", undefined, undefined, { host: "localhost:21310" }))
          .statusCode,
      ).toBe(200);
      const rebinding = await call("GET", "/healthz", undefined, undefined, {
        host: "evil.example:21300",
      });
      expect(rebinding.statusCode).toBe(403);
      expect(rebinding.headers["content-type"]).toMatch(/application\/problem\+json/);
      expect(rebinding.json().code).toBe("forbidden");
      const crossSite = await call("POST", "/__test__/reset", undefined, undefined, {
        origin: "https://evil.example",
      });
      expect(crossSite.statusCode).toBe(403);
      expect(
        (
          await call("POST", "/__test__/reset", undefined, undefined, {
            origin: "http://127.0.0.1:21320",
          })
        ).statusCode,
      ).toBe(204);
      const plain = await server.app.inject({
        method: "POST",
        url: "/__test__/clock",
        headers: { "content-type": "text/plain" },
        payload: JSON.stringify({ advance: "PT1H" }),
      });
      expect(plain.statusCode).toBe(415);
      expect((await call("POST", "/__test__/clock", { advance: "PT1H" })).statusCode).toBe(200);
      expect((await call("POST", "/__test__/reset")).statusCode).toBe(204);
      await server.close();
    }, 60_000);

    it("sec-n3: traceparent is echoed only when it is valid", async () => {
      const server = await make();
      const { call } = client(server);
      const valid = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
      const ok = await call("GET", "/healthz", undefined, undefined, { traceparent: valid });
      expect(ok.headers.traceparent).toBe(valid);
      const bad = await call("GET", "/healthz", undefined, undefined, {
        traceparent: "<script>alert(1)</script>",
      });
      expect(bad.headers.traceparent).toBeUndefined();
      await server.close();
    }, 60_000);
  });
}

describe("sec-m2: outside test mode the Host is not restricted", () => {
  it("answers a foreign Host", async () => {
    const server = await createServer({ testMode: false, store: "memory" });
    const res = await server.app.inject({
      method: "GET",
      url: "/healthz",
      headers: { host: "katajam.example" },
    });
    expect(res.statusCode).toBe(200);
    await server.close();
  });
});

describe("sec-M2: GraphQL reads are not stored under an Idempotency-Key", () => {
  it("replays mutations but runs queries again", async () => {
    const server = await createServer({ testMode: true, store: "memory" });
    const { call, token } = client(server);
    const jude = await token("judge", "zz-gql-jude");
    const query = { query: "{ jams(first: 5) { edges { node { slug } } } }" };
    const q1 = await call("POST", "/graphql", query, undefined, { "idempotency-key": "k-q" });
    const q2 = await call("POST", "/graphql", query, undefined, { "idempotency-key": "k-q" });
    expect(q1.statusCode).toBe(200);
    expect(q2.headers["idempotency-replayed"]).toBeUndefined();
    const mutation = { query: 'mutation { withdrawRating(submissionId: "sub_missing") }' };
    await call("POST", "/graphql", mutation, jude.accessToken, { "idempotency-key": "k-m" });
    const m2 = await call("POST", "/graphql", mutation, jude.accessToken, {
      "idempotency-key": "k-m",
    });
    expect(m2.headers["idempotency-replayed"]).toBe("true");
    await server.close();
  });
});

describe("code-m4: the chassis never stores 409 concurrent-modification", () => {
  it("runs the retry again instead of replaying the conflict", async () => {
    const chassis = createChassis({
      kata: "test",
      architecture: "test",
      testMode: false,
      clock: new TestableClock(null),
      findActiveUser: async () => null,
      idempotency: (() => {
        const store = new MemoryIdempotencyStore();
        return () => store;
      })(),
      reset: async () => undefined,
      events: async () => [],
      fingerprint: async () => ({}),
      changeScenarios: [],
    });
    let calls = 0;
    chassis.route("POST", "/things", {}, async () => {
      calls += 1;
      if (calls === 1) throw new Problem(409, "concurrent-modification", "changed concurrently");
      return { status: 201, body: { ok: true } };
    });
    const post = () =>
      chassis.app.inject({
        method: "POST",
        url: "/things",
        headers: { "idempotency-key": "k-409" },
      });
    expect((await post()).statusCode).toBe(409);
    const retry = await post();
    expect(retry.statusCode).toBe(201);
    expect(retry.headers["idempotency-replayed"]).toBeUndefined();
    expect((await post()).headers["idempotency-replayed"]).toBe("true");
    await chassis.app.close();
  });
});

describe("sec-m4: the memory idempotency store is bounded by bytes", () => {
  it("evicts the oldest entries once the byte cap is reached", async () => {
    const store = new MemoryIdempotencyStore({ maxBytes: 2_000 });
    const entry = (n: number) => ({
      hash: String(n),
      res: { status: 200, body: { pad: "x".repeat(800) } },
      at: Date.now(),
    });
    for (const n of [1, 2, 3]) await store.put(`s${n}`, entry(n));
    expect(await store.get("s1")).toBeNull();
    expect(await store.get("s2")).not.toBeNull();
    expect(await store.get("s3")).not.toBeNull();
    expect(store.bytes).toBeLessThanOrEqual(2_000);
  });
});

describe("sec-M1: GraphQL validation is linear in the fragments", () => {
  it("rejects a 30-fragment doubling chain in under 100 ms", async () => {
    const server = await createServer({ testMode: false, store: "memory" });
    const gql = (query: string) =>
      server.app.inject({
        method: "POST",
        url: "/graphql",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ query }),
      });
    await gql("{ jams(first: 1) { edges { node { slug } } } }"); // warm up
    const fragments = ["fragment F0 on Jam { slug title }"];
    for (let i = 1; i <= 30; i++)
      fragments.push(`fragment F${i} on Jam { ...F${i - 1} ...F${i - 1} }`);
    const query = `{ jam(slug: "x") { ...F30 } } ${fragments.join(" ")}`;
    const started = performance.now();
    const res = await gql(query);
    const elapsed = performance.now() - started;
    expect(res.json().errors[0].extensions.code).toBe("query-too-costly");
    expect(elapsed).toBeLessThan(100);
    await server.close();
  });

  it("limits the number of parser tokens", async () => {
    const server = await createServer({ testMode: false, store: "memory" });
    const res = await server.app.inject({
      method: "POST",
      url: "/graphql",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ query: `{ ${"__typename ".repeat(5_000)}}` }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors[0].message).toMatch(/tokens/);
    await server.close();
  });
});

describe("sec-m1: CS5 cache erasure does not wait behind webhook delivery", () => {
  it("pseudonymizes a replay within 2 s while a webhook target is slow", async () => {
    let pending = 0;
    const slow = {
      send: async (_d: WebhookDelivery) => {
        pending += 1;
        await new Promise((r) => setTimeout(r, 1_500));
        throw new Error("timeout");
      },
    };
    const server = await createServer({ testMode: true, store: "memory", webhookTransport: slow });
    const { call, token } = client(server);
    const olga = await token("organizer", "zz-olga");
    const ana = await token("participant", "zz-slow-ana");
    const dan = await token("participant", "zz-dan");
    const jam = await call(
      "POST",
      "/api/v1/jams",
      {
        slug: "jj-slow",
        title: "Slow jam",
        theme: "Echoes",
        timeZone: "UTC",
        aiPolicy: "allowed",
        criteria: [{ key: "fun", name: "Fun", weight: 1 }],
        schedule: {
          startsAt: "2027-04-01T12:00:00Z",
          submissionDeadline: "2027-04-03T12:00:00Z",
          judgingEndsAt: "2027-04-06T12:00:00Z",
        },
      },
      olga.accessToken,
    );
    expect(jam.statusCode).toBe(201);
    const hook = await call(
      "POST",
      "/api/v1/jams/jj-slow/webhooks",
      {
        url: "https://hooks.example.test/slow",
        eventTypes: ["dev.katajam.teams.MemberJoined.v1", "dev.katajam.teams.MemberLeft.v1"],
      },
      olga.accessToken,
    );
    expect(hook.statusCode).toBe(201);
    await call(
      "POST",
      "/api/v1/jams/jj-slow/phase-transitions",
      { to: "registration" },
      olga.accessToken,
    );
    const team = await call(
      "POST",
      "/api/v1/jams/jj-slow/teams",
      { name: "Cats" },
      ana.accessToken,
    );
    const teamId = team.json().id as string;
    const join = (key: string) =>
      call(
        "POST",
        `/api/v1/teams/${teamId}/members`,
        { participantId: dan.user.id },
        dan.accessToken,
        {
          "idempotency-key": key,
        },
      );
    expect((await join("k-slow")).body).toContain("zz-slow-ana");
    expect(
      (await call("DELETE", `/api/v1/participants/${ana.user.id}`, undefined, ana.accessToken))
        .statusCode,
    ).toBe(204);
    const deletedAt = performance.now();
    let clean = false;
    while (performance.now() - deletedAt < 2_000) {
      await new Promise((r) => setTimeout(r, 100));
      const replay = await join("k-slow");
      expect(replay.headers["idempotency-replayed"]).toBe("true");
      if (!replay.body.includes("zz-slow-ana")) {
        clean = true;
        break;
      }
    }
    expect(clean).toBe(true);
    expect(pending).toBeGreaterThan(0); // the slow target was really being called
    await server.close();
  }, 30_000);
});

describe("sec-m3: webhook delivery does not follow redirects", () => {
  const servers: Server[] = [];
  afterAll(() => Promise.all(servers.map((s) => new Promise((r) => s.close(r)))));
  const listen = async (handler: Parameters<typeof createHttpServer>[1]) => {
    const s = createHttpServer(handler);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };

  it("treats a 3xx answer as a failed attempt in both implementations", async () => {
    let hits = 0;
    const inner = await listen((_req, res) => {
      hits += 1;
      res.writeHead(204).end();
    });
    const outer = await listen((_req, res) => {
      res.writeHead(307, { location: `${inner}/internal` }).end();
    });
    const delivery: WebhookDelivery = {
      id: "dlv_000001",
      webhookId: "whk_1",
      url: `${outer}/hook`,
      headers: { "content-type": "application/cloudevents+json" },
      body: "{}",
      at: "2027-03-08T12:00:00Z",
    };
    await expect(new FetchTransport().send(delivery)).rejects.toThrow(/307/);
    expect(await httpPost({ url: delivery.url, headers: delivery.headers, body: "{}" })).toBe(
      false,
    );
    expect(hits).toBe(0);
  });
});

describe("sec-n4: pre-push decides from the refs git passes on stdin", () => {
  const sh = spawnSync("sh", ["-c", "echo ok"], { encoding: "utf8" });
  const scratch = mkdtempSync(join(tmpdir(), "l13-prepush-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const hook = join(import.meta.dirname, "..", "hooks", "pre-push");

  it.skipIf(sh.stdout?.trim() !== "ok")(
    "runs the gate unless every pushed ref only touches devlog/",
    () => {
      const repo = join(scratch, "repo");
      const bin = join(scratch, "bin");
      mkdirSync(repo);
      mkdirSync(bin);
      // a fake `make` that only reports that the gate ran
      writeFileSync(join(bin, "make"), "#!/bin/sh\necho GATE-RAN\n", { mode: 0o755 });
      const git = (...args: string[]) => {
        const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      git("init", "-q", "-b", "main");
      git("config", "user.email", "test@example.test");
      git("config", "user.name", "test");
      git("config", "commit.gpgsign", "false");
      writeFileSync(join(repo, "app.ts"), "export {};\n");
      git("add", ".");
      git("commit", "-qm", "base");
      const base = git("rev-parse", "HEAD");
      git("branch", "upstream-base");
      // main only adds a devlog line on top of its upstream
      mkdirSync(join(repo, "devlog"));
      writeFileSync(join(repo, "devlog", "ci.jsonl"), "{}\n");
      git("add", ".");
      git("commit", "-qm", "devlog");
      const devlogOnly = git("rev-parse", "HEAD");
      git("branch", "--set-upstream-to=upstream-base");
      // another branch carries code
      git("checkout", "-qb", "feature", base);
      writeFileSync(join(repo, "app.ts"), "export const x = 1;\n");
      git("commit", "-qam", "code");
      const code = git("rev-parse", "HEAD");
      git("checkout", "-q", "main");

      const zero = "0".repeat(40);
      const run = (stdin: string) =>
        spawnSync("sh", [hook, "origin", "https://example.test/repo.git"], {
          cwd: repo,
          input: stdin,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`,
          },
        }).stdout;

      // pushing the code branch while main's upstream diff is devlog-only: the gate runs
      expect(run(`refs/heads/feature ${code} refs/heads/feature ${base}\n`)).toContain("GATE-RAN");
      // a devlog-only push skips it
      expect(run(`refs/heads/main ${devlogOnly} refs/heads/main ${base}\n`)).not.toContain(
        "GATE-RAN",
      );
      // unsure (new remote branch, unknown remote sha): the gate runs
      expect(run(`refs/heads/main ${devlogOnly} refs/heads/main ${zero}\n`)).toContain("GATE-RAN");
      expect(run(`refs/heads/main ${devlogOnly} refs/heads/main ${"1".repeat(40)}\n`)).toContain(
        "GATE-RAN",
      );
    },
  );
});
