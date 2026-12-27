// Runs the vendored KataJam acceptance suite (vendor/katajam-spec, spec-v1.0.0) against one of the
// implementations, started in process twice: in test mode and without it (prod-mode check).
//   node scripts/conformance.ts --app control|hexagonal [--suite base|cs|all] [--store pglite|memory]
// The gate runs --suite all: the base suite plus every change scenario listed in kata.config.json.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { repoRoot } from "./lib/tools.ts";
import { appliedChangeScenarios, CHANGE_SCENARIOS } from "../packages/shared/src/kata-config.ts";

const { values } = parseArgs({
  options: {
    app: { type: "string", default: "control" },
    suite: { type: "string", default: "base" },
    store: { type: "string", default: "pglite" },
    // servers already listening on the same ports (docker compose, D1)
    external: { type: "boolean", default: false },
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

const none = async () => undefined;
const closeTest = values.external ? none : await start(true, ports[0]);
const closeProd = values.external ? none : await start(false, ports[1]);
const spec = join(repoRoot, "vendor", "katajam-spec");
const out = join(repoRoot, "reports", values.app!);
mkdirSync(out, { recursive: true });

/** One run of the vendored runner; its reports are kept under reports/<app>/ with a label. */
async function run(label: string, args: string[]): Promise<number> {
  const code = await new Promise<number>((resolve) => {
    const child = spawn(
      process.execPath,
      [
        join(spec, "scripts", "conformance.ts"),
        ...args,
        "--target",
        `http://127.0.0.1:${ports![0]}`,
        "--prod-target",
        `http://127.0.0.1:${ports![1]}`,
      ],
      { cwd: spec, stdio: "inherit" },
    );
    child.on("exit", (c) => resolve(c ?? 1));
  });
  const suffix = label === "base" ? "" : `-${label}`;
  for (const f of ["junit-conformance", "conformance-summary", "junit-conformance-prod"]) {
    const ext = f.startsWith("junit") ? "xml" : "json";
    try {
      cpSync(join(spec, "reports", `${f}.${ext}`), join(out, `${f}${suffix}.${ext}`));
    } catch {
      /* a failed run may not produce every report */
    }
  }
  return code;
}

// --suite base: the 46 base scenarios. --suite cs / all: the change scenarios applied so far
// (kata.config.json); with all five applied, one full run also checks every event type.
const applied = appliedChangeScenarios();
let code = 0;
if (values.suite === "base") code = await run("base", ["--suite", "base"]);
else if (values.suite === "all" && applied.length === CHANGE_SCENARIOS.length)
  code = await run("base", ["--suite", "all"]);
else {
  if (values.suite === "all") code = await run("base", ["--suite", "base"]);
  for (const id of applied) {
    const c = await run(id.toLowerCase(), ["--suite", "cs", "--only", id.toLowerCase()]);
    code = code || c;
  }
}
await closeTest();
await closeProd();
process.exit(code);
