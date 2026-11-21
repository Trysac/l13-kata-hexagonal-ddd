// Primary adapter: REST over the Fetch API (spec openapi/katajam.openapi.yaml), for a service
// worker. It maps a `Request` to the use cases and their result (or DomainError) to a `Response`
// with the same shapes as adapters/rest/rest.ts; no rule lives here. It answers only `/api/v1/*`
// below its own API root (same origin, same sub-path): `handle` returns null for anything else,
// so the service worker lets the browser fetch it (L13 sheet S9).
//
// Browser-safe on purpose: packages/shared/src/http.ts reads the spec with node:fs and signs
// cursors with node:crypto, so this adapter keeps a minimal pure copy of what it needs: the
// problem catalog (status and title per code, checked against the vendored spec by its test) and
// list-bound cursors. Cursors are not signed here: the whole store lives in the visitor's tab.
// Request bodies are validated against the same vendored JSON Schemas as REST, by the small
// interpreter in ./schema.ts (Ajv needs `new Function`, which the demo's CSP forbids), and give
// the same `400 validation-failed` with JSON pointers. Each route names the schema adapters/rest
// names; the browser demo's test compares both route tables (method, path, auth, schema).
//
// Not implemented on purpose: `Idempotency-Key` (spec domain.md §8, I10). The header is accepted
// and ignored; every POST, PUT and DELETE runs. The page and this adapter share one browser
// process, so there is no network hop over which a request could be retried, and the store is
// memory that the next worker start discards anyway. A replay cache would add code to the bundle
// and protect nothing.
import type { JudgeType, Role, User } from "#domain/identity/user.ts";
import type { ExtendBy, NewJam } from "#domain/jams/jam.ts";
import type { Phase } from "#domain/jams/phase.ts";
import { DomainError, type RuleCode } from "#domain/shared/domain.ts";
import type { SubmissionInput, UseCases, WebhookInput } from "#application/usecases.ts";
import { validate } from "./schema.ts";

export const PROBLEM_BASE = "https://katajam.example/problems/";

type HttpCode =
  | RuleCode
  | "invalid-cursor"
  | "unauthorized"
  | "unsupported-media-type"
  | "idempotency-mismatch"
  | "rate-limited"
  | "internal";

/** Status and title of every problem code (spec openapi/problems.yaml plus the kata extension). */
export const PROBLEMS: Record<HttpCode, { status: number; title: string }> = {
  "validation-failed": { status: 400, title: "Request body or parameters are invalid" },
  "invalid-cursor": { status: 400, title: "The pagination cursor is not valid" },
  unauthorized: { status: 401, title: "Authentication is required" },
  forbidden: { status: 403, title: "The caller may not perform this action" },
  "not-team-member": { status: 403, title: "Only team members may change the submission" },
  "self-rating-forbidden": { status: 403, title: "Members may not rate their own submission" },
  "conflict-of-interest": {
    status: 403,
    title: "The rater declared a conflict with this submission",
  },
  "not-found": { status: 404, title: "The resource does not exist" },
  "slug-taken": { status: 409, title: "Another jam already uses this slug" },
  "handle-taken": { status: 409, title: "The handle belongs to a user with another role" },
  "invalid-phase-transition": { status: 409, title: "A jam can only advance to its next phase" },
  "team-name-taken": { status: 409, title: "Another team in this jam uses this name" },
  "already-in-team": {
    status: 409,
    title: "The participant already belongs to a team in this jam",
  },
  "team-full": { status: 409, title: "The team reached the maximum size of the jam" },
  "team-registration-closed": {
    status: 409,
    title: "Teams can change only during registration or running",
  },
  "submissions-not-open": { status: 409, title: "Submissions open when the jam is running" },
  "submission-locked": { status: 409, title: "The submission deadline and grace period are over" },
  "rating-closed": { status: 409, title: "Ratings are accepted only while the jam is in judging" },
  "conflict-already-declared": {
    status: 409,
    title: "This conflict of interest was already declared",
  },
  "extension-not-allowed": {
    status: 409,
    title: "Deadlines can be extended only before submissions close",
  },
  "unsupported-media-type": { status: 415, title: "The body must be application/json" },
  "ai-declaration-required": { status: 422, title: "This jam requires an AI usage declaration" },
  "ai-policy-violation": { status: 422, title: "This jam forbids the use of AI tools" },
  "criteria-mismatch": { status: 422, title: "Scores must cover exactly the criteria of the jam" },
  "idempotency-mismatch": {
    status: 422,
    title: "The Idempotency-Key was used with a different request",
  },
  "reserved-criterion-key": { status: 422, title: "The criterion key ai-usage is reserved" },
  "rate-limited": { status: 429, title: "Too many requests" },
  internal: { status: 500, title: "Unexpected server error" },
  "concurrent-modification": {
    status: 409,
    title: "The resource changed concurrently; retry the request",
  },
};

