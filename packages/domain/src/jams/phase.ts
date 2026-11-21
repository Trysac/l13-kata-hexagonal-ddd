// Phases of a jam (I1) and the policy that decides transitions. The sheet asks for the phase
// machine behind a `PhasePolicy` port; the factory's status-workflow library is not published, so
// the domain ships its own linear policy (ADR-0008).
import { DomainError } from "../shared/domain.ts";

export const PHASES = [
  "draft",
  "registration",
  "running",
  "submissions_closed",
  "judging",
  "results",
  "archived",
] as const;
export type Phase = (typeof PHASES)[number];

export const phaseIndex = (p: Phase) => PHASES.indexOf(p);
export const isPhase = (p: string): p is Phase => (PHASES as readonly string[]).includes(p);
export const before = (a: Phase, b: Phase) => phaseIndex(a) < phaseIndex(b);

export interface PhasePolicy {
  /** The only phase a manual transition may go to, or null when the jam is finished. */
  next(current: Phase): Phase | null;
  assertManualTransition(current: Phase, to: Phase): void;
}

export const linearPhasePolicy: PhasePolicy = {
  next(current) {
    return PHASES[phaseIndex(current) + 1] ?? null;
  },
  assertManualTransition(current, to) {
    const next = this.next(current);
    if (to !== next) {
      throw new DomainError(
        "invalid-phase-transition",
        `jam is ${current}; the next phase is ${next ?? "none"}`,
      );
    }
  },
};
