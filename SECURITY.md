# Security policy

## Scope

This repository contains two implementations of the KataJam contract (a hexagonal kata and a
layered control) and a browser demo. Nothing is deployed as a service: both servers are local
test harnesses bound to `127.0.0.1`. There are no secrets in the repository and no real data;
the seed is synthetic (`@example.test`).

## Reporting

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security
advisories) on this repository. Do not open a public issue for a vulnerability.

## Controls in `make ci`

gitleaks (secrets), `pnpm audit` and OSV-Scanner (dependencies), Semgrep (`p/typescript`,
`p/nodejs`), JSON Schema validation of every request body, signed opaque cursors, a 256 KiB body
limit, JSON-only bodies, authorization in the application layer with one permission table for
REST and GraphQL, GraphQL depth (6) and cost (1,000) limits with introspection off outside test
mode, and dependency rules that keep the core free of infrastructure.

## Known limits (read before deploying anything)

- **Demo tokens are test-only.** `POST /api/v1/auth/demo-token` issues an ES256 token for any
  role and re-issues one for an existing handle with the same role; it is enabled whether or not
  `KATAJAM_TEST_MODE` is set, as the spec requires. The key pair is generated in memory at
  start-up and on each test reset, never stored. A public deployment must disable the endpoint or
  put it behind a real identity provider.
- **Webhook URLs (CS3) are only checked for `https`.** There is no block on private, loopback or
  link-local addresses and no DNS-rebinding protection, so a deployed version would be open to
  server-side request forgery. Advisory for any deployment: resolve and reject private ranges,
  pin the resolved address for the request, and send through an egress proxy.
- **Webhook secrets are stored in plain text** in the `webhooks` table (and in memory), because
  HMAC signing needs the raw secret on every delivery. The secret (given by the caller or
  generated) is returned only in the creation response.
  A deployment should encrypt the column with a key held outside the database.
- **Webhook deliveries** retry 500 ms, 1 s, 2 s (4 attempts) and are then dropped, with a 5 s
  timeout per attempt; there is no dead-letter store (ADR-0004).
- **CS5 participant deletion (I9)** pseudonymizes the profile (`deleted-<8 hex>` derived from a
  SHA-256 of the id), removes the participant from teams of open jams, keeps the ratings
  anonymous, leaves published results unchanged, revokes the participant's tokens (an
  authenticated call with an old token answers 401), and rewrites the stored idempotent
  responses that contained the handle, including JWT payloads; entries that hand out a token for
  the deleted user are forgotten (devlog E112). Known limits:
  - the pseudonym is deterministic from the participant id, so anyone who knows the id can link
    it: this is pseudonymization, not anonymization;
  - PGlite (and PostgreSQL) keep dead tuples with the old values until `VACUUM`; a deployment
    must vacuum the affected tables after an erasure and treat backups separately;
  - webhook payloads already delivered cannot be recalled (they carry ids, not handles);
  - deletion refreshes only the jams the user belonged to.
- **Single connection.** PGlite serializes all queries; no concurrency guarantee measured here
  applies to PostgreSQL until the Docker phase.
