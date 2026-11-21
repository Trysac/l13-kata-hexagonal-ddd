// Identity: the people of a jam. Authentication is an adapter concern; the domain only knows roles.
import { DomainError } from "../shared/domain.ts";

export type Role = "organizer" | "participant" | "judge";

export interface User {
  readonly id: string;
  readonly handle: string;
  readonly role: Role;
}

const HANDLE = /^[a-z0-9][a-z0-9-]{2,31}$/;

export function newUser(id: string, handle: string, role: Role): User {
  if (!HANDLE.test(handle)) throw new DomainError("validation-failed", "invalid handle", "/handle");
  return { id, handle, role };
}

/** A demo identity is stable per (handle, role); a handle belongs to one role. */
export function claimHandle(existing: User | null, role: Role): void {
  if (existing && existing.role !== role) {
    throw new DomainError(
      "handle-taken",
      `handle ${existing.handle} is used by a ${existing.role}`,
    );
  }
}
