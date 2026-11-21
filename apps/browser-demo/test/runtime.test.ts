// Review m5: a failed seed fetch must not be memoized forever; reset (restart) recovers.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createDemoRuntime, onceUnlessRejected } from "../src/runtime.ts";
import { DEMO_JAM_REF, selectJam } from "../src/seed.ts";

const SEED = selectJam(
  readFileSync(
    new URL("../../../vendor/katajam-spec/seed/snapshot/katajam-seed-v1.ndjson", import.meta.url),
    "utf8",
  ),
  DEMO_JAM_REF,
  5,
);

describe("demo worker runtime", () => {
  it("retries the seed fetch after a failure, and restart() recovers", async () => {
    let calls = 0;
    const runtime = createDemoRuntime("https://demo.example.test/kata/", () => {
      calls++;
      return calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve(SEED);
    });
    await expect(runtime.ensureSeeded()).rejects.toThrow("offline");
    const status = await runtime.restart();
    expect(calls).toBe(2);
    expect(status.instance).toBe(runtime.instance);
    expect(status.seed.failures).toBe(0);
    expect(runtime.demo.fingerprint().counts.jams).toBe(1);
    await runtime.ensureSeeded();
    expect(calls).toBe(2); // a successful fetch stays memoized
  });

  it("retries a failed seeding on the next use without a restart", async () => {
    let calls = 0;
    const runtime = createDemoRuntime("https://demo.example.test/kata/", () =>
      ++calls === 1 ? Promise.reject(new Error("HTTP 503")) : Promise.resolve(SEED),
    );
    await expect(runtime.ensureSeeded()).rejects.toThrow("HTTP 503");
    await expect(runtime.ensureSeeded()).resolves.toMatchObject({ seed: { failures: 0 } });
  });

  it("onceUnlessRejected shares one pending promise", async () => {
    let n = 0;
    const once = onceUnlessRejected(() => Promise.resolve(++n));
    expect(await Promise.all([once(), once()])).toEqual([1, 1]);
    expect(await once()).toBe(1);
  });
});
