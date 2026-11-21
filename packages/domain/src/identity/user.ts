// Identity: the people of a jam. Authentication is an adapter concern; the domain only knows roles.
import { DomainError, type DomainEvent } from "../shared/domain.ts";

export type Role = "organizer" | "participant" | "judge";

/** CS2: judges are staff or invited guests; the type sets their rating weight. */
export type JudgeType = "staff" | "guest";

export interface User {
  readonly id: string;
  readonly handle: string;
  readonly role: Role;
  /** CS2: the judge type of a judge (default staff); null for other roles. */
  readonly judgeType: JudgeType | null;
  /** CS5, I9: a deleted profile keeps its id and shows a pseudonym instead of the handle. */
  readonly deleted: boolean;
}

const HANDLE = /^[a-z0-9][a-z0-9-]{2,31}$/;

/** CS5: handles with this prefix are reserved for pseudonyms. */
const PSEUDONYM_PREFIX = "deleted-";

/** CS2: a judge type applies only to judges. */
function assertJudgeType(role: Role, judgeType: JudgeType | undefined): void {
  if (judgeType && role !== "judge")
    throw new DomainError("validation-failed", "judgeType applies only to judges", "/judgeType");
}

/**
 * A handle someone may claim: it matches the handle pattern and is no pseudonym (CS5). Checked
 * before any lookup, so a pseudonym held by a deleted profile is never handed out (code review B1).
 */
export function assertClaimableHandle(handle: string): void {
  if (!HANDLE.test(handle)) throw new DomainError("validation-failed", "invalid handle", "/handle");
  if (handle.startsWith(PSEUDONYM_PREFIX))
    throw new DomainError(
      "validation-failed",
      "handles starting with deleted- are reserved for pseudonyms",
      "/handle",
    );
}

export function newUser(id: string, handle: string, role: Role, judgeType?: JudgeType): User {
  assertClaimableHandle(handle);
  assertJudgeType(role, judgeType);
  return {
    id,
    handle,
    role,
    judgeType: role === "judge" ? (judgeType ?? "staff") : null,
    deleted: false,
  };
}

/**
 * A demo identity is stable per (handle, role); a handle belongs to one role. The handle must be
 * claimable whoever holds it, so a pseudonym is refused even when its deleted holder is found.
 */
export function claimHandle(
  handle: string,
  existing: User | null,
  role: Role,
  judgeType?: JudgeType,
): void {
  assertJudgeType(role, judgeType);
  assertClaimableHandle(handle);
  // the detail never echoes the handle: problem bodies can be stored (CS5, security review M2)
  if (existing && existing.role !== role)
    throw new DomainError("handle-taken", `the handle is used by a ${existing.role}`);
}

/** CS2: claiming a judge handle with another type retypes the judge; null when nothing changes. */
export function retype(user: User, judgeType: JudgeType | undefined): User | null {
  if (!judgeType || user.role !== "judge" || user.judgeType === judgeType) return null;
  return { ...user, judgeType };
}

/**
 * CS5, I9: only the user themself deletes their profile (organizers own jams and cannot). The
 * handle becomes `deleted-<first 8 hex of SHA-256(id)>`, which frees the original handle.
 * `idDigest` is the hex SHA-256 of the id (hashing is a port of the application).
 */
export function deleteProfile(
  actor: User,
  target: User,
  idDigest: string,
  now: Temporal.Instant,
): { user: User; event: DomainEvent } {
  if (actor.id !== target.id)
    throw new DomainError("forbidden", "a profile can only be deleted by its owner");
  if (target.role === "organizer")
    throw new DomainError("forbidden", "organizer profiles own jams and cannot be deleted");
  const pseudonym = PSEUDONYM_PREFIX + idDigest.slice(0, 8);
  return {
    user: { ...target, handle: pseudonym, deleted: true },
    event: {
      context: "teams",
      name: "ParticipantDeleted",
      subject: target.id,
      data: { participantId: target.id, pseudonym },
      at: now,
    },
  };
}
