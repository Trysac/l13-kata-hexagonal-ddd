// CS5 (I9): "every projection (read models, search indexes, caches) must pseudonymize the
// participant within the 2 s consistency window". Stored idempotent responses are such a cache:
// after a deletion, replays (the caller's own and other callers') show the pseudonym, and the
// control's SQL table no longer holds the original handle. Regression for the CS5 verifier's B1.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openPGlite } from "#shared/db.ts";
import { createServer } from "../apps/server/main.ts";
import { createControl } from "../apps/control-layered/main.ts";

const HANDLE = "zz-anahandle";
const scratch = mkdtempSync(join(tmpdir(), "l13-cs5-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type App = {
  app: {
    inject: (o: object) => Promise<{
      statusCode: number;
      body: string;
      headers: Record<string, unknown>;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      json(): any;
    }>;
  };
  close(): Promise<void>;
};
const variants: [string, () => Promise<{ server: App; dataDir?: string }>][] = [
  [
    "hexagonal memory",
    async () => ({ server: await createServer({ testMode: true, store: "memory" }) }),
  ],
  [
    "hexagonal pglite",
    async () => ({ server: await createServer({ testMode: true, store: "pglite" }) }),
  ],
  [
    "control",
    async () => {
      const dataDir = join(scratch, "control");
      return { server: await createControl({ testMode: true, dataDir }), dataDir };
    },
  ],
];

/** True when text (or a JWT payload inside it) holds the original handle next to the deleted id. */
function exposesDeleted(text: string, deletedId: string): boolean {
  const jwtPayloads = [...text.matchAll(/eyJ[\w-]+\.([\w-]+)\.[\w-]+/g)].map((m) =>
    Buffer.from(m[1]!, "base64url").toString("utf8"),
  );
  return [text, ...jwtPayloads].some((t) => t.includes(HANDLE) && t.includes(deletedId));
}

const settle = () => new Promise((r) => setTimeout(r, 50)); // the outbox dispatch runs after the response

for (const [name, make] of variants) {
  describe(`CS5 idempotency cache (${name})`, () => {
    it("replays show the pseudonym after the participant is deleted", async () => {
      const { server, dataDir } = await make();
      const call = (method: string, url: string, body?: object, token?: string, key?: string) =>
        server.app.inject({
          method,
          url,
          headers: {
            ...(body ? { "content-type": "application/json" } : {}),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(key ? { "idempotency-key": key } : {}),
          },
          ...(body ? { payload: JSON.stringify(body) } : {}),
        });
      const token = async (role: string, handle: string, key?: string) => {
        const res = await call("POST", "/api/v1/auth/demo-token", { role, handle }, undefined, key);
        return res.json() as { accessToken: string; user: { id: string } };
      };
      const olga = await token("organizer", "zz-olga");
      const ana = await token("participant", HANDLE, "k-ana-token");
      const dan = await token("participant", "zz-dan");
      const jam = await call(
        "POST",
        "/api/v1/jams",
        {
          slug: "jj-cache",
          title: "Cache jam",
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
      await call(
        "POST",
        "/api/v1/jams/jj-cache/phase-transitions",
        { to: "registration" },
        olga.accessToken,
      );
      const team = await call(
        "POST",
        "/api/v1/jams/jj-cache/teams",
        { name: "Cats" },
        ana.accessToken,
        "k-ana-team",
      );
      expect(team.statusCode).toBe(201);
      const teamId = team.json().id as string;
      const join1 = await call(
        `POST`,
        `/api/v1/teams/${teamId}/members`,
        { participantId: dan.user.id },
        dan.accessToken,
        "k-dan-join",
      );
      expect(join1.body).toContain(HANDLE);

      expect(
        (await call("DELETE", `/api/v1/participants/${ana.user.id}`, undefined, ana.accessToken))
          .statusCode,
      ).toBe(204);
      await settle();

      // another caller's replay no longer exposes the handle
      const replay = await call(
        `POST`,
        `/api/v1/teams/${teamId}/members`,
        { participantId: dan.user.id },
        dan.accessToken,
        "k-dan-join",
      );
      expect(replay.headers["idempotency-replayed"]).toBe("true");
      expect(replay.body).not.toContain(HANDLE);
      expect(replay.body).toMatch(/deleted-[0-9a-f]{8}/);
      // the caller's own demo-token replay shows the pseudonym and the deletion
      const own = await call(
        "POST",
        "/api/v1/auth/demo-token",
        { role: "participant", handle: HANDLE },
        undefined,
        "k-ana-token",
      );
      // the deleted user's stored token response (its JWT carries the handle) is forgotten: the
      // replay runs as a new request and registers the freed handle under a new id
      expect(own.headers["idempotency-replayed"]).toBeUndefined();
      expect(own.json().user.id).not.toBe(ana.user.id);
      expect(exposesDeleted(replay.body, ana.user.id)).toBe(false);

      await server.close();
      if (dataDir) {
        // the stored rows of the control: none ties the original handle to the deleted id,
        // JWT payloads included
        const database = await openPGlite(dataDir);
        const rows = await database.db.selectFrom("idempotency_keys").select("response").execute();
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows)
          expect(exposesDeleted(JSON.stringify(row.response), ana.user.id)).toBe(false);
        await database.close();
      }
    }, 60_000);
  });
}
