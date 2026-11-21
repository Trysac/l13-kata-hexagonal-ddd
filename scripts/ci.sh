#!/bin/sh
# Local quality gate (protocol §3.4): format, lint, types, dependency rules, unit/property/contract
# tests with coverage (core thresholds), README tables generated from metrics/, the KataJam
# acceptance suite against both implementations, security.
set -u
START=$(date +%s)
PNPM=${PNPM:-"npx -y pnpm@10.34.9"}
FAILED=""

step() {
  name=$1; shift
  echo "==> $name"
  if ! "$@"; then FAILED=$name; finish 1; fi
}

finish() {
  node scripts/ci-log.ts ci "$1" "$START" "$FAILED" reports/junit-all.xml
  if [ "$1" = 0 ]; then echo "make ci: OK"; else echo "make ci: FAILED at step '$FAILED'" >&2; fi
  exit "$1"
}

mkdir -p reports
step format   $PNPM exec prettier --check .
step lint     $PNPM exec eslint .
step types    node node_modules/typescript7/bin/tsc -p tsconfig.json
step types-demo node node_modules/typescript7/bin/tsc -p apps/browser-demo/tsconfig.json
if [ -f .dependency-cruiser.cjs ]; then step deps $PNPM exec depcruise packages adapters apps --config .dependency-cruiser.cjs; fi
if [ -f .dependency-cruiser.clean.cjs ]; then step deps-clean $PNPM exec depcruise packages adapters apps --config .dependency-cruiser.clean.cjs; fi
step unit     $PNPM exec vitest run --coverage --passWithNoTests
step readme-tables node scripts/readme-tables.ts --check
step demo-build make --no-print-directory demo
step conformance-control node scripts/conformance.ts --app control --suite all
if [ -f apps/server/main.ts ]; then step conformance-hexagonal node scripts/conformance.ts --app hexagonal --suite all; fi
step merge-reports node scripts/merge-reports.ts
step secrets  gitleaks detect --no-banner --redact --source . --config .gitleaks.toml
step audit    $PNPM audit --audit-level high
step osv      osv-scanner scan --lockfile pnpm-lock.yaml
SAST_DIRS=$(for d in packages adapters apps scripts; do [ -d "$d" ] && printf '%s ' "$d"; done)
step sast     semgrep scan --metrics=off --error --quiet --config p/typescript --config p/nodejs $SAST_DIRS
finish 0
