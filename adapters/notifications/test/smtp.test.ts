// Mail queue: sending leaves the dispatcher chain, waits for a server that is down, and is bounded.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MailNotifier,
  type MailMessage,
  type MailQueueOptions,
} from "#adapters/notifications/smtp.ts";

const event = (n: number) => ({
  id: `evt_${n}`,
  type: `T${n}`,
  time: "2027-03-01T12:00:00Z",
  data: { handle: "must-not-travel" },
});

function setup(opts: MailQueueOptions = {}) {
  const sent: MailMessage[] = [];
  const attempts: string[] = [];
  /** Thrown by the next sends, in order; then the server is up. */
  const failures: Error[] = [];
  const transport = {
    sendMail: async (m: MailMessage) => {
      attempts.push(m.subject);
      const failure = failures.shift();
      if (failure) throw failure;
      sent.push(m);
    },
    close: () => undefined,
  };
  const mail = new MailNotifier(transport, { from: "a@example.test", to: "b@example.test" }, opts);
  return { mail, sent, attempts, failures };
}
const down = () => Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
const answer = (responseCode: number) => Object.assign(new Error("smtp"), { responseCode });

vi.spyOn(console, "error").mockImplementation(() => undefined);
afterEach(() => void vi.useRealTimers());

describe("mail queue", () => {
  it("names the event and carries none of its data", async () => {
    const { mail, sent } = setup();
    await mail.notify(event(1));
    await mail.idle();
    expect(sent).toEqual([
      {
        from: "a@example.test",
        to: "b@example.test",
        subject: "KataJam: T1",
        text: "event: T1\nid: evt_1\nat: 2027-03-01T12:00:00Z\n",
      },
    ]);
  });

  it("keeps the order and sends each message once when the server comes back", async () => {
    const { mail, sent, attempts, failures } = setup({ baseDelayMs: 1 });
    failures.push(down(), down(), answer(421));
    await mail.notify(event(1));
    await mail.notify(event(2));
    await mail.idle();
    expect(attempts).toEqual([
      "KataJam: T1",
      "KataJam: T1",
      "KataJam: T1",
      "KataJam: T1",
      "KataJam: T2",
    ]);
    expect(sent.map((m) => m.subject)).toEqual(["KataJam: T1", "KataJam: T2"]);
  });

  it("doubles the delay between attempts up to the limit", async () => {
    vi.useFakeTimers();
    const { mail, attempts, failures } = setup({ baseDelayMs: 100, maxDelayMs: 300 });
    failures.push(down(), down(), down(), down());
    await mail.notify(event(1));
    const seen: number[] = [];
    for (const ms of [0, 99, 1, 199, 1, 299, 1, 299, 1]) {
      await vi.advanceTimersByTimeAsync(ms);
      seen.push(attempts.length);
    }
    expect(seen).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5]);
  });

  it("drops a message the server refuses for good and goes on", async () => {
    const { mail, sent, failures } = setup();
    failures.push(answer(550));
    await mail.notify(event(1));
    await mail.notify(event(2));
    await mail.idle();
    expect(mail.rejected).toBe(1);
    expect(sent.map((m) => m.subject)).toEqual(["KataJam: T2"]);
  });

  it("is bounded, and closing ends the wait for a server that is down", async () => {
    const { mail, sent, failures } = setup({ baseDelayMs: 60_000, maxQueued: 2 });
    failures.push(down());
    for (let i = 1; i <= 5; i++) await mail.notify(event(i));
    expect(mail.dropped).toBe(3);
    await new Promise((r) => setImmediate(r));
    await mail.close();
    await mail.notify(event(6));
    expect(mail.dropped).toBe(4);
    expect(sent).toEqual([]);
  });
});
