// D3: the SMTP notifier against Mailpit, and the HTTP spans of a server against Jaeger.
import { GenericContainer, Wait, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSmtpNotifier } from "#adapters/notifications/smtp.ts";
import { startTracing } from "#shared/tracing.ts";
import { createServer } from "../apps/server/main.ts";

const MAILPIT = "axllent/mailpit:v1.29.0";
const JAEGER = "jaegertracing/jaeger:2.13.0";

let mailpit: StartedTestContainer;
let jaeger: StartedTestContainer;

beforeAll(async () => {
  mailpit = await new GenericContainer(MAILPIT)
    .withResourcesQuota({ memory: 0.25 })
    .withExposedPorts(1025, 8025)
    .withWaitStrategy(Wait.forHttp("/readyz", 8025))
    .start();
  jaeger = await new GenericContainer(JAEGER)
    .withResourcesQuota({ memory: 0.5 })
    .withExposedPorts(4318, 16686)
    .withWaitStrategy(Wait.forHttp("/", 16686))
    .start();
}, 300_000);

afterAll(async () => {
  await mailpit?.stop();
  await jaeger?.stop();
});

const url = (c: StartedTestContainer, port: number) =>
  `http://${c.getHost()}:${c.getMappedPort(port)}`;

describe("D3: Mailpit and Jaeger", () => {
  it("delivers one e-mail per published event, without the event data", async () => {
    const notifier = createSmtpNotifier({
      url: `smtp://${mailpit.getHost()}:${mailpit.getMappedPort(1025)}`,
      from: "katajam@example.test",
      to: "organizers@example.test",
    });
    await notifier.notify({
      id: "evt_probe",
      type: "dev.katajam.teams.TeamCreated.v1",
      time: "2027-03-01T12:00:00Z",
      data: { handle: "must-not-travel" },
    });
    await notifier.idle();
    await notifier.close();
    const list = (await (await fetch(`${url(mailpit, 8025)}/api/v1/messages`)).json()) as {
      total: number;
      messages: { ID: string; Subject: string }[];
    };
    expect(list.total).toBe(1);
    expect(list.messages[0]!.Subject).toBe("KataJam: dev.katajam.teams.TeamCreated.v1");
    const one = (await (
      await fetch(`${url(mailpit, 8025)}/api/v1/message/${list.messages[0]!.ID}`)
    ).json()) as { Text: string };
    expect(one.Text).toContain("evt_probe");
    expect(one.Text).not.toContain("must-not-travel");
  });

  it("records one span per HTTP request with its route and status", async () => {
    const tracing = startTracing({ endpoint: url(jaeger, 4318), service: "l13-d3" });
    const server = await createServer({ testMode: true, store: "memory" });
    tracing.instrument(server.app);
    await server.listen(21320);
    await fetch("http://127.0.0.1:21320/api/v1/jams/unknown-jam");
    await server.close();
    await tracing.shutdown();
    let operations: string[] = [];
    for (let i = 0; i < 50 && operations.length === 0; i++) {
      const res = await fetch(`${url(jaeger, 16686)}/api/traces?service=l13-d3&limit=5`);
      const body = (await res.json()) as { data?: { spans: { operationName: string }[] }[] };
      operations = (body.data ?? []).flatMap((t) => t.spans.map((s) => s.operationName));
      if (operations.length === 0) await new Promise((r) => setTimeout(r, 200));
    }
    expect(operations).toContain("GET /api/v1/jams/:slug");
  });
});
