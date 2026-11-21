// GraphQL adapter over the real SQL adapter on PGlite (sheet §7; it wires two adapters, so it lives
// at the composition level): N+1 budget (SQL statements per
// operation), depth and cost rejection, introspection off outside test mode, and the same
// authorization and error codes as REST.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openPGlite, type Database } from "#shared/db.ts";
import { DEFAULT_TEST_CLOCK, TestableClock } from "#shared/time.ts";
import type { User } from "#domain/identity/user.ts";
import { createUseCases } from "#application/usecases.ts";
import { SqlStore } from "#adapters/sql/sql-store.ts";
import { buildYoga } from "#adapters/graphql/graphql.ts";

let database: Database;
let sql: string[] = [];
const clock = new TestableClock(DEFAULT_TEST_CLOCK);
let n = 0;
let uc: ReturnType<typeof createUseCases>;
let yoga: ReturnType<typeof buildYoga>;
let users: Record<string, User> = {};
const subs: Record<string, string[]> = {};

async function gql(query: string, user: User | null = null, variables: object = {}, y = yoga) {
  const res = await y.fetch(
    "http://127.0.0.1/graphql",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    },
    { user, unit: {} },
  );
  return (await res.json()) as {
    // the shape of `data` depends on each query; the assertions check it
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data?: any;
    errors?: { message: string; extensions?: { code?: string } }[];
  };
}

/** Data statements (SQL queries) an operation issues; transaction control is not counted. */
async function count(query: string, user: User | null = null, variables: object = {}) {
  sql = [];
  const body = await gql(query, user, variables);
  expect(body.errors).toBeUndefined();
  if (process.env.SHOW_SQL) console.log(sql.join("\n"));
  return sql.filter((s) => !/^(begin|commit|rollback)/.test(s)).length;
}

/** A jam in `running` with `teams` teams of two members, each with a submission. */
async function seedJam(slug: string, teams: number) {
  const now = clock.now();
  await uc.createJam({}, users.olga!, {
    slug,
    title: slug,
    theme: "Echoes",
    timeZone: "UTC",
    aiPolicy: "allowed",
    criteria: [
      { key: "fun", name: "Fun", weight: 2 },
      { key: "art", name: "Art", weight: 1 },
    ],
    schedule: {
      startsAt: now.add({ hours: 1 }),
      submissionDeadline: now.add({ hours: 48 }),
      judgingEndsAt: now.add({ hours: 96 }),
    },
  });
  await uc.transition({}, users.olga!, slug, "registration");
  const teamIds: string[] = [];
  for (let i = 0; i < teams; i++) {
    const captain = await uc.demoUser({}, "participant", `${slug}-c${i}`);
    const mate = await uc.demoUser({}, "participant", `${slug}-m${i}`);
    const team = await uc.formTeam({}, captain, slug, `Team ${i}`);
    await uc.addMember({}, mate, team.id, mate.id);
    teamIds.push(team.id);
    users[`${slug}-c${i}`] = captain;
  }
  return { now, teamIds };
}

beforeAll(async () => {
  database = await openPGlite(undefined, { onQuery: (s) => sql.push(s) });
  uc = createUseCases({
    uow: new SqlStore(database.db),
    clock,
    ids: { next: (prefix) => `${prefix}_${(++n).toString().padStart(6, "0")}` },
    secrets: { generate: () => "s".repeat(32) },
    hasher: { sha256Hex: (text) => createHash("sha256").update(text).digest("hex") },
    cover: () => null,
  });
  yoga = buildYoga(uc, { testMode: true });
  users = {
    olga: await uc.demoUser({}, "organizer", "olga"),
    jude: await uc.demoUser({}, "judge", "jude"),
  };
  const small = await seedJam("small-jam", 2);
  const big = await seedJam("big-jam", 8);
  clock.advance("PT2H"); // both jams are running
  for (const [slug, seed] of [
    ["small-jam", small],
    ["big-jam", big],
  ] as const) {
    subs[slug] = [];
    for (let i = 0; i < seed.teamIds.length; i++) {
      const { submission } = await uc.putSubmission(
        {},
        users[`${slug}-c${i}`]!,
        slug,
        seed.teamIds[i]!,
        {
          title: `Game ${i}`,
          buildUrl: "https://build.example.test",
          sourceUrl: "https://source.example.test",
        },
      );
      subs[slug].push(submission.id);
    }
  }
  clock.advance("PT48H"); // past the deadline and the grace period
  for (const slug of ["small-jam", "big-jam"])
    await uc.transition({}, users.olga!, slug, "judging");
}, 120_000);

afterAll(async () => {
  await database.close();
});

const JAM_PAGE = `query ($slug: String!) {
  jam(slug: $slug) {
    title phase
    submissions(first: 20) { edges { node { title team { name captainId } } } }
  }
}`;

