// HTTP chassis shared by the hexagonal server and the layered control (ADR-0007): Fastify 5 with
// the cross-cutting protocol rules of the spec — request ids, traceparent, RFC 9457 problems,
// JSON-only bodies (415), 256 KiB limit, optional authentication on reads, idempotency (I10),
// Prometheus metrics, JWKS and the test-mode endpoints. Domain behaviour is registered by each app.
import { createHash, randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  IDEMPOTENCY_KEY,
  IDEMPOTENCY_TTL_MS,
  invalid,
  Problem,
  problemBody,
  REQUEST_ID,
  TRACEPARENT,
  validateBody,
} from "./http.ts";
import { iso, parseInstant, type TestableClock } from "./time.ts";
import { TokenIssuer } from "./token.ts";

export interface Caller {
  id: string;
  role: "organizer" | "participant" | "judge";
}

export interface Ctx<U extends Caller> {
  params: Record<string, string>;
  query: Record<string, string | undefined>;
  body: unknown;
  /** Raw request body (routes without a JSON schema parse it themselves, e.g. GraphQL). */
  raw: string;
  user: U | null;
  traceparent?: string;
}

export interface Res {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface StoredResponse {
  hash: string;
  res: Res;
  at: number;
}

export interface IdempotencyStore {
  get(scope: string): Promise<StoredResponse | null>;
  put(scope: string, entry: StoredResponse): Promise<void>;
  /** CS5 (I9): stored responses are a cache; show the pseudonym of a deleted participant. */
  pseudonymize(participantId: string, pseudonym: string): Promise<void>;
}

/**
 * CS5: a stored body that hands out a token for the participant (demo-token: `accessToken` plus
 * `user`). The token is revoked and its JWT payload carries the handle, so such entries are
 * forgotten instead of rewritten; a later replay runs as a new request.
 */
export function issuesTokenFor(body: unknown, participantId: string): boolean {
  if (body === null || typeof body !== "object") return false;
  const b = body as { accessToken?: unknown; user?: { id?: unknown } };
  return typeof b.accessToken === "string" && b.user?.id === participantId;
}

/**
 * CS5 projection over a stored response body: every object that describes the participant
 * (`id` or `participantId` equal to it) and carries a `handle` shows the pseudonym instead, and
 * `deleted` becomes true where present. Works from the ParticipantDeleted event alone.
 */
export function pseudonymizeBody(
  value: unknown,
  participantId: string,
  pseudonym: string,
): unknown {
  if (Array.isArray(value)) return value.map((v) => pseudonymizeBody(v, participantId, pseudonym));
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value))
    out[k] = pseudonymizeBody(v, participantId, pseudonym);
  const isParticipant = out.id === participantId || out.participantId === participantId;
  if (isParticipant && typeof out.handle === "string") {
    out.handle = pseudonym;
    if ("deleted" in out) out.deleted = true;
  }
  return out;
}

export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly map = new Map<string, StoredResponse>();
  async get(scope: string) {
    return this.map.get(scope) ?? null;
  }
  async pseudonymize(participantId: string, pseudonym: string) {
    for (const [scope, entry] of this.map)
      if (issuesTokenFor(entry.res.body, participantId)) this.map.delete(scope);
    for (const entry of this.map.values())
      entry.res = {
        ...entry.res,
        body: pseudonymizeBody(entry.res.body, participantId, pseudonym),
      };
  }
  async put(scope: string, entry: StoredResponse) {
    if (this.map.size >= 10_000) {
      for (const [k, v] of this.map)
        if (Date.now() - v.at >= IDEMPOTENCY_TTL_MS) this.map.delete(k);
      while (this.map.size >= 10_000) this.map.delete(this.map.keys().next().value!);
    }
    this.map.set(scope, entry);
  }
  clear() {
    this.map.clear();
  }
}

export interface ChassisOptions<U extends Caller> {
  kata: string;
  architecture: string;
  testMode: boolean;
  clock: TestableClock;
  findActiveUser(id: string): Promise<U | null>;
  idempotency(): IdempotencyStore;
  /** Test-mode hooks: reset state, read the event log and the fingerprint. */
  reset(): Promise<void>;
  events(after: number): Promise<{ seq: number; event: unknown }[]>;
  fingerprint(): Promise<unknown>;
  changeScenarios: string[];
}

interface RouteOptions {
  schema?: string;
  auth?: boolean;
}

