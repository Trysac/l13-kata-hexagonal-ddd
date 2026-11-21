// Service worker entry (built as a classic script, dist/sw.js). It composes the core in memory,
// seeds the demo jam and answers `/api/v1/*` below its own scope through the sw adapter; every
// other request falls through to the network untouched (no respondWith).
//
// A browser may stop an idle service worker and lose its memory: the page pings it while open,
// and each API response carries `x-demo-instance` so the page notices a restart.
import { composeDemo, type Demo } from "./compose.ts";
import { loadSeed, type SeedResult } from "./seed.ts";
import { randomHex } from "./web-crypto.ts";

// Minimal service-worker types (the project typechecks against the DOM library only).
interface ExtendableEvent extends Event {
  waitUntil(p: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  readonly request: Request;
  respondWith(r: Promise<Response>): void;
}
interface ExtendableMessageEvent extends ExtendableEvent {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}
interface SwScope {
  readonly registration: { readonly scope: string };
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", fn: (e: ExtendableEvent) => void): void;
  addEventListener(type: "fetch", fn: (e: FetchEvent) => void): void;
  addEventListener(type: "message", fn: (e: ExtendableMessageEvent) => void): void;
}
const sw = self as unknown as SwScope;

export interface DemoStatus {
  instance: string;
  seed: Omit<SeedResult, "failures"> & { failures: number };
}

let demo: Demo = composeDemo(sw.registration.scope);
let instance = randomHex(8);
let seeded: Promise<DemoStatus> | null = null; // seeded on first use
const ensureSeeded = (): Promise<DemoStatus> => (seeded ??= start());

// The demo jam's seed records, written next to sw.js by vite.sw.config.ts. Fetched by the worker
// itself, so the request never reaches its own fetch handler.
let seedText: Promise<string> | null = null;
const fetchSeed = (): Promise<string> =>
  (seedText ??= fetch(new URL("demo-seed.ndjson", sw.registration.scope)).then((r) => {
    if (!r.ok) throw new Error(`demo-seed.ndjson: HTTP ${r.status}`);
    return r.text();
  }));

function start(): Promise<DemoStatus> {
  const current = demo;
  return fetchSeed().then(async (text) => {
    const seed = await loadSeed(current, text);
    if (seed.failures.length) console.error("demo seed failures", seed.failures);
    current.clock.set(Temporal.Instant.from(seed.finalClock));
    return { instance, seed: { ...seed, failures: seed.failures.length } };
  });
}

/** A fresh store, a fresh seed: what a reload of the page means. */
function restart(): Promise<DemoStatus> {
  demo = composeDemo(sw.registration.scope);
  instance = randomHex(8);
  seeded = start();
  return seeded;
}

sw.addEventListener("install", (e) => e.waitUntil(sw.skipWaiting()));
sw.addEventListener("activate", (e) => e.waitUntil(sw.clients.claim()));

sw.addEventListener("message", (e) => {
  const type = (e.data as { type?: string } | null)?.type;
  const port = e.ports[0];
  if (!port || (type !== "reset" && type !== "status")) return;
  const work = (type === "reset" ? restart() : ensureSeeded()).then(
    (status) => port.postMessage({ ok: true, status }),
    (err: unknown) => port.postMessage({ ok: false, error: String(err) }),
  );
  e.waitUntil(work);
});

sw.addEventListener("fetch", (e) => {
  if (!demo.api.handles(e.request)) return; // S9: not ours, the browser fetches it
  const current = demo;
  e.respondWith(
    ensureSeeded().then(async () => {
      const res = (await current.handle(e.request))!;
      const headers = new Headers(res.headers);
      headers.set("x-demo-instance", instance);
      return new Response(res.body, { status: res.status, headers });
    }),
  );
});
