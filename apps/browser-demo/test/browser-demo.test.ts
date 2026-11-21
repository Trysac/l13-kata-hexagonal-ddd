// The service-worker REST adapter (adapters/sw) wired by the demo's composition root to the
// memory store, exercised in Node with the Fetch API's own Request and Response.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { PROBLEMS } from "#adapters/sw/sw.ts";
import { composeDemo, type Demo } from "../src/compose.ts";
import { createHash as shimHash, randomBytes as shimRandom } from "../src/node-crypto-shim.ts";
import { DEMO_JAM_REF, loadSeed, selectJam, type SeedResult } from "../src/seed.ts";
import { sha256Hex } from "../src/web-crypto.ts";

const SPEC = new URL("../../../vendor/katajam-spec/", import.meta.url);
const SNAPSHOT = readFileSync(new URL("seed/snapshot/katajam-seed-v1.ndjson", SPEC), "utf8");
const BASE = "https://demo.example.test/l13-kata-hexagonal-ddd/";
const API = `${BASE}api/v1/`;

interface Json {
  [k: string]: unknown;
}

let demo: Demo;
let seed: SeedResult;

const send = async (
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; raw?: string; type?: string } = {},
) => {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined || opts.raw !== undefined)
    headers["content-type"] = opts.type ?? "application/json";
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const res = await demo.handle(
    new Request(path.startsWith("http") ? path : API + path, {
      method,
      headers,
      ...(opts.raw !== undefined
        ? { body: opts.raw }
        : opts.body !== undefined
          ? { body: JSON.stringify(opts.body) }
          : {}),
    }),
  );
  if (!res) return { res: null, body: null as unknown as Json };
  const text = await res.text();
  return { res, body: (text ? JSON.parse(text) : null) as Json };
};

const signIn = async (role: string, handle: string, judgeType?: string) => {
  const { body } = await send("POST", "auth/demo-token", {
    body: { role, handle, ...(judgeType ? { judgeType } : {}) },
  });
  return { token: body.accessToken as string, user: body.user as { id: string } };
};

beforeAll(async () => {
  demo = composeDemo(BASE);
  seed = await loadSeed(demo, selectJam(SNAPSHOT, DEMO_JAM_REF, 40));
  demo.clock.set(Temporal.Instant.from(seed.finalClock));
});

describe("seed of the demo jam through the sw adapter", () => {
  it("replays every selected record with the documented outcome", () => {
    expect(seed.failures).toEqual([]);
    const counts = demo.fingerprint().counts;
    expect(counts).toMatchObject({
      jams: 1,
      teams: 40,
      members: 133,
      submissions: 38,
      ratings: 40,
    });
    expect(demo.fingerprint().checksums.phases).toBe("tiny-worlds-2027:judging");
    expect(seed.people.judges).toHaveLength(12);
  });
});

describe("S9: only /api/v1/* below the base, same origin", () => {
  it.each([
    "https://other.example.test/l13-kata-hexagonal-ddd/api/v1/jams",
    "https://demo.example.test/api/v1/jams",
    "https://demo.example.test/l13-kata-hexagonal-ddd/",
    "https://demo.example.test/l13-kata-hexagonal-ddd/sw.js",
    "https://demo.example.test/l13-kata-hexagonal-ddd/assets/index.js",
    "https://demo.example.test/l13-kata-hexagonal-ddd/api/v2/jams",
    "https://demo.example.test/l13-kata-hexagonal-ddd/api/v1",
  ])("leaves %s to the network", async (url) => {
    expect(demo.api.handles(new Request(url))).toBe(false);
    expect((await send("GET", url)).res).toBeNull();
  });

  it("answers below the sub-path and builds locations under it", async () => {
    const { res, body } = await send("GET", "jams");
    expect(res!.status).toBe(200);
    expect((body.data as { slug: string }[]).map((j) => j.slug)).toEqual(["tiny-worlds-2027"]);
    const org = await signIn("organizer", "visitor-organizer");
    const created = await send("POST", "jams", {
      token: org.token,
      body: {
        slug: "sub-path-jam",
        title: "Sub-path jam",
        theme: "Paths",
        timeZone: "UTC",
        aiPolicy: "allowed",
        maxTeamSize: 3,
        criteria: [{ key: "fun", name: "Fun", weight: 1 }],
        schedule: {
          startsAt: "2027-04-01T00:00:00Z",
          submissionDeadline: "2027-04-03T00:00:00Z",
          judgingEndsAt: "2027-04-05T00:00:00Z",
        },
      },
    });
    expect(created.res!.status).toBe(201);
    expect(created.res!.headers.get("location")).toBe(
      "/l13-kata-hexagonal-ddd/api/v1/jams/sub-path-jam",
    );
  });

  it("answers an unknown API path with a 404 problem", async () => {
    const { res, body } = await send("GET", "nothing-here");
    expect(res!.status).toBe(404);
    expect(res!.headers.get("content-type")).toBe("application/problem+json");
    expect(body).toMatchObject({
      type: "https://katajam.example/problems/not-found",
      title: "The resource does not exist",
      status: 404,
      code: "not-found",
      instance: "/l13-kata-hexagonal-ddd/api/v1/nothing-here",
    });
  });
});

