// Runs the vendored KataJam acceptance suite (vendor/katajam-spec, spec-v1.0.0) against one of the
// implementations, started in process twice: in test mode and without it (prod-mode check).
//   node scripts/conformance.ts --app control|hexagonal [--suite base|cs|all] [--store pglite|memory]
import { spawn } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { repoRoot } from "./lib/tools.ts";

const { values } = parseArgs({
  options: {
    app: { type: "string", default: "control" },
    suite: { type: "string", default: "base" },
    store: { type: "string", default: "pglite" },
  },
});

const PORTS: Record<string, [number, number]> = {
  control: [21310, 21311],
  hexagonal: [21300, 21301],
};
const ports = PORTS[values.app!];
if (!ports) throw new Error(`unknown app ${values.app}`);

async function start(testMode: boolean, port: number) {
  if (values.app === "control") {
    const { createControl } = await import("../apps/control-layered/main.ts");
    const app = await createControl({ testMode });
    await app.listen(port);
    return app.close;
  }
  // the module path is a variable so this runner type-checks before apps/server exists
  const serverModule = "../apps/server/main.ts";
  const { createServer } = (await import(serverModule)) as {
    createServer(o: { testMode: boolean; store: "pglite" | "memory" }): Promise<{
      listen(port: number): Promise<void>;
      close(): Promise<void>;
    }>;
  };
  const app = await createServer({ testMode, store: values.store as "pglite" | "memory" });
  await app.listen(port);
  return app.close;
}

const closeTest = await start(true, ports[0]);
const closeProd = await start(false, ports[1]);
const spec = join(repoRoot, "vendor", "katajam-spec");
const code = await new Promise<number>((resolve) => {
  const child = spawn(
    process.execPath,
    [
      join(spec, "scripts", "conformance.ts"),
      "--suite",
      values.suite!,
      "--target",
      `http://127.0.0.1:${ports[0]}`,
      "--prod-target",
      `http://127.0.0.1:${ports[1]}`,
    ],
    { cwd: spec, stdio: "inherit" },
  );
  child.on("exit", (c) => resolve(c ?? 1));
});
await closeTest();
await closeProd();

// keep the reports of this run next to the app name
mkdirSync(join(repoRoot, "reports", values.app!), { recursive: true });
for (const f of [
  "junit-conformance.xml",
  "conformance-summary.json",
  "junit-conformance-prod.xml",
]) {
  try {
    cpSync(join(spec, "reports", f), join(repoRoot, "reports", values.app!, f));
  } catch {
    /* a failed run may not produce every report */
  }
}
process.exit(code);
