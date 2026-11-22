// Security review n6: Cloudflare Pages headers for the static demo, and a page that works under
// that CSP (no inline script or style, no eval, images only from self or data URLs).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const headers = () => {
  const lines = read("public/_headers")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"));
  expect(lines[0]).toBe("/*");
  return Object.fromEntries(
    lines.slice(1).map((l) => {
      const i = l.indexOf(":");
      return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()];
    }),
  );
};

describe("n6: security headers of the static demo", () => {
  it("publishes a CSP that allows only self, the service worker and data-URL images", () => {
    const policy = headers()["content-security-policy"]!;
    const csp = Object.fromEntries(
      policy
        .split(";")
        .map((d) => d.trim().split(/\s+/))
        .map(([name, ...values]) => [name!, values.join(" ")]),
    );
    expect(csp).toEqual({
      "default-src": "'none'",
      "script-src": "'self' https://static.cloudflareinsights.com",
      "style-src": "'self'",
      "img-src": "'self' data:",
      "connect-src": "'self' https://cloudflareinsights.com",
      "worker-src": "'self'",
      "manifest-src": "'self'",
      "base-uri": "'none'",
      "form-action": "'none'",
      "frame-ancestors": "'none'",
      "object-src": "'none'",
    });
  });

  it("sets nosniff, a referrer policy and a permissions policy", () => {
    const h = headers();
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["permissions-policy"]).toMatch(/camera=\(\)/);
    expect(h["permissions-policy"]).toMatch(/geolocation=\(\)/);
    expect(h["permissions-policy"]).toMatch(/microphone=\(\)/);
  });

  it("is copied to dist by the page build", () => {
    expect(read("vite.config.ts")).toMatch(/publicDir: "public"/);
  });

  it("serves a page with no inline script, inline style or event-handler attribute", () => {
    const html = read("index.html");
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]!);
    expect(scripts.length).toBeGreaterThan(0);
    for (const attrs of scripts) expect(attrs).toMatch(/\bsrc="\.\//);
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\son[a-z]+=/);
  });

  it("builds the DOM without inline styles, eval or non-data external images", () => {
    for (const file of ["src/main.ts", "src/sw.ts", "src/runtime.ts", "src/compose.ts"]) {
      const code = read(file);
      expect(code, file).not.toMatch(
        /\.style\b|setAttribute\("style"|innerHTML|eval\(|new Function/,
      );
    }
    const imgs = [...read("src/main.ts").matchAll(/src: `([^`$]*)/g)].map((m) => m[1]);
    expect(imgs).toEqual(["data:image/svg+xml,"]);
  });
});
