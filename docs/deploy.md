# Deploy

Only the **static browser demo** is meant to be published. The hexagonal server and the layered
control are local test harnesses (demo tokens for any role, webhook URLs checked only for
`https`; see [`SECURITY.md`](../SECURITY.md)) and are not deployed.

| Target | Where | How | Status |
|---|---|---|---|
| Browser demo (core + memory store + service worker, no server; [ADR-0006](adr/0006-pglite-instead-of-docker-postgres.md)) | Cloudflare Pages, custom domain `kata-hexagonal-ddd.<PORTFOLIO_DOMAIN>` | `make demo`, then upload `apps/browser-demo/dist` with Wrangler (`npx wrangler pages deploy apps/browser-demo/dist --project-name kata-hexagonal-ddd`; not run yet). `dist/_headers` sets the CSP and security headers | `needs-miguel` (domain, Cloudflare token) |
| Release `v1.0.0` with `metrics/kata-metrics.json` | GitHub release of this repository | `git tag v1.0.0` + `gh release create v1.0.0 metrics/kata-metrics.json metrics/kata-metrics.control.json` | at closure |
| Server and control on PostgreSQL 17 | Container image, local Docker Compose only | Docker phase D1 (`odd/tasks/docker-phase.md`) | `needs-miguel` (authorize Docker) |

Wave-2 rule 4: the sheet's "GitHub Pages" is read as Cloudflare Pages on the project subdomain
(protocol §7). One portfolio domain, managed in Cloudflare, bought by Miguel. Until it exists,
configuration uses the `PORTFOLIO_DOMAIN` variable.

A backend deployment (Cloud Run behind Cloudflare, protocol §7) is out of scope for this kata:
the demo shows the same core without a server, which the protocol prefers when it shows the
same thing.

The steps that only Miguel can do are in [`handoff/miguel-checklist.md`](handoff/miguel-checklist.md).
