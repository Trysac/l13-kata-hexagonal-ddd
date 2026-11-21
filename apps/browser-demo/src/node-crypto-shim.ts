// Stand-in for `node:crypto` in the browser bundle (vite.config.ts aliases it). It covers exactly
// what the modules bundled into the demo call: `randomBytes(n).toString("hex")` (event ids in the
// memory store) and `createHash("sha256").update(text).digest()` (the cover image). Anything else
// throws, so a new Node-only call surfaces at once instead of misbehaving silently.
import { randomHex, sha256, toHex } from "./web-crypto.ts";

export function randomBytes(n: number): { toString(encoding: "hex"): string } {
  const hex = randomHex(n);
  return {
    toString(encoding: "hex") {
      if (encoding !== "hex") throw new Error(`randomBytes shim: unsupported encoding ${encoding}`);
      return hex;
    },
  };
}

export function createHash(algorithm: string) {
  if (algorithm !== "sha256") throw new Error(`createHash shim: unsupported ${algorithm}`);
  const chunks: Uint8Array[] = [];
  const hash = {
    update(text: string, _encoding?: "utf8") {
      chunks.push(new TextEncoder().encode(text));
      return hash;
    },
    digest(encoding?: "hex"): Uint8Array | string {
      const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let off = 0;
      for (const c of chunks) {
        all.set(c, off);
        off += c.length;
      }
      const out = sha256(all);
      return encoding === "hex" ? toHex(out) : out;
    },
  };
  return hash;
}