export interface Chassis<U extends Caller> {
  app: FastifyInstance;
  route(
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    opts: RouteOptions,
    handler: (ctx: Ctx<U>) => Promise<Res>,
  ): void;
  issuer(): TokenIssuer;
  listen(port: number): Promise<void>;
}

const SPEC_VERSION = "1.0.0";

export function createChassis<U extends Caller>(opts: ChassisOptions<U>): Chassis<U> {
  const app = Fastify({ bodyLimit: 256 * 1024, logger: false, return503OnClosing: true });
  let issuer = new TokenIssuer();
  const counters = new Map<string, number>();

  // keep bodies raw: validation, 415 and idempotency hashing need the exact bytes
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "string" }, (_req, body, done) => done(null, body));

  const problemReply = (reply: FastifyReply, p: Problem, instance: string) => {
    for (const [k, v] of Object.entries(p.headers)) reply.header(k, v);
    reply.code(p.status).type("application/problem+json").send(problemBody(p, instance));
  };

  app.addHook("onRequest", async (req, reply) => {
    const incoming = req.headers["x-request-id"];
    reply.header(
      "x-request-id",
      typeof incoming === "string" && REQUEST_ID.test(incoming) ? incoming : randomUUID(),
    );
    if (typeof req.headers.traceparent === "string")
      reply.header("traceparent", req.headers.traceparent);
  });
  app.addHook("onResponse", async (req, reply) => {
    const k = `method="${req.method}",route="${req.routeOptions.url ?? "unmatched"}",status="${reply.statusCode}"`;
    counters.set(k, (counters.get(k) ?? 0) + 1);
  });
  app.setNotFoundHandler((req, reply) =>
    problemReply(
      reply,
      new Problem(404, "not-found", `no route for ${req.url.split("?")[0]}`),
      req.url.split("?")[0]!,
    ),
  );
  app.setErrorHandler((err: Error & { code?: string; statusCode?: number }, req, reply) => {
    const instance = req.url.split("?")[0]!;
    if (err instanceof Problem) return problemReply(reply, err, instance);
    if (err.code === "FST_ERR_CTP_BODY_TOO_LARGE")
      return problemReply(reply, invalid("", "the body exceeds 262144 bytes"), instance);
    if (err.statusCode && err.statusCode < 500)
      return problemReply(reply, invalid("", err.message), instance);
    console.error(err);
    return problemReply(reply, new Problem(500, "internal", "unexpected error"), instance);
  });

  const authenticate = async (req: FastifyRequest, required: boolean): Promise<U | null> => {
    const authz = req.headers.authorization;
    const token = authz ? /^Bearer (.+)$/i.exec(authz)?.[1] : undefined;
    const claims = token ? issuer.verify(token) : null;
    const user = claims ? await opts.findActiveUser(claims.sub) : null;
    if (required && !user) {
      throw new Problem(
        401,
        "unauthorized",
        authz ? "the Bearer token is invalid or expired" : "a valid Bearer token is required",
        undefined,
        {
          "www-authenticate": authz ? 'Bearer error="invalid_token"' : "Bearer",
        },
      );
    }
    return user; // reads: invalid token = anonymous (domain.md §2)
  };

  const route: Chassis<U>["route"] = (method, url, ro, handler) => {
    app.route({
      method,
      url,
      handler: async (req, reply) => {
        const path = req.url.split("?")[0]!;
        const user = await authenticate(req, ro.auth ?? false);
        const raw = typeof req.body === "string" ? req.body : "";
        let body: unknown = undefined;
        if (ro.schema) {
          if (!/^application\/(.+\+)?json\b/i.test(req.headers["content-type"] ?? "")) {
            throw new Problem(415, "unsupported-media-type", "the body must be application/json");
          }
          try {
            body = JSON.parse(raw);
          } catch {
            throw invalid("", "the body is not valid JSON");
          }
          validateBody(ro.schema, body);
        }
        const tp = req.headers.traceparent;
        const ctx: Ctx<U> = {
          params: req.params as Record<string, string>,
          query: req.query as Record<string, string | undefined>,
          body,
          raw,
          user,
          ...(typeof tp === "string" && TRACEPARENT.test(tp) ? { traceparent: tp } : {}),
        };
        const send = (res: Res) => {
          for (const [k, v] of Object.entries(res.headers ?? {})) reply.header(k, v);
          reply.code(res.status);
          if (res.body === undefined) return reply.send();
          const isProblem = (res.headers?.["content-type"] ?? "").includes("problem");
          return reply
            .type(isProblem ? "application/problem+json" : "application/json")
            .send(res.body);
        };
        const key = req.headers["idempotency-key"];
        if (typeof key !== "string" || method === "GET") return send(await handler(ctx));
        if (!IDEMPOTENCY_KEY.test(key))
          throw invalid("/Idempotency-Key", "1-128 visible ASCII characters");
        const store = opts.idempotency();
        const scope = `${user?.id ?? "anonymous"}|${method}|${path}|${key}`;
        const hash = createHash("sha256").update(raw).digest("hex");
        const hit = await store.get(scope);
        if (hit && Date.now() - hit.at < IDEMPOTENCY_TTL_MS) {
          if (hit.hash !== hash)
            throw new Problem(
              422,
              "idempotency-mismatch",
              "this Idempotency-Key was used with a different body",
            );
          return send({
            ...hit.res,
            headers: { ...hit.res.headers, "idempotency-replayed": "true" },
          });
        }
        try {
          const res = await handler(ctx);
          await store.put(scope, { hash, res, at: Date.now() });
          return send(res);
        } catch (e) {
          if (e instanceof Problem && e.status < 500) {
            const res = {
              status: e.status,
              body: problemBody(e, path),
              headers: { "content-type": "application/problem+json", ...e.headers },
            };
            await store.put(scope, { hash, res, at: Date.now() });
          }
          throw e;
        }
      },
    });
  };

  // ---------------------------------------------------------------- operations
  app.get("/healthz", async () => ({ status: "ok" }));
  app.get("/readyz", async () => ({ status: "ready" }));
  app.get("/.well-known/jwks.json", async () => issuer.jwks());
  app.get("/api/v1/meta", async () => ({
    kata: opts.kata,
    architecture: opts.architecture,
    specVersion: SPEC_VERSION,
    changeScenarios: opts.changeScenarios,
    consistency: "strong",
  }));
  app.get("/metrics", async (_req, reply) => {
    reply.type("text/plain; version=0.0.4");
    return [
      "# HELP katajam_build_info Build and spec information.",
      "# TYPE katajam_build_info gauge",
      `katajam_build_info{kata="${opts.kata}",spec_version="${SPEC_VERSION}",architecture="${opts.architecture}"} 1`,
      "# HELP http_server_requests_total HTTP requests served.",
      "# TYPE http_server_requests_total counter",
      ...[...counters.entries()].map(([k, v]) => `http_server_requests_total{${k}} ${v}`),
      "",
    ].join("\n");
  });

  // ---------------------------------------------------------------- test mode (domain.md §9)
  if (opts.testMode) {
    const jsonBody = (req: FastifyRequest): Record<string, unknown> => {
      try {
        return typeof req.body === "string" && req.body
          ? (JSON.parse(req.body) as Record<string, unknown>)
          : {};
      } catch {
        throw invalid("", "the body is not valid JSON");
      }
    };
    app.post("/__test__/reset", async (_req, reply) => {
      opts.clock.reset();
      issuer = new TokenIssuer();
      await opts.reset();
      reply.code(204).send();
    });
    app.get("/__test__/clock", async () => ({ now: iso(opts.clock.now()) }));
    app.post("/__test__/clock", async (req) => {
      const b = jsonBody(req);
      const at = typeof b.now === "string" ? parseInstant(b.now) : null;
      if (at) opts.clock.set(at);
      else if (typeof b.advance === "string") {
        try {
          opts.clock.advance(b.advance);
        } catch {
          throw invalid(
            "/advance",
            "advance must be a non-negative ISO 8601 duration (D, H, M, S)",
          );
        }
      } else throw invalid("", "body must be {now: <instant>} or {advance: <duration>}");
      return { now: iso(opts.clock.now()) };
    });
    app.get("/__test__/events", async (req) => {
      const after = Number((req.query as Record<string, string>).after ?? "0");
      return { data: await opts.events(Number.isFinite(after) ? after : 0) };
    });
    app.get("/__test__/fingerprint", async () => opts.fingerprint());
  }

  return {
    app,
    route,
    issuer: () => issuer,
    listen: async (port: number) => {
      await app.listen({ port, host: "127.0.0.1" });
    },
  };
}