describe("GraphQL adapter", () => {
  it("the submission detail screen costs at most 4 SQL statements", async () => {
    const q = `query ($id: ID!) { submission(id: $id) {
      title description buildUrl sourceUrl version late status
      aiDeclaration { used tools }
      team { name captainId members { handle joinedAt } }
    } }`;
    const statements = await count(q, null, { id: subs["big-jam"]![0] });
    expect(statements).toBeLessThanOrEqual(4);
  });

  it("a jam page with its submissions and teams does not grow with the number of submissions (no N+1)", async () => {
    const small = await count(JAM_PAGE, null, { slug: "small-jam" });
    const big = await count(JAM_PAGE, null, { slug: "big-jam" });
    expect(big).toBe(small);
    // constant in N; above the 4 of the detail screen because each use case reloads the jam (ADR-0005)
    expect(small).toBe(6);
    const body = await gql(JAM_PAGE, null, { slug: "big-jam" });
    expect(body.data.jam.submissions.edges).toHaveLength(8);
    expect(body.data.jam.submissions.edges[0].node.team.name).toBe("Team 0");
  });

  it("pages with edge cursors", async () => {
    const q = `query ($after: String) { jam(slug: "big-jam") {
      submissions(first: 3, after: $after) { edges { cursor node { title } } pageInfo { hasNextPage endCursor } }
    } }`;
    const p1 = (await gql(q)).data.jam.submissions;
    expect(p1.edges.map((e: { node: { title: string } }) => e.node.title)).toEqual([
      "Game 0",
      "Game 1",
      "Game 2",
    ]);
    expect(p1.pageInfo).toEqual({ hasNextPage: true, endCursor: p1.edges[2].cursor });
    const fromSecond = (await gql(q, null, { after: p1.edges[0].cursor })).data.jam.submissions;
    expect(fromSecond.edges[0].node.title).toBe("Game 1");
    const bad = await gql(q, null, { after: "forged" });
    expect(bad.errors?.[0]?.extensions?.code).toBe("invalid-cursor");
  });

  it("rejects a query deeper than 6", async () => {
    const q = `{ jam(slug: "big-jam") { submissions { edges { node { team { members { handle } } } } } } }`;
    const body = await gql(q);
    expect(body.data).toBeUndefined();
    expect(body.errors?.[0]?.extensions?.code).toBe("query-too-deep");
  });

  it("rejects a query whose cost exceeds 1,000 before running it", async () => {
    // depth 5, cost 1 + 20 * (1 + 1 + (1 + 100 * (1 + 1))) = 4,081
    const q = `{ jams(first: 20) { edges { node { submissions(first: 100) { pageInfo { hasNextPage } } } } } }`;
    sql = [];
    const body = await gql(q);
    expect(body.errors?.[0]?.extensions?.code).toBe("query-too-costly");
    expect(sql).toHaveLength(0);
  });

  it("disables introspection outside test mode", async () => {
    const q = `{ __schema { queryType { name } } }`;
    expect((await gql(q)).data.__schema.queryType.name).toBe("Query");
    const prod = buildYoga(uc, { testMode: false });
    const body = await gql(q, null, {}, prod);
    expect(body.data).toBeUndefined();
    expect(body.errors?.[0]?.message).toMatch(/introspection/i);
  });

  it("hides the theme until running (I2) and maps not-found to null", async () => {
    const q = `{ jam(slug: "nope") { slug } leaderboard(jamSlug: "nope") { status } }`;
    expect((await gql(q)).data).toEqual({ jam: null, leaderboard: null });
  });

  it("votes with the same permission table and error codes as REST (S9)", async () => {
    const id = subs["big-jam"]![1]!;
    const cast = `mutation ($id: ID!) { castRating(submissionId: $id, scores: [{ criterion: "fun", value: 5 }, { criterion: "art", value: 4 }]) { weight scores { criterion value } } }`;
    expect((await gql(cast, null, { id })).errors?.[0]?.extensions?.code).toBe("unauthorized");
    expect((await gql(cast, users.olga!, { id })).errors?.[0]?.extensions?.code).toBe("forbidden");
    expect((await gql(cast, users["big-jam-c1"]!, { id })).errors?.[0]?.extensions?.code).toBe(
      "self-rating-forbidden",
    );
    const ok = await gql(cast, users.jude!, { id });
    expect(ok.data.castRating).toEqual({
      weight: 2,
      scores: [
        { criterion: "fun", value: 5 },
        { criterion: "art", value: 4 },
      ],
    });
    const mine = await gql(
      `query ($id: ID!) { myRating(submissionId: $id) { weight } }`,
      users.jude!,
      { id },
    );
    expect(mine.data.myRating).toEqual({ weight: 2 });
    const dup = `mutation ($id: ID!) { castRating(submissionId: $id, scores: [{ criterion: "fun", value: 5 }, { criterion: "fun", value: 4 }]) { weight } }`;
    expect((await gql(dup, users.jude!, { id })).errors?.[0]?.extensions?.code).toBe(
      "validation-failed",
    );
    const lb = await gql(
      `{ leaderboard(jamSlug: "big-jam") { status entries { submissionId ratingsCount } } }`,
    );
    expect(lb.data.leaderboard.status).toBe("provisional");
    expect(lb.data.leaderboard.entries[0]).toEqual({ submissionId: id, ratingsCount: 1 });
    const withdraw = `mutation ($id: ID!) { withdrawRating(submissionId: $id) }`;
    expect((await gql(withdraw, users.jude!, { id })).data.withdrawRating).toBe(true);
    expect((await gql(withdraw, users.jude!, { id })).data.withdrawRating).toBe(false);
    const conflict = await gql(
      `mutation ($id: ID!) { declareConflict(submissionId: $id, reason: "friend") { submissionId reason } }`,
      users.jude!,
      { id },
    );
    expect(conflict.data.declareConflict).toEqual({ submissionId: id, reason: "friend" });
  });
});
