// Team aggregate (I3). "One team per participant and jam" spans aggregates: the application checks
// it through the repository before calling `join`.
import { AggregateRoot, DomainError } from "../shared/domain.ts";
import type { Jam } from "../jams/jam.ts";
import type { User } from "../identity/user.ts";

export interface Membership {
  readonly participantId: string;
  readonly joinedAt: Temporal.Instant;
}

export interface TeamState {
  id: string;
  jamId: string;
  jamSlug: string;
  name: string;
  captainId: string | null;
  members: Membership[];
  /** Everyone who was ever a member, also after leaving (I6 self-rating rule). */
  everMembers: Set<string>;
  createdAt: Temporal.Instant;
  version: number;
}

export class Team extends AggregateRoot {
  private readonly s: TeamState;

  private constructor(state: TeamState) {
    super(state.version);
    this.s = state;
  }

  static rehydrate(state: TeamState): Team {
    return new Team(state);
  }

  static form(id: string, jam: Jam, captain: User, name: string, now: Temporal.Instant): Team {
    jam.assertTeamsOpen();
    if (captain.role !== "participant")
      throw new DomainError("forbidden", "only participants form teams");
    const team = new Team({
      id,
      jamId: jam.id,
      jamSlug: jam.slug,
      name,
      captainId: captain.id,
      members: [],
      everMembers: new Set(),
      createdAt: now,
      version: 0,
    });
    team.record({
      context: "teams",
      name: "TeamFormed",
      subject: id,
      data: { teamId: id, jamSlug: jam.slug, name, captainId: captain.id },
      at: now,
    });
    team.addMember(captain.id, now);
    return team;
  }

  get state(): Readonly<TeamState> {
    return this.s;
  }
  get id() {
    return this.s.id;
  }

  isMember(participantId: string): boolean {
    return this.s.members.some((m) => m.participantId === participantId);
  }

  wasEverMember(participantId: string): boolean {
    return this.s.everMembers.has(participantId);
  }

  /** Only the participant themself or the captain may add a participant to the team. */
  assertMayAdd(actorId: string, participantId: string): void {
    if (actorId !== participantId && actorId !== this.s.captainId)
      throw new DomainError("forbidden", "only the participant or the captain may add a member");
  }

  /** The participant themself or the captain adds a participant to the team. */
  join(jam: Jam, actor: User, participant: User, now: Temporal.Instant): void {
    this.assertMayAdd(actor.id, participant.id);
    if (participant.role !== "participant")
      throw new DomainError("forbidden", "only participants can be team members");
    jam.assertTeamsOpen();
    if (this.s.members.length >= jam.state.maxTeamSize)
      throw new DomainError("team-full", `the team has ${jam.state.maxTeamSize} members`);
    this.addMember(participant.id, now);
    if (!this.s.captainId) this.s.captainId = participant.id;
  }

  /** The member themself or the captain removes a member; the earliest remaining member becomes captain. */
  leave(jam: Jam, actor: User, participantId: string, now: Temporal.Instant): void {
    if (actor.id !== participantId && actor.id !== this.s.captainId) {
      throw new DomainError("forbidden", "only the member or the captain may remove a member");
    }
    if (!this.isMember(participantId)) throw new DomainError("not-found", "member not found");
    jam.assertTeamsOpen();
    this.removeMember(participantId, now);
  }

  /**
   * CS5, I9: a deleted participant leaves the teams of jams still open for teams (registration or
   * running) and is forgotten there; in later phases the membership stays and shows the pseudonym.
   */
  forgetDeleted(jam: Jam, participantId: string, now: Temporal.Instant): void {
    if (jam.phase !== "registration" && jam.phase !== "running") return;
    if (this.isMember(participantId)) this.removeMember(participantId, now);
    this.s.everMembers.delete(participantId);
  }

  private removeMember(participantId: string, now: Temporal.Instant): void {
    this.s.members = this.s.members.filter((m) => m.participantId !== participantId);
    if (this.s.captainId === participantId)
      this.s.captainId = this.s.members[0]?.participantId ?? null;
    this.record({
      context: "teams",
      name: "MemberLeft",
      subject: this.s.id,
      data: { teamId: this.s.id, jamSlug: this.s.jamSlug, participantId },
      at: now,
    });
  }

  private addMember(participantId: string, now: Temporal.Instant): void {
    this.s.members.push({ participantId, joinedAt: now });
    this.s.everMembers.add(participantId);
    this.record({
      context: "teams",
      name: "MemberJoined",
      subject: this.s.id,
      data: { teamId: this.s.id, jamSlug: this.s.jamSlug, participantId },
      at: now,
    });
  }
}
