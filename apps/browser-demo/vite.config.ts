// Build of the demo page (dist/index.html and its assets). The service worker is a second build
// (vite.sw.config.ts) because it must be a classic script with no shared chunks. Relative base:
// the site works from any sub-path, e.g. /l13-kata-hexagonal-ddd/. public/ holds `_headers`, the
// Cloudflare Pages security headers (CSP and friends), copied as is to dist/.
//   make demo        (both builds)      make demo-serve   (http://127.0.0.1:21320/)
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  base: "./",
  publicDir: "public",
  build: { outDir: "dist", emptyOutDir: true, target: "es2022", sourcemap: false },
  preview: { host: "127.0.0.1", port: 21320, strictPort: true },
  server: { host: "127.0.0.1", port: 21320, strictPort: true },
});
