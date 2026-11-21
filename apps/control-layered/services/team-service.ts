// Layered control — teams and membership (I3), participant deletion (CS5, I9).
import { createHash } from "node:crypto";
import { newId, Problem } from "#shared/http.ts";
import { fromDate, iso, toDate } from "#shared/time.ts";
import {
  idempotencyKeys,
  teams,
  users,
  type JamRow,
  type Tx,
  type UserRow,
} from "../repositories.ts";
import { emit, type RequestContext, type Services } from "./context.ts";
import { loadJam, loadJamById } from "./jam-service.ts";

export async function teamView(tx: Tx, teamId: string) {
  const t = await teams.byId(tx, teamId);
  if (!t) throw new Problem(404, "not-found", "team not found");
  const jam = await tx
    .selectFrom("jams")
    .select("slug")
    .where("id", "=", t.jam_id)
    .executeTakeFirstOrThrow();
  return {
    id: t.id,
    jamSlug: jam.slug,
    name: t.name,
    captainId: t.captain_id,
    members: (await teams.members(tx, t.id)).map((m) => ({
      participantId: m.participant_id,
      handle: m.handle,
      joinedAt: iso(fromDate(m.joined_at)),
    })),
    createdAt: iso(fromDate(t.created_at)),
  };
}

function assertTeamsOpen(jam: JamRow) {
  if (jam.phase !== "registration" && jam.phase !== "running") {
    throw new Problem(409, "team-registration-closed", `jam is ${jam.phase}`);
  }
}

async function join(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  jam: JamRow,
  teamId: string,
  participantId: string,
) {
  const now = s.clock.now();
  await teams.join(tx, teamId, jam.id, participantId, toDate(now));
  await emit(
    tx,
    rc,
    "teams",
    "MemberJoined",
    teamId,
    { teamId, jamSlug: jam.slug, participantId },
    now,
  );
}

export async function createTeam(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  slug: string,
  name: string,
) {
  const jam = await loadJam(s, tx, rc, slug);
  if (actor.role !== "participant")
    throw new Problem(403, "forbidden", "only participants form teams");
  assertTeamsOpen(jam);
  if (await teams.activeTeamOf(tx, jam.id, actor.id)) {
    throw new Problem(
      409,
      "already-in-team",
      "the participant already belongs to a team in this jam",
    );
  }
  if (await teams.nameTaken(tx, jam.id, name))
    throw new Problem(409, "team-name-taken", `team name ${name} is taken`);
  const now = s.clock.now();
  const id = newId("team");
  await teams.insert(tx, {
    id,
    jam_id: jam.id,
    name,
    captain_id: actor.id,
    created_at: toDate(now),
  });
  await emit(
    tx,
    rc,
    "teams",
    "TeamFormed",
    id,
    { teamId: id, jamSlug: jam.slug, name, captainId: actor.id },
    now,
  );
  await join(s, tx, rc, jam, id, actor.id);
  return teamView(tx, id);
}

export async function addMember(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  teamId: string,
  participantId: string,
) {
  const team = await teams.byId(tx, teamId);
  if (!team) throw new Problem(404, "not-found", "team not found");
  const jam = await loadJamById(s, tx, rc, team.jam_id);
  if (actor.id !== participantId && actor.id !== team.captain_id) {
    throw new Problem(403, "forbidden", "only the participant or the captain may add a member");
  }
  const target = await users.byId(tx, participantId);
  if (!target) throw new Problem(404, "not-found", "participant not found");
  if (target.role !== "participant")
    throw new Problem(403, "forbidden", "only participants can be team members");
  assertTeamsOpen(jam);
  if (await teams.activeTeamOf(tx, jam.id, participantId)) {
    throw new Problem(
      409,
      "already-in-team",
      "the participant already belongs to a team in this jam",
    );
  }
  if ((await teams.members(tx, teamId)).length >= jam.max_team_size) {
    throw new Problem(409, "team-full", `the team has ${jam.max_team_size} members`);
  }
  await join(s, tx, rc, jam, teamId, participantId);
  if (!team.captain_id) await teams.setCaptain(tx, teamId, participantId);
  return teamView(tx, teamId);
}

export async function removeMember(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  teamId: string,
  participantId: string,
) {
  const team = await teams.byId(tx, teamId);
  if (!team) throw new Problem(404, "not-found", "team not found");
  const jam = await loadJamById(s, tx, rc, team.jam_id);
  if (actor.id !== participantId && actor.id !== team.captain_id) {
    throw new Problem(403, "forbidden", "only the member or the captain may remove a member");
  }
  const members = await teams.members(tx, teamId);
  if (!members.some((m) => m.participant_id === participantId))
    throw new Problem(404, "not-found", "member not found");
  assertTeamsOpen(jam);
  await teams.leave(tx, teamId, participantId);
  if (team.captain_id === participantId) {
    await teams.setCaptain(
      tx,
      teamId,
      members.find((m) => m.participant_id !== participantId)?.participant_id ?? null,
    );
  }
  await emit(
    tx,
    rc,
    "teams",
    "MemberLeft",
    teamId,
    { teamId, jamSlug: jam.slug, participantId },
    s.clock.now(),
  );
}

/**
 * CS5, I9: only the user themself, never an organizer (they own jams). Memberships in jams still
 * open for teams are erased (MemberLeft); in later phases they stay and show the pseudonym.
 * Ratings stay (anonymous) and published results are never touched.
 */
export async function deleteParticipant(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  participantId: string,
) {
  const target = await users.byId(tx, participantId);
  if (!target || target.deleted) throw new Problem(404, "not-found", "participant not found");
  if (actor.id !== participantId)
    throw new Problem(403, "forbidden", "a profile can only be deleted by its owner");
  if (actor.role === "organizer")
    throw new Problem(403, "forbidden", "organizer profiles own jams and cannot be deleted");
  const now = s.clock.now();
  for (const team of await teams.ofParticipant(tx, participantId)) {
    const jam = await loadJamById(s, tx, rc, team.jam_id);
    if (jam.phase !== "registration" && jam.phase !== "running") continue;
    const members = await teams.members(tx, team.id);
    await teams.eraseMemberships(tx, team.id, participantId);
    if (!members.some((m) => m.participant_id === participantId)) continue;
    if (team.captain_id === participantId) {
      await teams.setCaptain(
        tx,
        team.id,
        members.find((m) => m.participant_id !== participantId)?.participant_id ?? null,
      );
    }
    await emit(
      tx,
      rc,
      "teams",
      "MemberLeft",
      team.id,
      { teamId: team.id, jamSlug: jam.slug, participantId },
      now,
    );
  }
  const pseudonym =
    "deleted-" + createHash("sha256").update(participantId).digest("hex").slice(0, 8);
  await users.pseudonymize(tx, participantId, pseudonym);
  // stored idempotent responses are a cache too (I9), rewritten in the same transaction
  await idempotencyKeys.pseudonymize(tx, participantId, pseudonym);
  await emit(
    tx,
    rc,
    "teams",
    "ParticipantDeleted",
    participantId,
    { participantId, pseudonym },
    now,
  );
}
