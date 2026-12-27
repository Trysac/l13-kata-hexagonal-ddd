// Secondary adapter (D3): one plain-text e-mail per published event, over SMTP. The message names
// the event only; its data stays in the outbox, so no handle or project text travels by mail.
// Sending runs off the dispatcher chain, like webhook delivery: `notify` only queues, so a mail server
// that is down delays mail and nothing else. One message goes out at a time, in order; it is retried
// with exponential backoff (1 s up to 60 s) until the server takes it or refuses it for good (5xx).
// The queue lives in memory: at most `maxQueued` wait, and a restart loses them.
import { createTransport } from "nodemailer";
import type { Notifier } from "#application/ports.ts";

export interface SmtpOptions {
  /** smtp://host:port */
  url: string;
  from: string;
  to: string;
}

export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
}

export interface MailTransport {
  sendMail(message: MailMessage): Promise<unknown>;
  close(): void;
}

export interface MailQueueOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Messages waiting (default 1,000); beyond it a new one is dropped and counted. */
  maxQueued?: number;
}

export class MailNotifier implements Notifier {
  private readonly transport: MailTransport;
  private readonly addresses: { from: string; to: string };
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxQueued: number;
  private readonly waiting: MailMessage[] = [];
  private sending: Promise<void> | null = null;
  private closed = false;
  private wake: () => void = () => undefined;
  /** Messages lost to a full queue. */
  dropped = 0;
  /** Messages the server refused for good (5xx). */
  rejected = 0;

  constructor(
    transport: MailTransport,
    addresses: { from: string; to: string },
    opts: MailQueueOptions = {},
  ) {
    this.transport = transport;
    this.addresses = addresses;
    this.baseDelayMs = opts.baseDelayMs ?? 1000;
    this.maxDelayMs = opts.maxDelayMs ?? 60_000;
    this.maxQueued = opts.maxQueued ?? 1000;
  }

  async notify(event: Record<string, unknown>): Promise<void> {
    if (this.closed || this.waiting.length >= this.maxQueued) {
      this.dropped += 1;
      return;
    }
    const type = String(event.type);
    this.waiting.push({
      ...this.addresses,
      subject: `KataJam: ${type}`,
      text: `event: ${type}\nid: ${String(event.id)}\nat: ${String(event.time)}\n`,
    });
    this.sending ??= this.drain();
  }

  /** Resolves once nothing waits (tests); it does not resolve while the mail server is down. */
  async idle(): Promise<void> {
    while (this.sending) await this.sending;
  }

  /** Stops sending; the messages still waiting are lost. */
  async close(): Promise<void> {
    this.closed = true;
    this.wake();
    this.transport.close();
    await this.idle();
  }

  private async drain(): Promise<void> {
    let failures = 0;
    while (!this.closed && this.waiting.length > 0) {
      try {
        await this.transport.sendMail(this.waiting[0]!);
      } catch (e) {
        const { code, responseCode = 0 } = e as { code?: string; responseCode?: number };
        if (responseCode < 500) {
          if (failures === 0) console.error("mail not sent, retrying", code ?? responseCode);
          await this.pause(Math.min(this.baseDelayMs * 2 ** failures, this.maxDelayMs));
          failures += 1;
          continue;
        }
        this.rejected += 1;
        console.error("mail refused", responseCode);
      }
      failures = 0;
      this.waiting.shift();
    }
    // in the same tick as the last check of the queue: a later `notify` starts a new run
    this.sending = null;
  }

  /** Waits without keeping the process alive; `close` ends it early. */
  private pause(ms: number): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms).unref();
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

export function createSmtpNotifier(opts: SmtpOptions, queue?: MailQueueOptions): MailNotifier {
  const transport = createTransport({
    url: opts.url,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 5000,
  });
  return new MailNotifier(transport, { from: opts.from, to: opts.to }, queue);
}
