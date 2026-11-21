// The same structure read with Clean Architecture names (ADR-0003). The rule set is complete on
// its own: it does not reuse the hexagonal rules, only their resolver options, so a planted
// violation must be caught by both sets independently (test/dependency-rules.test.ts).
//
// Rings, innermost first:
//   entities            packages/domain/src
//   use cases           packages/application/src
//   interface adapters  adapters/*
//   frameworks/drivers  apps/server, apps/browser-demo (composition roots), npm packages, Node,
//                       and packages/shared: a project-local driver library (HTTP chassis, Kysely
//                       dialect, clock, token, schema). Interface adapters may use it exactly as
//                       they use Fastify or Kysely; entities and use cases may not; it never
//                       imports any ring of either implementation.
// The dependency rule: source code points inwards only.
/** @type {import('dependency-cruiser').IConfiguration} */
const base = require("./.dependency-cruiser.cjs");

const ENTITIES = "^packages/domain/src/";
const USE_CASES = "^packages/application/src/";
const INTERFACE_ADAPTERS = "^adapters/";
const COMPOSITION_ROOTS = "^apps/(server|browser-demo)/";
const PLATFORM = "^packages/shared/";
const CONTROL = "^apps/control-layered/";

module.exports = {
  forbidden: [
    {
      name: "clean-entities-import-nothing",
      comment:
        "Entities import only other entities: no use cases, adapters, platform, npm packages or Node modules.",
      severity: "error",
      from: { path: ENTITIES },
      to: { pathNot: ENTITIES },
    },
    {
      name: "clean-use-cases-import-only-entities",
      comment:
        "Use cases import entities and other use cases only: no npm packages, no Node modules.",
      severity: "error",
      from: { path: USE_CASES },
      to: { pathNot: `${ENTITIES}|${USE_CASES}` },
    },
    {
      name: "clean-interface-adapters-are-independent",
      comment: "An interface adapter never imports another one; a composition root wires them.",
      severity: "error",
      from: { path: "^adapters/([^/]+)/" },
      to: { path: INTERFACE_ADAPTERS, pathNot: "^adapters/$1/" },
    },
    {
      name: "clean-interface-adapters-point-inwards",
      comment: "Interface adapters never import a composition root (frameworks and drivers ring).",
      severity: "error",
      from: { path: INTERFACE_ADAPTERS },
      to: { path: "^apps/" },
    },
    {
      name: "clean-platform-is-a-driver-library",
      comment:
        "packages/shared is a driver library: it never imports entities, use cases, interface adapters or an app.",
      severity: "error",
      from: { path: PLATFORM },
      to: { path: `${ENTITIES}|${USE_CASES}|${INTERFACE_ADAPTERS}|^apps/` },
    },
    {
      name: "clean-control-is-isolated",
      comment:
        "The layered control never imports the Clean rings or the hexagonal composition roots.",
      severity: "error",
      from: { path: CONTROL },
      to: { path: `${ENTITIES}|${USE_CASES}|${INTERFACE_ADAPTERS}|${COMPOSITION_ROOTS}` },
    },
    {
      name: "clean-nothing-imports-the-control",
      comment: "No ring of the Clean reading imports the layered control.",
      severity: "error",
      from: { pathNot: CONTROL },
      to: { path: CONTROL },
    },
    {
      name: "clean-no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "clean-not-to-unresolvable",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: base.options,
};