/** An error of this adapter that becomes an RFC 9457 problem. */
class HttpProblem extends Error {
  readonly code: HttpCode;
  readonly errors: { pointer: string; detail: string }[] | undefined;
  readonly headers: Record<string, string>;
  constructor(
    code: HttpCode,
    detail: string,
    pointer?: string | { pointer: string; detail: string }[],
    headers: Record<string, string> = {},
  ) {
    super(detail);
    this.code = code;
    this.errors = typeof pointer === "string" ? [{ pointer, detail }] : pointer;
    this.headers = headers;
  }
}

/** Lifetime of a demo access token, advertised as `expiresIn` (spec: 3600 s, like REST). */
export const TOKEN_TTL_SECONDS = 3600;

/** Opaque access tokens; the composition root decides how they are made. */
export interface TokenPort {
  /** A new token for `user`, valid for TOKEN_TTL_SECONDS. */
  issue(user: User): string;
  /** The user id behind a token, or null when the token is unknown or expired. */
  userIdOf(token: string): string | null;
}

/** One route as declared, for the parity test with adapters/rest (path below `api/v1/`). */
export interface RouteInfo {
  method: Method;
  path: string;
  auth: boolean;
  schema: string | undefined;
}

export interface SwAdapterOptions {
  uc: UseCases;
  tokens: TokenPort;
  /** Base URL the API lives under, e.g. the service worker scope `https://host/sub-path/`. */
  base: string;
}

interface Ctx {
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  user: User | null;
  unit: { traceparent?: string };
}

