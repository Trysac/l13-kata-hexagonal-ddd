// Merges the unit and conformance JUnit reports that exist into reports/junit-all.xml.
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

const inputs = [
  "reports/junit-unit.xml",
  "reports/control/junit-conformance.xml",
  "reports/hexagonal/junit-conformance.xml",
].filter(existsSync);
execFileSync(process.execPath, ["scripts/merge-junit.ts", ...inputs, "reports/junit-all.xml"], {
  stdio: "inherit",
});
