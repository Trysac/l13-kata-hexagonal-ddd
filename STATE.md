# Kata hexagonal + DDD — state

Last update: 2026-12-29
Phase: F6 — Released v1.0.0; publication and the Docker phase wait on Miguel

## Estado: CERRADO EN CÓDIGO (2026-12-16)

`make ci` green (KataJam suite on both apps, gitleaks, audit, osv, semgrep), security overrides for the
dev chain (`docs/security-notes.md`), hub manifest validated, independent review PASS recorded in the
planning repository. Maturity: beta.

## Falta (Miguel)

- trivy (container images of the Docker phase not scanned); ADR-0006 (`revisable-por-miguel`). CI on Linux and D1-D3 done 2026-12-26.
- Demo GIF in the READMEs (handoff items 1-4).
- Archive the fork `backend-hexagonal_architecture_base` (item 6); confirm or overrule the
  `revisable-por-miguel` ADRs (item 7); review portfolio.yaml texts (item 8).
- Visibility decision (GitHub shows the repository as public).

## Blocked
- none

## Next step
- Version 1.1.2 (server memory under load) is on `fix/cierre-57`, not pushed: merge and tag it, then repeat the five-run D4 on it (about an hour).

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | done (v1.0.0) | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, Jaeger, load) | D1-D3 done 2026-12-26 (branch `fix/cierre-57`); D4 run on v1.1.0 on 2026-12-29; not repeated at full size on the fix (`evidence/2026-12-29/`) | `make docker-phase`, `make docker-load` |
