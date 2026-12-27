// A mail server that is down must stop nothing else: webhooks go out, the CS5 cache erasure runs, and the
// mail follows by itself when the server is back.
import { createServer as createTcpServer, type AddressInfo, type Server } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebhookDelivery } from "#shared/webhook-signature.ts";
import { createServer } from "../apps/server/main.ts";

vi.spyOn(console, "error").mockImplementation(() => undefined);

/** The few SMTP answers nodemailer needs; keeps the subject of every message it takes. */
function smtpServer(subjects: string[]): Server {
  return createTcpServer((socket) => {
    let data = false;
    let buffer = "";
    socket.on("error", () => undefined);
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line.startsWith("Subject: ")) subjects.push(line.slice("Subject: ".length));
          if (line === ".") {
            data = false;
            socket.write("250 stored\r\n");
          }
        } else if (line === "DATA") {
          data = true;
          socket.write("354 go on\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
}
const listen = (server: Server, port: number) =>
  new Promise<number>((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
const stop = (server: Server) => new Promise((resolve) => server.close(resolve));

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  for (const o of open.splice(0)) await o.close();
});

describe("mail server down", () => {
  it("webhooks and the cache erasure go on, and the mail arrives once it is back", async () => {
    const probe = createTcpServer();
    const port = await listen(probe, 0);
    await stop(probe); // a free port where nobody listens

    const deliveries: WebhookDelivery[] = [];
    const server = await createServer({
      testMode: true,
      store: "memory",
      smtpUrl: `smtp://127.0.0.1:${port}`,
      webhookTransport: { send: async (d) => void deliveries.push(d) },
    });
    open.push(server);
    const call = (
      method: "POST" | "DELETE",
      url: string,
      body?: object,
      token?: string,
      key?: string,
    ) =>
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
    const login = async (role: string, handle: string) =>
      (await call("POST", "/api/v1/auth/demo-token", { role, handle })).json() as {
        accessToken: string;
        user: { id: string };
      };
    const olga = await login("organizer", "olga-mail");
    const ana = await login("participant", "ana-mail");
    const dan = await login("participant", "dan-mail");
    const jam = await call(
      "POST",
      "/api/v1/jams",
      {
        slug: "mail-down",
        title: "Mail down",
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
    const wanted = ["TeamFormed", "MemberJoined"].map((t) => `dev.katajam.teams.${t}.v1`);
    const hook = await call(
      "POST",
      "/api/v1/jams/mail-down/webhooks",
      { url: "https://hooks.example.test/mail", eventTypes: wanted },
      olga.accessToken,
    );
    expect(hook.statusCode).toBe(201);
    await call(
      "POST",
      "/api/v1/jams/mail-down/phase-transitions",
      { to: "registration" },
      olga.accessToken,
    );
    const team = await call(
      "POST",
      "/api/v1/jams/mail-down/teams",
      { name: "Cats" },
      ana.accessToken,
    );
    expect(team.statusCode).toBe(201);
    const members = `/api/v1/teams/${team.json().id as string}/members`;
    const join = () =>
      call("POST", members, { participantId: dan.user.id }, dan.accessToken, "k-join");
    expect((await join()).body).toContain("ana-mail");
    const gone = await call(
      "DELETE",
      `/api/v1/participants/${ana.user.id}`,
      undefined,
      ana.accessToken,
    );
    expect(gone.statusCode).toBe(204);

    await vi.waitFor(
      async () => {
        const types = deliveries.map((d) => (JSON.parse(d.body) as { type: string }).type);
        expect(new Set(types)).toEqual(new Set(wanted));
        const replay = await join();
        expect(replay.headers["idempotency-replayed"]).toBe("true");
        expect(replay.body).not.toContain("ana-mail");
      },
      { timeout: 2000 },
    );

    const events = (await server.app.inject({ url: "/__test__/events" })).json() as {
      data: { event: { type: string } }[];
    };
    const subjects: string[] = [];
    const smtp = smtpServer(subjects);
    await listen(smtp, port);
    open.push({ close: () => stop(smtp) });
    await vi.waitFor(
      () => expect(subjects.at(-1)).toBe("KataJam: dev.katajam.teams.ParticipantDeleted.v1"),
      { timeout: 10_000, interval: 50 },
    );
    expect(subjects).toEqual(events.data.map((e) => `KataJam: ${e.event.type}`));
  }, 20_000);
});
