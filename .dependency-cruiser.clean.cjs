// The same structure read with Clean Architecture names (ADR-0003): entities (packages/domain),
// use cases (packages/application), interface adapters (adapters/*) and frameworks and drivers
// (apps/server, apps/browser-demo, packages/shared). The dependency rule: source code points inwards only.
/** @type {import('dependency-cruiser').IConfiguration} */
const base = require("./.dependency-cruiser.cjs");

const ENTITIES = "^packages/domain/src/";
const USE_CASES = "^packages/application/src/";
const INTERFACE_ADAPTERS = "^adapters/";
const FRAMEWORKS = "^(apps/server|apps/browser-demo|packages/shared)/";

module.exports = {
  forbidden: [
    {
      name: "entities-point-nowhere",
      severity: "error",
      from: { path: ENTITIES },
      to: { pathNot: ENTITIES },
    },
    {
      name: "use-cases-point-to-entities",
      severity: "error",
      from: { path: USE_CASES },
      to: { path: `${INTERFACE_ADAPTERS}|${FRAMEWORKS}` },
    },
    {
      name: "interface-adapters-do-not-reach-the-composition-root",
      severity: "error",
      from: { path: INTERFACE_ADAPTERS },
      to: { path: "^apps/" },
    },
  ],
  options: base.options,
};