describe("REST shapes of the demo flow", () => {
  const slug = "tiny-worlds-2027";

  it("reads a jam, pages its submissions and opens one with its team", async () => {
    const jam = await send("GET", `jams/${slug}`);
    expect(jam.body).toMatchObject({ slug, phase: "judging" });
    const first = await send("GET", `jams/${slug}/submissions?limit=5`);
    const page = first.body.data as { id: string; teamId: string; title: string }[];
    expect(page).toHaveLength(5);
    const next = await send(
      "GET",
      `jams/${slug}/submissions?limit=5&cursor=${String(first.body.nextCursor)}`,
    );
    expect((next.body.data as { id: string }[])[0]!.id).not.toBe(page[0]!.id);
    const sub = await send("GET", `submissions/${page[0]!.id}`);
    expect(sub.body).toMatchObject({ id: page[0]!.id, title: page[0]!.title, status: "locked" });
    expect(sub.body.coverSvg).toMatch(/^<svg /);
    const team = await send("GET", `teams/${page[0]!.teamId}`);
    expect((team.body.members as unknown[]).length).toBeGreaterThan(0);
  });

  it("rejects a cursor of another list and a limit out of range", async () => {
    const jams = await send("GET", "jams?limit=1");
    expect(jams.body.nextCursor).not.toBeNull();
    const wrong = await send(
      "GET",
      `jams/${slug}/submissions?cursor=${String(jams.body.nextCursor)}`,
    );
    expect(wrong.res!.status).toBe(400);
    expect(wrong.body.code).toBe("invalid-cursor");
    const garbage = await send("GET", "jams?cursor=%%%");
    expect(garbage.body.code).toBe("invalid-cursor");
    const limit = await send("GET", "jams?limit=0");
    expect(limit.res!.status).toBe(400);
    expect(limit.body).toMatchObject({
      code: "validation-failed",
      errors: [{ pointer: "/limit" }],
    });
  });

  it("casts and replaces a rating and the provisional leaderboard counts it", async () => {
    const subs = (await send("GET", `jams/${slug}/submissions?limit=100`)).body.data as {
      id: string;
    }[];
    const target = subs[subs.length - 1]!.id;
    const count = async () =>
      (
        (await send("GET", `jams/${slug}/leaderboard`)).body.entries as {
          submissionId: string;
          ratingsCount: number;
        }[]
      ).find((e) => e.submissionId === target)!.ratingsCount;
    const before = await count();
    const judge = await signIn("judge", "visitor-judge", "guest");
    const scores = { fun: 4, graphics: 3, audio: 2, theme: 5 };
    const cast = await send("PUT", `submissions/${target}/ratings/me`, {
      token: judge.token,
      body: { scores },
    });
    expect(cast.res!.status).toBe(201);
    expect(cast.body).toMatchObject({ submissionId: target, raterId: judge.user.id, scores });
    expect(await count()).toBe(before + 1);
    const again = await send("PUT", `submissions/${target}/ratings/me`, {
      token: judge.token,
      body: { scores: { ...scores, fun: 1 } },
    });
    expect(again.res!.status).toBe(200);
    expect(await count()).toBe(before + 1);
    const mine = await send("GET", `submissions/${target}/ratings/me`, { token: judge.token });
    expect((mine.body.scores as { fun: number }).fun).toBe(1);
  });

  it("maps a domain rule to its problem: members may not rate their own submission", async () => {
    const sub = (
      (await send("GET", `jams/${slug}/submissions?limit=1`)).body.data as {
        id: string;
        teamId: string;
      }[]
    )[0]!;
    const team = (await send("GET", `teams/${sub.teamId}`)).body as {
      members: { handle: string }[];
    };
    const member = await signIn("participant", team.members[0]!.handle);
    const { res, body } = await send("PUT", `submissions/${sub.id}/ratings/me`, {
      token: member.token,
      body: { scores: { fun: 5, graphics: 5, audio: 5, theme: 5 } },
    });
    expect(res!.status).toBe(403);
    expect(body).toMatchObject({
      code: "self-rating-forbidden",
      title: "Members may not rate their own submission",
      status: 403,
    });
  });

  it("requires a token, a JSON content type and a JSON object body", async () => {
    const path = "submissions/sub_unknown/ratings/me";
    const anon = await send("PUT", path, { body: { scores: {} } });
    expect(anon.res!.status).toBe(401);
    expect(anon.res!.headers.get("www-authenticate")).toBe("Bearer");
    const bad = await send("PUT", path, { body: { scores: {} }, token: "nope" });
    expect(bad.res!.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
    const judge = await signIn("judge", "visitor-judge", "guest");
    const text = await send("PUT", path, { token: judge.token, raw: "{}", type: "text/plain" });
    expect(text.res!.status).toBe(415);
    expect(text.body.code).toBe("unsupported-media-type");
    const broken = await send("PUT", path, { token: judge.token, raw: "{" });
    expect(broken.res!.status).toBe(400);
    expect(broken.body.code).toBe("validation-failed");
    const missing = await send("PUT", path, { token: judge.token, body: { scores: { fun: 3 } } });
    expect(missing.res!.status).toBe(404);
  });
});

describe("browser-safe platform pieces", () => {
  it("keeps the problem catalog of the vendored spec, plus the kata extension", () => {
    const catalog = (
      parse(readFileSync(new URL("openapi/problems.yaml", SPEC), "utf8")) as {
        problems: { code: string; status: number; title: string }[];
      }
    ).problems;
    const expected = Object.fromEntries(
      catalog.map((p) => [p.code, { status: p.status, title: p.title }]),
    );
    expected["concurrent-modification"] = {
      status: 409,
      title: "The resource changed concurrently; retry the request",
    };
    expect(PROBLEMS).toEqual(expected);
  });

  it("hashes like node:crypto", () => {
    for (const text of ["", "abc", "Tiny Worlds Jam 2027", "ñandú 🎮".repeat(40)]) {
      const node = createHash("sha256").update(text, "utf8").digest("hex");
      expect(sha256Hex(text)).toBe(node);
      expect(shimHash("sha256").update(text, "utf8").digest("hex")).toBe(node);
    }
    expect(shimRandom(6).toString("hex")).toMatch(/^[0-9a-f]{12}$/);
  });
});
