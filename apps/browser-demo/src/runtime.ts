// State of the demo worker (sw.ts wires it to the service-worker events): the composed core, its
// instance id and the seeding, memoized so the seed is fetched and replayed once per instance.
// Kept apart from sw.ts so Node tests can drive it without a ServiceWorkerGlobalScope.
import { composeDemo, type Demo } from "./compose.ts";
import { loadSeed, type SeedResult } from "./seed.ts";
import { randomHex } from "./web-crypto.ts";

export interface DemoStatus {
  instance: string;
  seed: Omit<SeedResult, "failures"> & { failures: number };
}

/** Memoizes a promise; a rejected one is forgotten, so the next call tries again (review m5). */
export function onceUnlessRejected<T>(make: () => Promise<T>): () => Promise<T> {
  let memo: Promise<T> | null = null;
  return () => {
    if (memo) return memo;
    const p = make();
    memo = p;
    p.catch(() => {
      if (memo === p) memo = null;
    });
    return p;
  };
}

export function createDemoRuntime(scope: string, fetchSeedText: () => Promise<string>) {
  let demo: Demo = composeDemo(scope);
  let instance = randomHex(8);
  // The demo jam's seed records, written next to sw.js by vite.sw.config.ts.
  const fetchSeed = onceUnlessRejected(fetchSeedText);

  const start = (): Promise<DemoStatus> => {
    const current = demo;
    return fetchSeed().then(async (text) => {
      const seed = await loadSeed(current, text);
      if (seed.failures.length) console.error("demo seed failures", seed.failures);
      current.clock.set(Temporal.Instant.from(seed.finalClock));
      return { instance, seed: { ...seed, failures: seed.failures.length } };
    });
  };
  let seeded = onceUnlessRejected(start); // seeded on first use

  return {
    get demo(): Demo {
      return demo;
    },
    get instance(): string {
      return instance;
    },
    ensureSeeded: (): Promise<DemoStatus> => seeded(),
    /** A fresh store, a fresh seed: what a reload of the page means. */
    restart(): Promise<DemoStatus> {
      demo = composeDemo(scope);
      instance = randomHex(8);
      seeded = onceUnlessRejected(start);
      return seeded();
    },
  };
}

export type DemoRuntime = ReturnType<typeof createDemoRuntime>;
