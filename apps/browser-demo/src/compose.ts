// Composition root of the browser demo: the same domain and use cases as apps/server, wired to
// the in-memory store and to the service-worker REST adapter instead of Fastify. It runs in the
// service worker (sw.ts) and in Node for the tests (test/browser-demo.test.ts).
import { coverSvg } from "#shared/cover.ts";
import { TestableClock } from "#shared/time.ts";
import { createUseCases } from "#application/usecases.ts";
import { MemoryStore } from "#adapters/memory/memory-store.ts";
import { createSwAdapter } from "#adapters/sw/sw.ts";
import { randomHex, sha256Hex } from "./web-crypto.ts";

/** Clock of a fresh demo before the seed moves it (the seed ends at its `finalClock`). */
export const DEMO_START_CLOCK = "2027-03-01T12:00:00Z";

export function composeDemo(base: string) {
  const store = new MemoryStore();
  const clock = new TestableClock(DEMO_START_CLOCK);
  const uc = createUseCases({
    uow: store,
    clock,
    ids: { next: (prefix) => `${prefix}_${randomHex(6)}` },
    secrets: { generate: () => randomHex(32) },
    hasher: { sha256Hex },
    cover: coverSvg,
  });
  const tokenUsers = new Map<string, string>();
  const api = createSwAdapter({
    uc,
    base,
    tokens: {
      issue(user) {
        const token = `demo_${randomHex(24)}`;
        tokenUsers.set(token, user.id);
        return token;
      },
      userIdOf: (token) => tokenUsers.get(token) ?? null,
    },
  });
  // No notifier runs in the tab (no e-mail, no webhooks): mark the outbox as delivered after each
  // request so it does not grow with pending events.
  const drainOutbox = async () => {
    for (const e of await store.undispatched()) await store.markDispatched(e.seq);
  };
  return {
    api,
    clock,
    /** Handles one request (null when it is not for the API) and drains the outbox. */
    async handle(request: Request): Promise<Response | null> {
      const res = await api.handle(request);
      if (res) await drainOutbox();
      return res;
    },
    fingerprint: () => store.fingerprint(),
    reset() {
      store.reset();
      clock.reset();
      tokenUsers.clear();
    },
  };
}

export type Demo = ReturnType<typeof composeDemo>;
