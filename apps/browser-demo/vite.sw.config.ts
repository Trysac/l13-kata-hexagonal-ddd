// Build of the service worker (dist/sw.js): one classic script (IIFE) with the domain, the
// application, the memory store and the sw adapter; plus dist/demo-seed.ndjson, the demo jam of
// the seed snapshot.
// `node:crypto` (memory store event ids, cover image) is replaced by a small browser shim.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { DEMO_JAM_REF, DEMO_MAX_RATINGS, selectJam } from "./src/seed.ts";

const root = fileURLToPath(new URL(".", import.meta.url));
const SNAPSHOT = new URL(
  "../../vendor/katajam-spec/seed/snapshot/katajam-seed-v1.ndjson",
  import.meta.url,
);

/** Writes dist/demo-seed.ndjson: the records of the demo jam only, selected at build time. */
function demoSeed(): Plugin {
  return {
    name: "demo-seed",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "demo-seed.ndjson",
        source: selectJam(readFileSync(SNAPSHOT, "utf8"), DEMO_JAM_REF, DEMO_MAX_RATINGS),
      });
    },
  };
}

export default defineConfig({
  root,
  publicDir: false,
  plugins: [demoSeed()],
  resolve: {
    alias: [
      {
        find: /^(node:)?crypto$/,
        replacement: fileURLToPath(new URL("src/node-crypto-shim.ts", import.meta.url)),
      },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2022",
    sourcemap: false,
    lib: {
      entry: fileURLToPath(new URL("src/sw.ts", import.meta.url)),
      formats: ["iife"],
      name: "katajamDemoWorker",
      fileName: () => "sw.js",
    },
  },
});
