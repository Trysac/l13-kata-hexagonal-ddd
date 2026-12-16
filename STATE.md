# Kata hexagonal + DDD — state

Last update: 2026-12-16 (v1.0.3: security overrides; v1.0.2: demo CSP allows Cloudflare Web Analytics; v1.0.1: browser demo live at https://kata-hexagonal-ddd.josemiguelgomez.dev)
Phase: F6 — Released v1.0.0; publication and the Docker phase wait on Miguel

## Estado: CERRADO EN CÓDIGO (2026-12-16)

`make ci` green (KataJam suite on both apps, gitleaks, audit, osv, semgrep), security overrides for the
dev chain (`docs/security-notes.md`), hub manifest validated, independent review PASS recorded in the
planning repository. Maturity: beta.

## Falta (Miguel)

- CI on Linux and trivy (not available on the main PC); Docker phase `make docker-phase` (handoff item 5).
- Demo GIF in the READMEs (handoff items 1-4).
- Archive the fork `backend-hexagonal_architecture_base` (item 6); confirm or overrule the
  `revisable-por-miguel` ADRs (item 7); review portfolio.yaml texts (item 8).
- Visibility decision (GitHub shows the repository as public).

## Blocked
- none

## Next step
- None in this line: the remaining items wait on Miguel (above). Per Miguel (2026-11-21), the line stops after L13.

## Blocks
| Block | Content | Status | Verify |
|---|---|---|---|
| K1 | Layered control, hexagonal core, GraphQL, CS1-CS5, demo, metrics | done (v1.0.0) | `make ci` |
| DK | Docker phase (PostgreSQL, Testcontainers, Mailpit, full load) | needs-miguel (authorize Docker; RAM estimated: 1 GB) | `make docker-phase` |
