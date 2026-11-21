# Miguel checklist — l13-kata-hexagonal-ddd

Everything that does not depend on you is done and verified with `make ci`. These are the only
open items, in the order that unblocks the most.

## Visibility and identity

The repositories stay **private** (owner rule of 2026-11-21). The wave-2 rule that a repository
goes public at closure is superseded by that rule; nothing below is due until you decide to change
the visibility.

0. **Two author identities in the git history** (architecture review M7). On 2026-11-21 the
   history holds 41 commits: the earlier 28 (from the first commit through `027abc8`) carry an
   institutional address, and the later 13 (from `3949fcf` on) carry the personal identity now
   configured for this repository (`git log --format='%ae' | sort | uniq -c`). As you decided,
   the history is rewritten **at the end of the programme**, not now.
   - When you do it: one mailmap that maps **both** identities to the address you choose (for
     example your GitHub noreply address), then rewrite and force-push.
     ```bash
     git -C l13-kata-hexagonal-ddd filter-repo --mailmap <mailmap-file>
     git -C l13-kata-hexagonal-ddd push --force --tags origin main
     ```
   - Verify: `git log --format='%ae' | sort -u` shows only the address you chose.
0a. **Owner name and organization in file contents** (security review n1). Your first name and
   the organization appear in file contents (`CLAUDE.md`, `STATE.md`, the READMEs, this
   checklist, ADRs, `odd/`, `devlog/`); there are no e-mail addresses, absolute paths or secrets
   in contents or history. Decide before any visibility change whether they stay.
0b. **Visibility change** (only after 0 and 0a, when you decide):
   ```bash
   gh repo edit Trysac/l13-kata-hexagonal-ddd --visibility public --accept-visibility-change-consequences
   ```
   Then set `visibility: public` and `links.repo` again in `portfolio.yaml` (a private entry may
   not carry a repository link).

## Keys and accounts

1. **Portfolio domain in Cloudflare** (shared by every project; buy it once).
   - Why: the demo lives at `kata-hexagonal-ddd.<PORTFOLIO_DOMAIN>` (protocol §7; the sheet's
     GitHub Pages is read as Cloudflare Pages, wave-2 rule 4).
2. **Cloudflare API token and account id for Pages** (scope: *Cloudflare Pages — Edit*).
   - Set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the shell, never in a file.

## Deploy

3. **First deploy of the browser demo** (after 1 and 2), with the command in
   [`docs/deploy.md`](../deploy.md); then add the custom domain in the Pages project.
   - Verify: open `https://kata-hexagonal-ddd.<PORTFOLIO_DOMAIN>/` and load the seed; the
     response headers carry the CSP from `apps/browser-demo/public/_headers`.
4. **Set the repository Website field** once the demo is live, put the link in both READMEs
   and record the demo GIF there (the desktop app browser cannot register service workers, so the
   GIF needs a normal browser window; devlog E114).
   ```bash
   gh repo edit Trysac/l13-kata-hexagonal-ddd --homepage https://kata-hexagonal-ddd.<PORTFOLIO_DOMAIN>
   ```
5. **Authorize Docker for this project** (RAM estimate 1 GB) to run
   [`odd/tasks/docker-phase.md`](../../odd/tasks/docker-phase.md): both implementations on
   PostgreSQL 17 (D1), the port contract suite on Testcontainers (D2), Mailpit and Jaeger (D3),
   `judging-rush` 200 VU × 5 min × 5 runs (D4). D4 fills `/runtime`, `/r2/load` and
   `/conformance/raceInvariantsExact` in `metrics/kata-metrics.json`. The rate limiter, SBOM and
   Dependabot listed as known limits in [`SECURITY.md`](../../SECURITY.md) belong to that phase.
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
     dialect until the Docker phase, and the browser demo on the memory store (PGlite fits the
     4 MB budget with brotli; it stays out because of the seed replay and an unproven start-up in
     a service worker);
   - [ADR-0008](../adr/0008-own-linear-phase-policy.md): own linear `PhasePolicy` instead of the
     unpublished status-workflow library;
   - [ADR-0010](../adr/0010-framework-versions.md): framework majors newer than the sheets.
8. **`portfolio.yaml` `draft: true`** — set it to `false` after you review the commercial texts.
