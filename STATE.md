# Kata hexagonal + DDD — state

Last update: 2026-12-26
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
- D4 (`make docker-load` on a quiet machine, about an hour), then merge and tag v1.1.0 from `fix/cierre-57`.

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | done (v1.0.0) | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, Jaeger, load) | D1-D3 done 2026-12-26 (branch `fix/cierre-57`); D4 not run (`no_verificado`) | `make docker-phase`, `make docker-load` |
