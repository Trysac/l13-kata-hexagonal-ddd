// Dependency rules of the hexagonal core (L13 sheet §4, CLAUDE.md "Hard rules").
// `make ci` runs them over packages, adapters and apps; a violation fails the gate.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "domain-is-pure",
      comment:
        "The domain imports nothing outside itself: no application, adapters, shared platform, npm packages or Node modules.",
      severity: "error",
      from: { path: "^packages/domain/src/" },
      to: { pathNot: "^packages/domain/src/" },
    },
    {
      name: "application-only-domain",
      comment:
        "The application layer depends on the domain only; adapters are reached through its ports.",
      severity: "error",
      from: { path: "^packages/application/src/" },
      to: { pathNot: "^packages/(application|domain)/src/" },
    },
    {
      name: "adapters-do-not-know-each-other",
      comment:
        "An adapter never imports another adapter; the composition root (apps/server) wires them.",
      severity: "error",
      from: { path: "^adapters/([^/]+)/" },
      to: { path: "^adapters/", pathNot: "^adapters/$1/" },
    },
    {
      name: "core-does-not-know-the-apps",
      comment: "Nothing in the core or the adapters imports a composition root.",
      severity: "error",
      from: { path: "^(packages|adapters)/" },
      to: { path: "^apps/" },
    },
    {
      name: "shared-is-technical",
      comment: "The shared platform (ADR-0007) never depends on either implementation.",
      severity: "error",
      from: { path: "^packages/shared/" },
      to: { path: "^(packages/(domain|application)|adapters|apps)/" },
    },
    {
      name: "control-is-isolated",
      comment: "The layered control never imports the hexagonal code.",
      severity: "error",
      from: { path: "^apps/control-layered/" },
      to: { path: "^(packages/(domain|application)|adapters|apps/server)/" },
    },
    {
      name: "hexagonal-ignores-the-control",
      comment: "The hexagonal code never imports the layered control.",
      severity: "error",
      from: { pathNot: "^apps/control-layered/" },
      to: { path: "^apps/control-layered/" },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "not-to-unresolvable",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(vendor|reports|coverage)/" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      extensions: [".ts", ".js", ".json"],
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
    },
  },
};
