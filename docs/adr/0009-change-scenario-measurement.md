# ADR-0009: Measure each change scenario from one diff applied to both implementations

- Status: accepted
- Date: 2026-11-21
- Deciders: L13 principal engineer (agent)

## Context and problem statement

R2-comun §3.3 and §7 ask, per change scenario, for files and lines touched, tests broken,
contexts touched and CI minutes, from the `change/csN` diff. Here both implementations live in
one repository, and the protocol forbids pull requests (§2.1): branches are merged to `main`
after `make ci`.

## Decision drivers

- One business change, one diff, so both sides answer the same issue.
- Shared platform changes must not be charged to either side (ADR-0007).
- Writer effort must be measurable per scenario.

## Considered options

1. Separate branches per implementation.
2. One branch `change/csN` with both implementations, split by path when measured.

## Decision

Option 2. `scripts/cs-measure.ts` reads `git diff --numstat base...head` and splits the files:
control = `apps/control-layered`; hexagonal = `packages/domain`, `packages/application`,
`adapters`, `apps/server`; `packages/shared` and tooling apart; tests apart and owned by the
implementation they exercise. Contexts come from the domain folder (hexagonal) or the service
name (control). Tests broken before the fix are counted by the writer when the change first
compiles. One writer subagent per scenario applied the hexagonal side first, then the control;
its tokens, tool calls and minutes are recorded in each file's `notes` and in the devlog.

## Consequences

- Good: the five files `metrics/cs/cs1.json`…`cs5.json` are produced by one script with one rule;
  `scripts/kata-metrics.ts` only reads them.
- Bad: the writer's tokens cover both implementations, so the factory cost cannot be split by
  architecture; the order (hexagonal first) may favour the control, which was written with the
  problem already solved once. Recorded as a bias, not corrected.
- Bad: "tests broken" is self-reported by the writer, not re-derived by a script.
- The control's notifications context was first mis-mapped and fixed in `fix/cs-measure-contexts`
  before CS4.

## Validation

`node scripts/cs-measure.ts --cs CSn --base <merge-base> --head <commit>` reproduces each file.
