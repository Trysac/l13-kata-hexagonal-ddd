# Miguel checklist — l13-kata-hexagonal-ddd

Everything that does not depend on you is done and verified with `make ci`. These are the only
open items, in the order that unblocks the most.

## Before making the repository public

0. **Author e-mail in the git history.** Every commit carries the git identity configured on
   this PC. The wave-2 rule says the repository goes public at closure; it stays **private**
   until you decide, because publishing exposes that address.
   - Option A (recommended): rewrite authorship to your GitHub noreply address, then publish.
     ```bash
     git -C l13-kata-hexagonal-ddd filter-repo --mailmap <mailmap-file>
     git -C l13-kata-hexagonal-ddd push --force --tags origin main
     gh repo edit Trysac/l13-kata-hexagonal-ddd --visibility public --accept-visibility-change-consequences
     ```
   - Option B: accept the address as is and only run the last command.
   - Verify: `git log --format='%ae' | sort -u` shows only the address you chose.

## Keys and accounts

1. **Portfolio domain in Cloudflare** (shared by every project; buy it once).
   - Why: the demo lives at `kata-hexagonal-ddd.<PORTFOLIO_DOMAIN>` (protocol §7; the sheet's
     GitHub Pages is read as Cloudflare Pages, wave-2 rule 4).
2. **Cloudflare API token and account id for Pages** (scope: *Cloudflare Pages — Edit*).
   - Set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the shell, never in a file.

## Deploy

3. **First deploy of the browser demo** (after 1 and 2), with the command in
   [`docs/deploy.md`](../deploy.md); then add the custom domain in the Pages project.
   - Verify: open `https://kata-hexagonal-ddd.<PORTFOLIO_DOMAIN>/` and load the seed.
4. **Set the repository Website field** once the demo is live, put the link in both READMEs
   and record the demo GIF there (the desktop app browser cannot register service workers, so the
   GIF needs a normal browser window).
   ```bash
   gh repo edit Trysac/l13-kata-hexagonal-ddd --homepage https://kata-hexagonal-ddd.<PORTFOLIO_DOMAIN>
   ```
5. **Authorize Docker for this project** (RAM estimate 1 GB) to run
   [`odd/tasks/docker-phase.md`](../../odd/tasks/docker-phase.md): both implementations on
   PostgreSQL 17 (D1), the port contract suite on Testcontainers (D2), Mailpit and Jaeger (D3),
   `judging-rush` 200 VU × 5 min × 5 runs (D4). D4 fills `/runtime`, `/r2/load` and
   `/conformance/raceInvariantsExact` in `metrics/kata-metrics.json`.
   - Verify: `make docker-phase` (enabled in that phase) and the evidence folder of that day.

## Repositories

6. **Archive the fork `backend-hexagonal_architecture_base`** (L1: "Al cerrar L13, el fork
   backend-hexagonal_architecture_base se archiva"). Archiving another repository of the account
   is outside this repository's authority. Assumption: the fork lives under `Trysac`.
   ```bash
   gh repo archive Trysac/backend-hexagonal_architecture_base --yes
   ```
   - Verify: `gh repo view Trysac/backend-hexagonal_architecture_base --json isArchived`.

## Reviews

7. **Revisable decisions** — confirm or overrule (each ADR says what changes if you overrule it):
   - [ADR-0005](../adr/0005-graphql-as-an-adapter.md): the jam page costs 6 SQL statements,
     above the sheet's 4 (constant in N);
   - [ADR-0006](../adr/0006-pglite-instead-of-docker-postgres.md): PGlite with an own Kysely
     dialect until the Docker phase;
   - [ADR-0008](../adr/0008-own-linear-phase-policy.md): own linear `PhasePolicy` instead of the
     unpublished status-workflow library.
8. **`portfolio.yaml` `draft: true`** — set it to `false` after you review the commercial texts.
