// Permission table evaluated in the application layer, so REST and GraphQL can never diverge
// (L13 sheet §8). Ownership and phase rules live in the aggregates; this table is the role gate.
import { DomainError } from "#domain/shared/domain.ts";
import type { Role, User } from "#domain/identity/user.ts";

export type Action =
  | "jam.create"
  | "jam.transition"
  | "jam.extend"
  | "team.form"
  | "team.join"
  | "team.leave"
  | "submission.put"
  | "rating.cast"
  | "rating.read"
  | "rating.withdraw"
  | "conflict.declare"
  | "webhook.subscribe"
  | "participant.delete";

export const PERMISSIONS: Readonly<Record<Action, readonly Role[]>> = {
  "jam.create": ["organizer"],
  "jam.transition": ["organizer"],
  "jam.extend": ["organizer"],
  "team.form": ["participant"],
  "team.join": ["participant"],
  "team.leave": ["participant"],
  "submission.put": ["participant"],
  "rating.cast": ["participant", "judge"],
  "rating.read": ["organizer", "participant", "judge"],
  "rating.withdraw": ["participant", "judge"],
  "conflict.declare": ["participant", "judge"],
  "webhook.subscribe": ["organizer"],
  "participant.delete": ["participant", "judge"],
};

export function authorize(actor: User, action: Action): void {
  if (!PERMISSIONS[action].includes(actor.role)) {
    throw new DomainError("forbidden", `a ${actor.role} may not ${action.replace(".", " ")}`);
  }
}