interface Res {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

interface Route {
  method: Method;
  path: string;
  parts: string[];
  auth: boolean;
  /** JSON Schema of the body (`<file>#/$defs/<def>`); routes without one read no body. */
  schema: string | undefined;
  handler: (ctx: Ctx) => Promise<Res>;
}

const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const MAX_BODY = 262144;

const toBase64Url = (text: string): string => {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromBase64Url = (raw: string): string => {
  const bin = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

/** Opaque cursor bound to one list (spec domain.md §9); unsigned, see the header comment. */
export function encodeCursor(key: string | null, list: string): string | null {
  return key === null ? null : toBase64Url(JSON.stringify({ k: key, l: list }));
}

export function decodeCursor(raw: string | null, list: string): string | null {
  if (raw === null) return null;
  const bad = new HttpProblem(
    "invalid-cursor",
    "the cursor is malformed or was not issued for this list",
  );
  let parsed: { k?: unknown; l?: unknown };
  try {
    parsed = JSON.parse(fromBase64Url(raw)) as { k?: unknown; l?: unknown };
  } catch {
    throw bad;
  }
  if (typeof parsed?.k !== "string" || parsed.l !== list) throw bad;
  return parsed.k;
}

export function limitOf(raw: string | null): number {
  if (raw === null) return 20;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 100)
    throw new HttpProblem("validation-failed", "limit must be an integer 1..100", "/limit");
  return n;
}

function problemResponse(e: unknown, instance: string): Response {
  let p: HttpProblem;
  if (e instanceof HttpProblem) p = e;
  else if (e instanceof DomainError) p = new HttpProblem(e.code, e.message, e.pointer);
  else {
    console.error(e);
    p = new HttpProblem("internal", "unexpected error");
  }
  const { status, title } = PROBLEMS[p.code];
  const body = {
    type: PROBLEM_BASE + p.code,
    title,
    status,
    detail: p.message,
    instance,
    code: p.code,
    ...(p.errors !== undefined ? { errors: p.errors } : {}),
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/problem+json", ...p.headers },
  });
}

/** Builds the fetch handler. `handle` resolves to null when the request is not for this API. */
export function createSwAdapter(opts: SwAdapterOptions): {
  /** The absolute URL every API path starts with (`<base>api/v1/`). */
  apiRoot: URL;
  /** The declared routes (method, path below `api/v1/`, auth flag, body schema). */
  routeTable: RouteInfo[];
  handles(request: Request): boolean;
  handle(request: Request): Promise<Response | null>;
} {
  const { uc, tokens } = opts;
  const apiRoot = new URL("api/v1/", opts.base);
  const at = (path: string) => `${apiRoot.pathname}${path}`;
  const routes: Route[] = [];
  const route = (
    method: Method,
    pattern: string,
    o: { auth?: boolean; schema?: string },
    handler: (ctx: Ctx) => Promise<Res>,
  ) =>
    routes.push({
      method,
      path: pattern,
      parts: pattern.split("/"),
      auth: o.auth ?? false,
      schema: o.schema,
      handler,
    });
  const me = (ctx: Ctx) => ctx.user!;
  const instant = (field: string, v: string) => {
    try {
      return Temporal.Instant.from(v);
    } catch {
      throw new DomainError(
        "validation-failed",
        "not a representable RFC 3339 instant",
        `/schedule/${field}`,
      );
    }
  };

  route(
    "POST",
    "auth/demo-token",
    { schema: "auth.schema.json#/$defs/DemoTokenRequest" },
    async (ctx) => {
      const b = ctx.body as { role: Role; handle: string; judgeType?: JudgeType };
      const user = await uc.demoUser(ctx.unit, b.role, b.handle, b.judgeType);
      return {
        status: 200,
        body: {
          accessToken: tokens.issue(user),
          tokenType: "Bearer",
          expiresIn: TOKEN_TTL_SECONDS,
          user,
        },
      };
    },
  );

  route(
    "POST",
    "jams",
    { auth: true, schema: "jam-requests.schema.json#/$defs/CreateJam" },
    async (ctx) => {
      const b = ctx.body as Omit<NewJam, "schedule"> & {
        schedule: { startsAt: string; submissionDeadline: string; judgingEndsAt: string };
      };
      const jam = await uc.createJam(ctx.unit, me(ctx), {
        ...b,
        schedule: {
          startsAt: instant("startsAt", b.schedule.startsAt),
          submissionDeadline: instant("submissionDeadline", b.schedule.submissionDeadline),
          judgingEndsAt: instant("judgingEndsAt", b.schedule.judgingEndsAt),
        },
      });
      return { status: 201, body: jam, headers: { location: at(`jams/${jam.slug}`) } };
    },
  );
  route("GET", "jams", {}, async (ctx) => {
    const page = await uc.listJams(
      ctx.unit,
      ctx.user,
      decodeCursor(ctx.query.get("cursor"), "jams"),
      limitOf(ctx.query.get("limit")),
    );
    return {
      status: 200,
      body: { data: page.items, nextCursor: encodeCursor(page.lastKey, "jams") },
    };
  });
  route("GET", "jams/:slug", {}, async (ctx) => ({
    status: 200,
    body: await uc.getJam(ctx.unit, ctx.user, ctx.params.slug!),
  }));
  route(
    "POST",
    "jams/:slug/phase-transitions",
    { auth: true, schema: "jam-requests.schema.json#/$defs/PhaseTransition" },
    async (ctx) => ({
      status: 200,
      body: await uc.transition(
        ctx.unit,
        me(ctx),
        ctx.params.slug!,
        (ctx.body as { to: Phase }).to,
      ),
    }),
  );
  route(
    "POST",
    "jams/:slug/deadline-extensions",
    { auth: true, schema: "jam-requests.schema.json#/$defs/DeadlineExtension" },
    async (ctx) => {
      const b = ctx.body as { extendBy: ExtendBy; reason: string };
      return {
        status: 200,
        body: await uc.extendDeadline(ctx.unit, me(ctx), ctx.params.slug!, b.extendBy, b.reason),
      };
    },
  );
  route(
    "POST",
    "jams/:slug/webhooks",
    { auth: true, schema: "webhook.schema.json#/$defs/CreateWebhook" },
    async (ctx) => {
      const hook = await uc.subscribeWebhook(
        ctx.unit,
        me(ctx),
        ctx.params.slug!,
        ctx.body as WebhookInput,
      );
      return {
        status: 201,
        body: hook,
        headers: { location: at(`jams/${hook.jamSlug}/webhooks/${hook.id}`) },
      };
    },
  );

  route(
    "POST",
    "jams/:slug/teams",
    { auth: true, schema: "team.schema.json#/$defs/CreateTeam" },
    async (ctx) => {
      const team = await uc.formTeam(
        ctx.unit,
        me(ctx),
        ctx.params.slug!,
        (ctx.body as { name: string }).name,
      );
      return { status: 201, body: team, headers: { location: at(`teams/${team.id}`) } };
    },
  );
  route("GET", "teams/:teamId", {}, async (ctx) => ({
    status: 200,
    body: await uc.getTeam(ctx.unit, ctx.params.teamId!),
  }));
  route(
    "POST",
    "teams/:teamId/members",
    { auth: true, schema: "team.schema.json#/$defs/AddMember" },
    async (ctx) => ({
      status: 200,
      body: await uc.addMember(
        ctx.unit,
        me(ctx),
        ctx.params.teamId!,
        (ctx.body as { participantId: string }).participantId,
      ),
    }),
  );
  route("DELETE", "teams/:teamId/members/:participantId", { auth: true }, async (ctx) => {
    await uc.removeMember(ctx.unit, me(ctx), ctx.params.teamId!, ctx.params.participantId!);
    return { status: 204 };
  });

  route(
    "PUT",
    "jams/:slug/teams/:teamId/submission",
    { auth: true, schema: "submission.schema.json#/$defs/PutSubmission" },
    async (ctx) => {
      const { created, submission } = await uc.putSubmission(
        ctx.unit,
        me(ctx),
        ctx.params.slug!,
        ctx.params.teamId!,
        ctx.body as SubmissionInput,
      );
      return created
        ? {
            status: 201,
            body: submission,
            headers: { location: at(`submissions/${submission.id}`) },
          }
        : { status: 200, body: submission };
    },
  );
  route("GET", "submissions/:submissionId", {}, async (ctx) => ({
    status: 200,
    body: await uc.getSubmission(ctx.unit, ctx.params.submissionId!),
  }));
  route("GET", "jams/:slug/submissions", {}, async (ctx) => {
    const list = `submissions:${ctx.params.slug!}`;
    const page = await uc.listSubmissions(
      ctx.unit,
      ctx.params.slug!,
      decodeCursor(ctx.query.get("cursor"), list),
      limitOf(ctx.query.get("limit")),
    );
    return {
      status: 200,
      body: { data: page.items, nextCursor: encodeCursor(page.lastKey, list) },
    };
  });

  route("GET", "submissions/:submissionId/ratings/me", { auth: true }, async (ctx) => ({
    status: 200,
    body: await uc.getRating(ctx.unit, me(ctx), ctx.params.submissionId!),
  }));
  route(
    "PUT",
    "submissions/:submissionId/ratings/me",
    { auth: true, schema: "rating.schema.json#/$defs/PutRating" },
    async (ctx) => {
      const { created, rating } = await uc.castRating(
        ctx.unit,
        me(ctx),
        ctx.params.submissionId!,
        (ctx.body as { scores: Record<string, number> }).scores,
      );
      return { status: created ? 201 : 200, body: rating };
    },
  );
  route("DELETE", "submissions/:submissionId/ratings/me", { auth: true }, async (ctx) => {
    await uc.withdrawRating(ctx.unit, me(ctx), ctx.params.submissionId!);
    return { status: 204 };
  });
  route(
    "POST",
    "conflicts",
    { auth: true, schema: "rating.schema.json#/$defs/DeclareConflict" },
    async (ctx) => {
      const b = ctx.body as { submissionId: string; reason?: string };
      return {
        status: 201,
        body: await uc.declareConflict(ctx.unit, me(ctx), b.submissionId, b.reason),
      };
    },
  );

  route("GET", "jams/:slug/leaderboard", {}, async (ctx) => ({
    status: 200,
    body: await uc.leaderboard(ctx.unit, ctx.params.slug!),
  }));
  route("GET", "participants/:participantId", {}, async (ctx) => ({
    status: 200,
    body: await uc.participant(ctx.params.participantId!),
  }));
  route("DELETE", "participants/:participantId", { auth: true }, async (ctx) => {
    await uc.deleteParticipant(ctx.unit, me(ctx), ctx.params.participantId!);
    return { status: 204 };
  });

  const match = (segments: string[], r: Route): Record<string, string> | null => {
    if (r.parts.length !== segments.length) return null;
    const params: Record<string, string> = {};
    for (let i = 0; i < segments.length; i++) {
      const part = r.parts[i]!;
      const seg = segments[i]!;
      if (part.startsWith(":")) {
        if (seg === "") return null;
        try {
          params[part.slice(1)] = decodeURIComponent(seg);
        } catch {
          return null;
        }
      } else if (part !== seg) return null;
    }
    return params;
  };

  const authenticate = async (request: Request, required: boolean): Promise<User | null> => {
    const authz = request.headers.get("authorization");
    const token = authz ? /^Bearer (.+)$/i.exec(authz)?.[1] : undefined;
    const id = token ? tokens.userIdOf(token) : null;
    const user = id ? await uc.findUser(id) : null;
    if (required && !user)
      throw new HttpProblem(
        "unauthorized",
        authz ? "the Bearer token is invalid or expired" : "a valid Bearer token is required",
        undefined,
        { "www-authenticate": authz ? 'Bearer error="invalid_token"' : "Bearer" },
      );
    return user; // reads: invalid token = anonymous (domain.md §2)
  };

  // Same order and answers as the chassis behind adapters/rest: 415, size in bytes, JSON, schema.
  const readJson = async (request: Request, schema: string): Promise<unknown> => {
    if (!/^application\/(.+\+)?json\b/i.test(request.headers.get("content-type") ?? ""))
      throw new HttpProblem("unsupported-media-type", "the body must be application/json");
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_BODY)
      throw new HttpProblem("validation-failed", `the body exceeds ${MAX_BODY} bytes`, "");
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new HttpProblem("validation-failed", "the body is not valid JSON", "");
    }
    const issues = validate(schema, body);
    if (issues.length)
      throw new HttpProblem(
        "validation-failed",
        "the request body does not match the schema",
        issues,
      );
    return body;
  };

  const handles = (request: Request): boolean => {
    const url = new URL(request.url);
    return url.origin === apiRoot.origin && url.pathname.startsWith(apiRoot.pathname);
  };

  return {
    apiRoot,
    routeTable: routes.map(({ method, path, auth, schema }) => ({ method, path, auth, schema })),
    handles,
    async handle(request) {
      if (!handles(request)) return null;
      const url = new URL(request.url);
      const segments = url.pathname.slice(apiRoot.pathname.length).split("/");
      try {
        let found: { r: Route; params: Record<string, string> } | null = null;
        let pathMatched = false;
        for (const r of routes) {
          const params = match(segments, r);
          if (!params) continue;
          pathMatched = true;
          if (r.method === request.method) {
            found = { r, params };
            break;
          }
        }
        if (!found)
          throw new HttpProblem(
            "not-found",
            pathMatched
              ? `no route for ${request.method} ${url.pathname}`
              : `no route for ${url.pathname}`,
          );
        const user = await authenticate(request, found.r.auth);
        const body = found.r.schema ? await readJson(request, found.r.schema) : undefined;
        const tp = request.headers.get("traceparent");
        const res = await found.r.handler({
          params: found.params,
          query: url.searchParams,
          body,
          user,
          unit: tp && TRACEPARENT.test(tp) ? { traceparent: tp } : {},
        });
        return new Response(res.body === undefined ? null : JSON.stringify(res.body), {
          status: res.status,
          headers: {
            ...(res.body === undefined ? {} : { "content-type": "application/json" }),
            ...res.headers,
          },
        });
      } catch (e) {
        return problemResponse(e, url.pathname);
      }
    },
  };
}
