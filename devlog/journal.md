# Journal

## 2026-11-20

- Session S001 (L13) starts at 23:00 (-05:00) in the R2 line conversation, right after closing
  r2-katajam-spec. Read the L13 sheet; protocol, wave-2 instruction and R2-comun were read in
  this same conversation and have not changed since (git log of the planning repo).
- Created `Trysac/l13-kata-hexagonal-ddd` (private until §9, MIT, 12 topics), ports 21300-21399.
- Decisions: PGlite as the local PostgreSQL (no Docker), own Kysely dialect because
  kysely-pglite does not support Kysely 0.29 (E101); shared technical platform (chassis, schema,
  tokens) so the measured variable is the architecture only; control built first.
- The layered control passed 44/46 on its first run, then 46/46 + prod-mode after normalizing
  bigserial cursor keys (E102).
