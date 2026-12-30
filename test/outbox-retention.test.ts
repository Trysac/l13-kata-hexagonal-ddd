// The outbox keeps what was delivered only for a while: under load it grew without bound.
import { afterAll, describe, expect, it } from "vitest";
import { createControl } from "../apps/control-layered/main.ts";
import { createServer } from "../apps/server/main.ts";

const apps = [
  {
    name: "hexagonal",
    port: 21350,
    start: () => createServer({ testMode: true, store: "memory", outboxRetentionSeconds: 1 }),
  },
  {
    name: "control",
    port: 21351,
    start: () => createControl({ testMode: true, outboxRetentionSeconds: 1 }),
  },
];
const open: { close(): Promise<void> }[] = [];
afterAll(async () => void (await Promise.all(open.map((s) => s.close()))));

describe.each(apps)("$name outbox retention", ({ port, start }) => {
  it("removes delivered events once they are older than the retention", async () => {
    const server = await start();
    open.push(server);
    await server.listen(port);
    const base = `http://127.0.0.1:${port}`;
    const send = (path: string, body: object, token = "") =>
      fetch(base + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    const login = await send("/api/v1/auth/demo-token", { role: "organizer", handle: "olga" });
    const { accessToken } = (await login.json()) as { accessToken: string };
    const jam = await send(
      "/api/v1/jams",
      {
        slug: "kept",
        title: "Kept",
        theme: "Echoes",
        timeZone: "UTC",
        criteria: [{ key: "fun", name: "Fun", weight: 1 }],
        schedule: {
          startsAt: "2027-03-02T12:00:00Z",
          submissionDeadline: "2027-03-04T12:00:00Z",
          judgingEndsAt: "2027-03-08T12:00:00Z",
        },
      },
      accessToken,
    );
    expect(jam.status).toBe(201);
    const events = async () =>
      ((await (await fetch(`${base}/__test__/events`)).json()) as { data: unknown[] }).data.length;
    expect(await events()).toBeGreaterThan(0);
    await expect.poll(events, { timeout: 8000, interval: 250 }).toBe(0);
  }, 60_000);
});
