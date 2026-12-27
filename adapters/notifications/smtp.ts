// Secondary adapter (D3): one plain-text e-mail per published event, over SMTP. The message names
// the event only; its data stays in the outbox, so no handle or project text travels by mail.
import { createTransport } from "nodemailer";
import type { Notifier } from "#application/ports.ts";

export interface SmtpOptions {
  /** smtp://host:port */
  url: string;
  from: string;
  to: string;
}

export function createSmtpNotifier(opts: SmtpOptions): Notifier {
  const transport = createTransport({
    url: opts.url,
    connectionTimeout: 5000,
    socketTimeout: 5000,
  });
  return {
    async notify(event: Record<string, unknown>) {
      const type = String(event.type);
      await transport.sendMail({
        from: opts.from,
        to: opts.to,
        subject: `KataJam: ${type}`,
        text: `event: ${type}\nid: ${String(event.id)}\nat: ${String(event.time)}\n`,
      });
    },
  };
}
