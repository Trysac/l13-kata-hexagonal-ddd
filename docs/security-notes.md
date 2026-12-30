# Security notes

## 2026-12-30

- OSV-Scanner reported GHSA-p9q2-3w37-w9wr (moderate) on `minimatch` 11.0.10, a development dependency. The
  override now asks for 11.0.25, the first fixed version.

## 2026-12-26 (Linux, `fix/cierre-57`)

- `make ci`: gitleaks, `pnpm audit`, OSV-Scanner (570 packages of `pnpm-lock.yaml`) and Semgrep report no findings.
- `pnpm audit` and OSV-Scanner repeated after adding the Docker phase dependencies: no known vulnerabilities.
- Container images of the Docker phase were not scanned (`no_verificado`).

## Closure 2026-12-16

- **gitleaks** over the full history (53 commits at closure start): no leaks.
- **pnpm audit** (`--audit-level high`) found one critical, two high and one low advisory in the dev-only
  chain `@stryker-mutator/core` (`cross-spawn` 7.0.x, `minimatch` 11.0.9). Fixed with `pnpm.overrides`
  (`cross-spawn@<7.1.1`, `minimatch@<11.0.10`); `pnpm audit` and osv-scanner now report no issues.
- **osv-scanner** on `pnpm-lock.yaml`: no issues after the overrides.
- **semgrep** (`p/typescript`, `p/nodejs`, `--error`) over `packages adapters apps scripts`: no findings.
- **trivy**: not run (the Docker phase was not authorised in this closure).
- **Git authorship**: all 53 commits are by the owner's current address.
