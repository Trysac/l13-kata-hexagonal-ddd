// Layered control — submissions: one per team, versions, lateness (I4) and AI policy (I5).
import { newId, Problem } from "#shared/http.ts";
import { fromDate, iso, toDate } from "#shared/time.ts";
import { coverSvg } from "#shared/cover.ts";
import { submissions, teams, type JamRow, type Tx, type UserRow } from "../repositories.ts";
import { emit, type RequestContext, type Services } from "./context.ts";
import { loadJam, loadJamById, phaseIndex } from "./jam-service.ts";

export interface PutSubmissionInput {
  title: string;
  description?: string;
  buildUrl: string;
  sourceUrl: string;
  aiDeclaration?: { used: boolean; tools: string[]; notes?: string };
}

type SubmissionRow = NonNullable<Awaited<ReturnType<typeof submissions.byId>>>;

export async function submissionView(tx: Tx, s: SubmissionRow, jam: JamRow) {
  const team = await teams.byId(tx, s.team_id);
  return {
    id: s.id,
    jamSlug: jam.slug,
    teamId: s.team_id,
    teamName: team!.name,
    title: s.title,
    description: s.description,
    buildUrl: s.build_url,
    sourceUrl: s.source_url,
    aiDeclaration: {
      used: s.ai_used,
      tools: s.ai_tools,
      ...(s.ai_notes !== null ? { notes: s.ai_notes } : {}),
    },
    version: s.version,
    late: s.late,
    status: jam.phase === "running" ? "open" : "locked",
    coverSvg: coverSvg(s.title),
    createdAt: iso(fromDate(s.created_at)),
    updatedAt: iso(fromDate(s.updated_at)),
  };
}

export async function putSubmission(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  actor: UserRow,
  slug: string,
  teamId: string,
  b: PutSubmissionInput,
) {
  const jam = await loadJam(s, tx, rc, slug);
  const team = await teams.byId(tx, teamId);
  if (!team || team.jam_id !== jam.id) throw new Problem(404, "not-found", "team not found");
  if (!(await teams.members(tx, teamId)).some((m) => m.participant_id === actor.id)) {
    throw new Problem(403, "not-team-member", "only team members may change the submission");
  }
  if (phaseIndex(jam.phase) < phaseIndex("running"))
    throw new Problem(409, "submissions-not-open", `jam is ${jam.phase}`);
  if (phaseIndex(jam.phase) > phaseIndex("running"))
    throw new Problem(409, "submission-locked", "the deadline and the grace period are over");
  const decl = b.aiDeclaration;
  if (jam.ai_policy === "disclosed" && !decl)
    throw new Problem(422, "ai-declaration-required", "this jam requires an AI usage declaration");
  if (jam.ai_policy === "forbidden" && decl && (decl.used || decl.tools.length > 0)) {
    throw new Problem(422, "ai-policy-violation", "this jam forbids the use of AI tools");
  }
  const now = s.clock.now();
  const late = Temporal.Instant.compare(now, fromDate(jam.submission_deadline)) > 0;
  const fields = {
    title: b.title,
    description: b.description ?? "",
    build_url: b.buildUrl,
    source_url: b.sourceUrl,
    ai_used: decl?.used ?? false,
    ai_tools: decl?.tools ?? [],
    ai_notes: decl?.notes ?? null,
    late,
    at: toDate(now),
  };
  const existing = await submissions.byTeam(tx, teamId);
  let id: string;
  let version: number;
  if (existing) {
    id = existing.id;
    version = existing.version + 1;
    await submissions.update(tx, id, { ...fields, version });
  } else {
    id = newId("sub");
    version = 1;
    await submissions.insert(tx, { id, jam_id: jam.id, team_id: teamId, ...fields });
  }
  await submissions.revision(tx, {
    submission_id: id,
    version,
    title: b.title,
    build_url: b.buildUrl,
    late,
    at: toDate(now),
  });
  await emit(
    tx,
    rc,
    "submissions",
    existing ? "SubmissionRevised" : "SubmissionCreated",
    id,
    { submissionId: id, teamId, jamSlug: jam.slug, version, late },
    now,
  );
  const row = await submissions.byId(tx, id);
  return { created: !existing, submission: await submissionView(tx, row!, jam) };
}

export async function getSubmission(s: Services, tx: Tx, rc: RequestContext, id: string) {
  const row = await submissions.byId(tx, id);
  if (!row) throw new Problem(404, "not-found", "submission not found");
  return submissionView(tx, row, await loadJamById(s, tx, rc, row.jam_id));
}

export async function listSubmissions(
  s: Services,
  tx: Tx,
  rc: RequestContext,
  slug: string,
  afterSeq: string | null,
  limit: number,
) {
  const jam = await loadJam(s, tx, rc, slug);
  const rows = await submissions.page(tx, jam.id, afterSeq, limit);
  const page = rows.slice(0, limit);
  const data = [];
  for (const r of page) data.push(await submissionView(tx, r, jam));
  return { data, lastKey: rows.length > limit ? String(page[page.length - 1]!.seq) : null };
}
