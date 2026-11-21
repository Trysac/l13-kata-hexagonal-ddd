# L13 · Kata hexagonal + DDD (l13-kata-hexagonal-ddd)

KataJam (contract: `vendor/katajam-spec`, pinned `spec-v1.0.0`, read-only) built twice in one
repo: a hexagonal + tactical DDD modular monolith (`packages/domain`, `packages/application`,
`adapters/*`, `apps/server`) and a layered control (`apps/control-layered`). Both pass the same
black-box suite; the change scenarios CS1-CS5 are applied to both and measured.

Tracking: follow seguimiento-v2 (Trysac/00c-mirador/standard/seguimiento-v2.md).
Keep mirador.yaml, STATE.md and odd/tasks/*.md in that exact shape; update them in the same
commit that changes the state. Anything that needs Miguel is `needs-miguel`, never a note
inside `done`. No secrets or client data in these files.

## Hard rules

- `packages/domain` imports nothing outside itself (Temporal and the standard library only);
  `packages/application` imports only `domain`; no adapter imports another adapter
  (`.dependency-cruiser.cjs`). The control never imports the hexagonal code, nor vice versa;
  both may use `packages/shared` (technical platform only, ADR-0007).
- The contract is the vendored spec; never edit `vendor/katajam-spec` by hand
  (refresh it with a `git archive` of the pinned tag of the katajam-spec repository extracted over
  `vendor/katajam-spec`, e.g. `git -C <spec clone> archive spec-v1.0.0 | tar -x -C vendor/katajam-spec`).
- No Docker in this phase: PGlite (PostgreSQL in WASM) is the local database; real PostgreSQL,
  Testcontainers and Mailpit are in `odd/tasks/docker-phase.md`.
- Ports `21300-21399` on 127.0.0.1 (server 21300, control 21310, demo 21320).
- Files with backslashes are written with the editor, never through shell heredocs.
- Code, docs and commits in English; Conventional Commits; no AI attribution lines.

## Commands

`make setup` · `make ci` · `make conformance APP=control|hexagonal` · `make server` · `make control` · `make report`.
