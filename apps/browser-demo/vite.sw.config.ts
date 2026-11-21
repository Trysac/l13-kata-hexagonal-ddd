// Build of the service worker (dist/sw.js): one classic script (IIFE) with the domain, the
// application, the memory store and the sw adapter; plus dist/demo-seed.ndjson, the demo jam of
// the seed snapshot.
// `node:crypto` (memory store event ids, cover image) is replaced by a small browser shim.
// The JSON Schemas adapters/sw validates bodies with are bundled without their annotations.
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

const ANNOTATIONS = new Set(["title", "description", "examples", "$comment"]);

/** Drops annotation keywords from the bundled spec schemas (they never affect validation). */
function leanSchemas(): Plugin {
  const strip = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(strip)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([k, x]) => !(ANNOTATIONS.has(k) && typeof x !== "object"))
              .map(([k, x]) => [k, strip(x)]),
          )
        : v;
  return {
    name: "lean-schemas",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]vendor[\\/]katajam-spec[\\/]schemas[\\/][^\\/]+\.schema\.json$/.test(id))
        return null;
      return { code: JSON.stringify(strip(JSON.parse(code))), map: null };
    },
  };
}

export default defineConfig({
  root,
  publicDir: false,
  plugins: [demoSeed(), leanSchemas()],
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
