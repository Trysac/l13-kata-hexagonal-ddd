// GraphQL primary adapter (ADR-0005): GraphQL Yoga over the shared chassis at POST /graphql, schema
// loaded from the spec SDL. Resolvers translate arguments to the same use cases the REST adapter
// calls (authorization lives there, S9) and DomainError codes to `extensions.code`. Teams are read
// through a per-request DataLoader so a list of submissions costs one batch, not one query each.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import DataLoader from "dataloader";
import { getOperationAST, GraphQLError, NoSchemaIntrospectionCustomRule, parse } from "graphql";
import { createSchema, createYoga, type Plugin } from "graphql-yoga";
import type { Chassis, Ctx } from "#shared/chassis.ts";
import { decodeCursor, encodeCursor, Problem, SPEC_DIR } from "#shared/http.ts";
import type { User } from "#domain/identity/user.ts";
import { DomainError, NotFoundError } from "#domain/shared/domain.ts";
import type { UnitContext } from "#application/ports.ts";
import type { UseCases } from "#application/usecases.ts";
import type { SubmissionView, TeamView } from "#application/views.ts";
import { costLimitRule, depthLimitRule, MAX_FIRST, MAX_TOKENS } from "./limits.ts";

const SDL = readFileSync(join(SPEC_DIR, "graphql", "katajam.graphql"), "utf8");

interface Context {
  user: User | null;
  unit: UnitContext;
  teams: DataLoader<string, TeamView | null>;
}

/** Domain and HTTP problems become GraphQL errors with the same code as REST. */
function toGraphQLError(e: unknown): unknown {
  if (e instanceof DomainError || e instanceof Problem)
    return new GraphQLError(e.message, { extensions: { code: e.code } });
  return e;
}

async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw toGraphQLError(e);
  }
}

/** Reads that answer null instead of not-found, as the SDL types them nullable. */
async function orNull<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof DomainError && e.code === "not-found") return null;
    throw toGraphQLError(e);
  }
}

function me(ctx: Context): User {
  if (!ctx.user)
    throw new GraphQLError("a valid Bearer token is required", {
      extensions: { code: "unauthorized" },
    });
  return ctx.user;
}

function firstOf(first: number): number {
  if (!Number.isInteger(first) || first < 1 || first > MAX_FIRST)
    throw new GraphQLError(`first must be an integer from 1 to ${MAX_FIRST}`, {
      extensions: { code: "validation-failed" },
    });
  return first;
}

function connection<T>(page: { items: T[]; lastKey: string | null; keys: string[] }, list: string) {
  return {
    edges: page.items.map((node, i) => ({ node, cursor: encodeCursor(page.keys[i]!, list)! })),
    pageInfo: {
      hasNextPage: page.lastKey !== null,
      endCursor: page.keys.length ? encodeCursor(page.keys[page.keys.length - 1]!, list) : null,
    },
  };
}

const scoreList = (scores: Record<string, number>) =>
  Object.entries(scores).map(([criterion, value]) => ({ criterion, value }));

type Args = Record<string, unknown>;
type JamParent = { slug: string };

