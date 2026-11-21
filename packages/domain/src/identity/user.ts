// Identity: the people of a jam. Authentication is an adapter concern; the domain only knows roles.
import { DomainError } from "../shared/domain.ts";

export type Role = "organizer" | "participant" | "judge";

/** CS2: judges are staff or invited guests; the type sets their rating weight. */
export type JudgeType = "staff" | "guest";

export interface User {
  readonly id: string;
  readonly handle: string;
  readonly role: Role;
  /** CS2: the judge type of a judge (default staff); null for other roles. */
  readonly judgeType: JudgeType | null;
}

const HANDLE = /^[a-z0-9][a-z0-9-]{2,31}$/;

/** CS2: a judge type applies only to judges. */
function assertJudgeType(role: Role, judgeType: JudgeType | undefined): void {
  if (judgeType && role !== "judge")
    throw new DomainError("validation-failed", "judgeType applies only to judges", "/judgeType");
}

export function newUser(id: string, handle: string, role: Role, judgeType?: JudgeType): User {
  if (!HANDLE.test(handle)) throw new DomainError("validation-failed", "invalid handle", "/handle");
  assertJudgeType(role, judgeType);
  return { id, handle, role, judgeType: role === "judge" ? (judgeType ?? "staff") : null };
}

/** A demo identity is stable per (handle, role); a handle belongs to one role. */
export function claimHandle(existing: User | null, role: Role, judgeType?: JudgeType): void {
  assertJudgeType(role, judgeType);
  if (existing && existing.role !== role) {
    throw new DomainError(
      "handle-taken",
      `handle ${existing.handle} is used by a ${existing.role}`,
    );
  }
}

/** CS2: claiming a judge handle with another type retypes the judge; null when nothing changes. */
export function retype(user: User, judgeType: JudgeType | undefined): User | null {
  if (!judgeType || user.role !== "judge" || user.judgeType === judgeType) return null;
  return { ...user, judgeType };
}
