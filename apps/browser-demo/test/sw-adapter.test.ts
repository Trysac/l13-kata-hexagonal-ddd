// Review fixes of the service-worker REST adapter (docs/reviews/2026-11-21-code.md M2, n1, n2;
// architecture review m6): body validation like REST, route parity with adapters/rest, the
// deliberate Idempotency-Key gap, the byte limit and the token lifetime.
import { describe, expect, it } from "vitest";
import type { Chassis } from "#shared/chassis.ts";
import type { User } from "#domain/identity/user.ts";
import type { UseCases } from "#application/usecases.ts";
import { registerRest } from "#adapters/rest/rest.ts";
import { TOKEN_TTL_SECONDS } from "#adapters/sw/sw.ts";
import { composeDemo } from "../src/compose.ts";

const BASE = "https://demo.example.test/kata/";
const API = `${BASE}api/v1/`;

interface Json {
  [k: string]: unknown;
}

const sender = (demo: ReturnType<typeof composeDemo>) => {
  return async (
    method: string,
    path: string,
    opts: { body?: unknown; raw?: string; token?: string; headers?: Record<string, string> } = {},
  ) => {
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.body !== undefined || opts.raw !== undefined)
      headers["content-type"] = "application/json";
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
    const res = (await demo.handle(
      new Request(API + path, { method, headers, ...(body === undefined ? {} : { body }) }),
    ))!;
    const text = await res.text();
    return { res, body: (text ? JSON.parse(text) : null) as Json };
  };
};

const pointers = (body: Json) =>
  ((body.errors as { pointer: string }[] | undefined) ?? []).map((e) => e.pointer).sort();

describe("M2: request bodies are validated like REST (400 validation-failed with pointers)", () => {
  const demo = composeDemo(BASE);
  const send = sender(demo);

  it("rejects POST jams {} with a pointer per missing required field", async () => {
    const org = await send("POST", "auth/demo-token", {
      body: { role: "organizer", handle: "val-organizer" },
    });
    expect(org.res.status).toBe(200);
    const { res, body } = await send("POST", "jams", {
      body: {},
      token: org.body.accessToken as string,
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(body).toMatchObject({
      code: "validation-failed",
      status: 400,
      detail: "the request body does not match the schema",
    });
    expect(pointers(body)).toEqual(
      ["/criteria", "/schedule", "/slug", "/theme", "/timeZone", "/title"].sort(),
    );
  });

  it("rejects a demo token without a handle", async () => {
    const { res, body } = await send("POST", "auth/demo-token", { body: { role: "participant" } });
    expect(res.status).toBe(400);
    expect(body.code).toBe("validation-failed");
    expect(pointers(body)).toEqual(["/handle"]);
  });

  it("rejects a demo token with role admin and stores no user", async () => {
    const before = demo.fingerprint().counts;
    const { res, body } = await send("POST", "auth/demo-token", {
      body: { role: "admin", handle: "bobby" },
    });
    expect(res.status).toBe(400);
    expect(body.code).toBe("validation-failed");
    expect(pointers(body)).toEqual(["/role"]);
    expect(demo.fingerprint().counts).toEqual(before);
  });

  it("rejects wrong types, unknown fields and empty scores on the other bodies", async () => {
    const judge = await send("POST", "auth/demo-token", {
      body: { role: "judge", handle: "val-judge" },
    });
    const token = judge.body.accessToken as string;
    const empty = await send("PUT", "submissions/sub_x/ratings/me", {
      body: { scores: {} },
      token,
    });
    expect(empty.res.status).toBe(400);
    expect(pointers(empty.body)).toEqual(["/scores"]);
    const typed = await send("POST", "conflicts", { body: { submissionId: 7 }, token });
    expect(typed.res.status).toBe(400);
    expect(pointers(typed.body)).toEqual(["/submissionId"]);
    const extra = await send("POST", "jams/any/phase-transitions", {
      body: { to: "running", why: "x" },
      token,
    });
    expect(extra.res.status).toBe(400);
    expect(pointers(extra.body)).toEqual(["/why"]);
  });
});

describe("M2: the sw route table matches adapters/rest/rest.ts", () => {
  it("has the same (method, path) set with the same auth flags and body schemas", () => {
    const rest: string[] = [];
    const fake = {
      route: (method: string, url: string, opts: { schema?: string; auth?: boolean }) => {
        rest.push(`${method} ${url} auth=${opts.auth ?? false} schema=${opts.schema ?? "-"}`);
      },
      issuer: () => {
        throw new Error("not used");
      },
    } as unknown as Chassis<User>;
    registerRest(fake, {} as UseCases);
    const sw = composeDemo(BASE).api.routeTable.map(
      (r) => `${r.method} /api/v1/${r.path} auth=${r.auth} schema=${r.schema ?? "-"}`,
    );
    expect(rest.length).toBe(21);
    expect([...sw].sort()).toEqual([...rest].sort());
  });
});

describe("m6: Idempotency-Key is deliberately not implemented by the sw adapter", () => {
  it("runs both requests with the same key and never replays", async () => {
    const send = sender(composeDemo(BASE));
    const headers = { "idempotency-key": "same-key-1" };
    const a = await send("POST", "auth/demo-token", {
      body: { role: "participant", handle: "idem-one" },
      headers,
    });
    const b = await send("POST", "auth/demo-token", {
      body: { role: "participant", handle: "idem-two" },
      headers,
    });
    expect([a.res.status, b.res.status]).toEqual([200, 200]);
    expect(b.res.headers.get("idempotency-replayed")).toBeNull();
    expect((b.body.user as { handle: string }).handle).toBe("idem-two");
  });
});

describe("n1: the body limit counts bytes", () => {
  it("rejects a body under 262144 characters but over 262144 UTF-8 bytes", async () => {
    const send = sender(composeDemo(BASE));
    const raw = JSON.stringify({ role: "participant", handle: "€".repeat(100_000) });
    expect(raw.length).toBeLessThan(262144);
    const { res, body } = await send("POST", "auth/demo-token", { raw });
    expect(res.status).toBe(400);
    expect(body).toMatchObject({
      code: "validation-failed",
      detail: "the body exceeds 262144 bytes",
    });
  });
});

describe("n2: demo tokens expire after the advertised expiresIn", () => {
  it("accepts a token until expiresIn seconds have passed, then answers 401", async () => {
    let now = 1_000_000;
    const send = sender(composeDemo(BASE, { now: () => now }));
    const signed = await send("POST", "auth/demo-token", {
      body: { role: "judge", handle: "ttl-judge" },
    });
    expect(signed.body.expiresIn).toBe(TOKEN_TTL_SECONDS);
    const token = signed.body.accessToken as string;
    const path = "submissions/sub_unknown/ratings/me";
    now += (TOKEN_TTL_SECONDS - 1) * 1000;
    expect((await send("GET", path, { token })).res.status).toBe(404);
    now += 1000;
    const late = await send("GET", path, { token });
    expect(late.res.status).toBe(401);
    expect(late.res.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
  });
});