export function buildYoga(uc: UseCases, opts: { testMode: boolean }) {
  const resolvers = {
    Query: {
      jam: (_: unknown, a: Args, c: Context) =>
        orNull(() => uc.getJam(c.unit, c.user, a.slug as string)),
      jams: (_: unknown, a: Args, c: Context) =>
        guard(async () =>
          connection(
            await uc.listJams(
              c.unit,
              c.user,
              decodeCursor((a.after as string | undefined) ?? undefined, "jams"),
              firstOf(a.first as number),
            ),
            "jams",
          ),
        ),
      submission: (_: unknown, a: Args, c: Context) =>
        guard(async () => {
          const detail = await uc.submissionDetail(c.unit, a.id as string);
          if (!detail) return null;
          c.teams.prime(detail.team.id, detail.team);
          return detail.submission;
        }),
      team: (_: unknown, a: Args, c: Context) => guard(() => c.teams.load(a.id as string)),
      leaderboard: (_: unknown, a: Args, c: Context) =>
        orNull(() => uc.leaderboard(c.unit, a.jamSlug as string)),
      myRating: (_: unknown, a: Args, c: Context) =>
        orNull(async () => {
          const r = await uc.getRating(c.unit, me(c), a.submissionId as string);
          return { ...r, scores: scoreList(r.scores) };
        }),
    },
    Mutation: {
      castRating: (_: unknown, a: Args, c: Context) =>
        guard(async () => {
          const list = a.scores as { criterion: string; value: number }[];
          const scores = Object.fromEntries(list.map((s) => [s.criterion, s.value]));
          if (Object.keys(scores).length !== list.length)
            throw new DomainError("validation-failed", "a criterion appears twice");
          const { rating } = await uc.castRating(c.unit, me(c), a.submissionId as string, scores);
          return { ...rating, scores: scoreList(rating.scores) };
        }),
      withdrawRating: (_: unknown, a: Args, c: Context) =>
        guard(async () => {
          try {
            await uc.withdrawRating(c.unit, me(c), a.submissionId as string);
            return true;
          } catch (e) {
            // no rating to withdraw is a false, a missing submission stays an error
            if (e instanceof NotFoundError && e.subject === "rating") return false;
            throw e;
          }
        }),
      declareConflict: (_: unknown, a: Args, c: Context) =>
        guard(() =>
          uc.declareConflict(
            c.unit,
            me(c),
            a.submissionId as string,
            (a.reason as string | null) ?? undefined,
          ),
        ),
    },
    Jam: {
      submissions: (jam: JamParent, a: Args, c: Context) =>
        guard(async () => {
          const list = `submissions:${jam.slug}`;
          const after = decodeCursor((a.after as string | null) ?? undefined, list);
          return connection(
            await uc.listSubmissions(c.unit, jam.slug, after, firstOf(a.first as number)),
            list,
          );
        }),
      leaderboard: (jam: JamParent, _: Args, c: Context) =>
        guard(() => uc.leaderboard(c.unit, jam.slug)),
    },
    Submission: {
      team: (s: SubmissionView, _: Args, c: Context) =>
        guard(async () => (await c.teams.load(s.teamId))!),
    },
    LeaderboardEntry: {
      criteria: (e: { criteria?: Record<string, number> }) =>
        e.criteria
          ? Object.entries(e.criteria).map(([criterion, mean]) => ({ criterion, mean }))
          : null,
    },
  };

  const limits: Plugin = {
    // security review M1: the parser stops after MAX_TOKENS tokens
    onParse({ setParseFn }) {
      setParseFn((source, options) => parse(source, { ...options, maxTokens: MAX_TOKENS }));
    },
    onValidate({ addValidationRule }) {
      addValidationRule(depthLimitRule);
      addValidationRule(costLimitRule);
      if (!opts.testMode) addValidationRule(NoSchemaIntrospectionCustomRule);
    },
  };

  return createYoga<{ user: User | null; unit: UnitContext }>({
    schema: createSchema({ typeDefs: SDL, resolvers }),
    graphqlEndpoint: "/graphql",
    graphiql: false,
    landingPage: false,
    logging: false,
    plugins: [limits],
    context: ({ user, unit }) => ({
      teams: new DataLoader<string, TeamView | null>(async (ids) => {
        const found = new Map((await uc.teamsByIds(unit, ids)).map((t) => [t.id, t]));
        return ids.map((id) => found.get(id) ?? null);
      }),
      user,
      unit,
    }),
  });
}

/**
 * Whether a GraphQL response may be stored under its Idempotency-Key (security review M2, code
 * review m4): only mutations are, never a read (a query can select any shape, so a stored read
 * could keep a deleted participant's handle) and never a lost optimistic race.
 */
export function storableResponse(raw: string, body: unknown): boolean {
  let operation;
  try {
    const request = JSON.parse(raw) as { query?: unknown; operationName?: unknown };
    if (typeof request.query !== "string") return false;
    const document = parse(request.query, { maxTokens: MAX_TOKENS });
    const name = typeof request.operationName === "string" ? request.operationName : null;
    operation = getOperationAST(document, name);
  } catch {
    return false;
  }
  if (operation?.operation !== "mutation") return false;
  const errors = (body as { errors?: { extensions?: { code?: unknown } }[] } | null)?.errors ?? [];
  return !errors.some((e) => e.extensions?.code === "concurrent-modification");
}

/** Mounts POST /graphql on the chassis (same auth, request id, trace and Idempotency-Key handling as REST). */
export function registerGraphql(
  chassis: Chassis<User>,
  uc: UseCases,
  opts: { testMode: boolean },
): void {
  const yoga = buildYoga(uc, opts);
  const storeResponse = (ctx: Ctx<User>, res: { body?: unknown }) =>
    storableResponse(ctx.raw, res.body);
  chassis.route("POST", "/graphql", { storeResponse }, async (ctx: Ctx<User>) => {
    const res = await yoga.fetch(
      "http://127.0.0.1/graphql",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/graphql-response+json",
        },
        body: ctx.raw,
      },
      { user: ctx.user, unit: ctx.traceparent ? { traceparent: ctx.traceparent } : {} },
    );
    return { status: res.status, body: await res.json() };
  });
}
