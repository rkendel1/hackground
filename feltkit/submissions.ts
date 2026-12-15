import { fail, s } from "@feltdb/feltkit";
import type { MutationCtx } from "@feltdb/feltkit";
import {
  app, events, projects, submissions, submissionVersions, submissionArtifacts, teams, challenges, projectContent, blobs,
  challengeDocuments, winners,
} from "./app.js";
import { me, viewEvent, requireOrganizer, requireStaff, requireTeamMember, requireTeamLeader, submissionView, activeMembers, eventAccess, type Ctx } from "./_access.js";
import { clean, cleanList, defined, notify, record, safeUrl, sha256Hex, storeBlob } from "./_util.js";
import { namesOf } from "./_people.js";
import { submissionClosedReason } from "../shared/lifecycle.js";

const MAX_ARTIFACTS = 20;

/** Content as the client sends it: every field optional (autosave sends what changed). */
const contentArgs = {
  name: s.optional(s.string({ maxLength: 120 })),
  tagline: s.optional(s.string({ maxLength: 200 })),
  description: s.optional(s.string({ maxLength: 20000 })),
  problem: s.optional(s.string({ maxLength: 8000 })),
  solution: s.optional(s.string({ maxLength: 8000 })),
  innovation: s.optional(s.string({ maxLength: 8000 })),
  technologies: s.optional(s.array(s.string({ maxLength: 40 }))),
  challengeId: s.optional(s.string()),
  repositoryUrl: s.optional(s.string({ maxLength: 500 })),
  demoUrl: s.optional(s.string({ maxLength: 500 })),
  videoUrl: s.optional(s.string({ maxLength: 500 })),
};
void projectContent;

type EventRec = { id: string; status: Parameters<typeof submissionClosedReason>[0]["status"]; submissionDeadline: number; name: string; minTeamSize: number; allowRevisions: boolean };

/** Why the working copy cannot change now (null: it can). Drafting may start as soon as the event is published. */
function editClosedReason(event: EventRec, sub: { status: string; revisionDeadline?: number } | null): string | null {
  if (event.status === "published" && Date.now() < event.submissionDeadline) return null;
  return submissionClosedReason(event, sub, Date.now());
}

async function teamContext(ctx: MutationCtx, teamId: string) {
  const r = await requireTeamMember(ctx, teamId);
  if (r.team.status !== "active") fail("FAILED_PRECONDITION", "This team has disbanded.");
  const event = (await ctx.db.get(events, r.team.eventId))! as unknown as EventRec & Record<string, unknown>;
  const [project] = await ctx.db.find(projects, { teamId }, { limit: 1 });
  const [sub] = await ctx.db.find(submissions, { teamId }, { limit: 1 });
  return { ...r, event, project: project ?? null, sub: sub ?? null };
}

/** The working copy and the submission record, created on the first save. */
async function ensureProject(ctx: MutationCtx, c: Awaited<ReturnType<typeof teamContext>>) {
  if (c.project && c.sub) return { project: c.project, sub: c.sub };
  const now = Date.now();
  const projectId = c.project?.id ?? (await ctx.db.insert(projects, {
    eventId: c.team.eventId, teamId: c.team.id, name: c.team.name, tagline: "", description: "", problem: "", solution: "", innovation: "", technologies: [],
    ...(c.team.challengeId ? { challengeId: c.team.challengeId } : {}), updatedAt: now, updatedBy: c.userId, createdAt: now,
  }));
  const subId = c.sub?.id ?? (await ctx.db.insert(submissions, { eventId: c.team.eventId, teamId: c.team.id, projectId, status: "draft", versionCount: 0, visibility: "public", createdAt: now, updatedAt: now }));
  return { project: (await ctx.db.get(projects, projectId))!, sub: (await ctx.db.get(submissions, subId))! };
}

async function contentPatch(ctx: MutationCtx, eventId: string, a: Record<string, unknown> & Partial<Record<keyof typeof contentArgs, unknown>>) {
  if (a.challengeId) {
    const ch = await ctx.db.get(challenges, a.challengeId as string);
    if (!ch || ch.eventId !== eventId || ch.status !== "published") fail("NOT_FOUND", "No such challenge in this event.");
  }
  const str = (k: string) => (a[k] === undefined ? undefined : String(a[k]).trim());
  return defined({
    name: str("name"), tagline: str("tagline"), description: str("description"), problem: str("problem"), solution: str("solution"), innovation: str("innovation"),
    technologies: a.technologies ? cleanList(a.technologies as string[], 20) : undefined,
    challengeId: a.challengeId === "" ? undefined : (a.challengeId as string | undefined),
    repositoryUrl: a.repositoryUrl === undefined ? undefined : safeUrl(a.repositoryUrl as string, "Repository"),
    demoUrl: a.demoUrl === undefined ? undefined : safeUrl(a.demoUrl as string, "Demo"),
    videoUrl: a.videoUrl === undefined ? undefined : safeUrl(a.videoUrl as string, "Video"),
  });
}

/** Autosave: change the working copy. No version is written. */
export const saveDraft = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string(), ...contentArgs },
  quota: { per: "principal", limit: 240, windowMs: 60_000 },
  handler: async (ctx, { teamId, ...a }) => {
    const c = await teamContext(ctx, teamId);
    const closed = editClosedReason(c.event, c.sub);
    if (closed) fail("FAILED_PRECONDITION", closed);
    const { project } = await ensureProject(ctx, c);
    const patch = await contentPatch(ctx, c.team.eventId, a);
    // Clearing an optional URL: an empty string means "remove".
    for (const k of ["repositoryUrl", "demoUrl", "videoUrl", "challengeId"] as const) if (a[k] === "") (patch as Record<string, unknown>)[k] = undefined;
    const now = Date.now();
    await ctx.db.patch(projects, project.id, { ...patch, updatedAt: now, updatedBy: c.userId });
    return { savedAt: now };
  },
});

async function snapshot(ctx: MutationCtx, c: Awaited<ReturnType<typeof teamContext>>, kind: "checkpoint" | "final") {
  const { project, sub } = await ensureProject(ctx, c);
  const artifacts = (await ctx.db.find(submissionArtifacts, { projectId: project.id })).filter((x) => !x.removedAt);
  const members = await activeMembers(ctx, c.team.id);
  const content = {
    name: project.name, tagline: project.tagline, description: project.description, problem: project.problem, solution: project.solution,
    innovation: project.innovation, technologies: project.technologies,
    ...defined({ challengeId: project.challengeId, repositoryUrl: project.repositoryUrl, demoUrl: project.demoUrl, videoUrl: project.videoUrl }),
  };
  const artifactIds = artifacts.map((x) => x.id).sort();
  const memberIds = members.map((m) => m.userId).sort();
  const digest = await sha256Hex(JSON.stringify({ content, artifacts: artifacts.map((x) => [x.id, x.blobId]).sort(), memberIds }));
  const number = sub.versionCount + 1;
  const now = Date.now();
  const versionId = await ctx.db.insert(submissionVersions, {
    submissionId: sub.id, eventId: c.team.eventId, teamId: c.team.id, number, kind, ...content, artifactIds, memberIds, createdBy: c.userId, createdAt: now, digest,
  });
  await ctx.db.patch(submissions, sub.id, { versionCount: number, updatedAt: now });
  return { versionId, number, digest, sub, project, now };
}

/** A named point in the project's history (not a submission). */
export const checkpoint = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string() },
  handler: async (ctx, { teamId }) => {
    const c = await teamContext(ctx, teamId);
    const closed = editClosedReason(c.event, c.sub);
    if (closed) fail("FAILED_PRECONDITION", closed);
    const v = await snapshot(ctx, c, "checkpoint");
    return { versionId: v.versionId, number: v.number };
  },
});

/**
 * The final submission: an immutable snapshot of the working copy, its artifacts and the team, with a timestamp and a
 * digest. Refused after the deadline (or a revision's own deadline). Submitting again before the deadline replaces
 * which version judges see; every earlier version is kept.
 */
export const submit = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string() },
  handler: async (ctx, { teamId }) => {
    const c = await teamContext(ctx, teamId);
    const closed = submissionClosedReason(c.event, c.sub, Date.now());
    if (closed) fail("FAILED_PRECONDITION", closed);
    if (c.members.length < c.event.minTeamSize) fail("FAILED_PRECONDITION", `Teams need at least ${c.event.minTeamSize} members to submit (this one has ${c.members.length}).`);
    const { project } = await ensureProject(ctx, c);
    const missing = (["name", "tagline", "description"] as const).filter((k) => !project[k]?.trim());
    if (missing.length) fail("FAILED_PRECONDITION", `Fill in the project's ${missing.join(", ")} before submitting.`);
    const v = await snapshot(ctx, c, "final");
    await ctx.db.patch(submissions, v.sub.id, {
      status: "submitted", finalVersionId: v.versionId, lastSubmittedAt: v.now, ...(v.sub.firstSubmittedAt ? {} : { firstSubmittedAt: v.now }),
      revisionNote: undefined, revisionDeadline: undefined, revisionRequestedBy: undefined, updatedAt: v.now,
    });
    await record(ctx, c.team.eventId, "submission.submitted", { teamId, submissionId: v.sub.id, versionId: v.versionId, number: v.number, digest: v.digest });
    notify(ctx, c.members.map((m) => m.userId), { type: "submission.confirmed", title: `${project.name} is submitted to ${c.event.name} (version ${v.number})`, body: `Received ${new Date(v.now).toISOString()}. Reference ${v.digest.slice(0, 12)}.`, data: { teamId, versionId: v.versionId }, key: `submitted:${v.versionId}` });
    return { versionId: v.versionId, number: v.number, submittedAt: v.now, digest: v.digest };
  },
});

/** An organizer asks a team to revise a submitted project, by a deadline of its own (events that allow it). */
export const requestRevision = app.mutation({
  access: "hackground.use",
  args: { submissionId: s.string(), note: s.string({ minLength: 3, maxLength: 2000 }), deadline: s.number() },
  handler: async (ctx, { submissionId, note, deadline }) => {
    const sub = await ctx.db.get(submissions, submissionId);
    if (!sub) fail("NOT_FOUND", "No such submission.");
    const { event } = await requireOrganizer(ctx, sub.eventId);
    if (!event.allowRevisions) fail("FAILED_PRECONDITION", "This event does not allow revisions. Turn them on in settings first.");
    if (sub.status !== "submitted") fail("FAILED_PRECONDITION", "Only a submitted project can be sent back for revision.");
    if (event.status === "judging" || event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Judging has started; revisions are closed.");
    if (deadline <= Date.now()) fail("INVALID_ARGUMENT", "The revision deadline must be in the future.");
    await ctx.db.patch(submissions, submissionId, { status: "revision_requested", revisionNote: note.trim(), revisionDeadline: deadline, revisionRequestedBy: me(ctx), updatedAt: Date.now() });
    await record(ctx, sub.eventId, "submission.revision_requested", { submissionId, teamId: sub.teamId, deadline });
    const members = await activeMembers(ctx, sub.teamId);
    notify(ctx, members.map((m) => m.userId), { type: "submission.revision", title: `The organizers asked for a revision of your project`, body: note.trim(), data: { teamId: sub.teamId }, key: `revision:${submissionId}:${deadline}` });
  },
});

export const setVisibility = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string(), visibility: s.enum(["public", "private"]) },
  handler: async (ctx, { teamId, visibility }) => {
    await requireTeamLeader(ctx, teamId);
    const [sub] = await ctx.db.find(submissions, { teamId }, { limit: 1 });
    if (!sub) fail("FAILED_PRECONDITION", "Start your project first.");
    await ctx.db.patch(submissions, sub.id, { visibility, updatedAt: Date.now() });
  },
});

// ---------------------------------------------------------------- artifacts

export const addArtifact = app.mutation({
  access: "hackground.use",
  args: {
    teamId: s.string(),
    kind: s.enum(["screenshot", "image", "document", "deck", "source", "other"]),
    name: s.string({ minLength: 1, maxLength: 200 }),
    contentType: s.string({ maxLength: 120 }),
    dataBase64: s.string(),
  },
  quota: { per: "principal", limit: 30, windowMs: 60_000 },
  handler: async (ctx, { teamId, kind, name, contentType, dataBase64 }) => {
    const c = await teamContext(ctx, teamId);
    const closed = editClosedReason(c.event, c.sub);
    if (closed) fail("FAILED_PRECONDITION", closed);
    const { project } = await ensureProject(ctx, c);
    if ((await ctx.db.find(submissionArtifacts, { projectId: project.id })).filter((x) => !x.removedAt).length >= MAX_ARTIFACTS) fail("FAILED_PRECONDITION", `A project can have at most ${MAX_ARTIFACTS} files.`);
    const blob = await storeBlob(ctx, { purpose: "artifact", scope: `team:${teamId}`, name, contentType, dataBase64, imageOnly: kind === "screenshot" || kind === "image" });
    const id = await ctx.db.insert(submissionArtifacts, { eventId: c.team.eventId, teamId, projectId: project.id, blobId: blob.id, kind, name: name.trim(), contentType, size: blob.size, uploadedBy: c.userId, createdAt: Date.now() });
    await record(ctx, c.team.eventId, "artifact.added", { teamId, artifactId: id, name, sha256: blob.sha256 });
    return id;
  },
});

export const removeArtifact = app.mutation({
  access: "hackground.use",
  args: { artifactId: s.string() },
  handler: async (ctx, { artifactId }) => {
    const art = await ctx.db.get(submissionArtifacts, artifactId);
    if (!art || art.removedAt) fail("NOT_FOUND", "No such file.");
    const c = await teamContext(ctx, art.teamId);
    const closed = editClosedReason(c.event, c.sub);
    if (closed) fail("FAILED_PRECONDITION", closed);
    // Kept (not deleted): a submitted version may include it.
    await ctx.db.patch(submissionArtifacts, artifactId, { removedAt: Date.now() });
  },
});

// ---------------------------------------------------------------- reading

/** The team's project workspace: working copy, submission state, files, history. Members only. */
export const workspace = app.query({
  access: "hackground.use",
  args: { teamId: s.string() },
  handler: async (ctx, { teamId }) => {
    const { team, members, userId } = await requireTeamMember(ctx, teamId);
    const event = (await ctx.db.get(events, team.eventId))!;
    const [project] = await ctx.db.find(projects, { teamId }, { limit: 1 });
    const [sub] = await ctx.db.find(submissions, { teamId }, { limit: 1 });
    const arts = project ? (await ctx.db.find(submissionArtifacts, { projectId: project.id })).filter((x) => !x.removedAt) : [];
    const versions = sub ? (await ctx.db.find(submissionVersions, { submissionId: sub.id })).sort((a, b) => b.number - a.number) : [];
    const names = await namesOf(ctx, [...versions.map((v) => v.createdBy), ...members.map((m) => m.userId), ...(project ? [project.updatedBy] : [])]);
    const ch = (await ctx.db.find(challenges, { eventId: team.eventId })).filter((c) => c.status === "published" && (c.publishAt ?? 0) <= Date.now());
    return {
      team: { id: team.id, name: team.name, leaderId: team.leaderId, status: team.status, challengeId: team.challengeId ?? null, members: members.map((m) => ({ userId: m.userId, name: names[m.userId]! })) },
      isLeader: team.leaderId === userId,
      event: { id: event.id, slug: event.slug, name: event.name, status: event.status, submissionDeadline: event.submissionDeadline, minTeamSize: event.minTeamSize, allowRevisions: event.allowRevisions },
      project: project ? { ...project, updatedByName: names[project.updatedBy]! } : null,
      submission: sub ?? null,
      artifacts: arts.map((x) => ({ id: x.id, kind: x.kind, name: x.name, contentType: x.contentType, size: x.size, blobId: x.blobId, createdAt: x.createdAt })),
      versions: versions.map((v) => ({ id: v.id, number: v.number, kind: v.kind, name: v.name, createdAt: v.createdAt, createdBy: names[v.createdBy]!, digest: v.digest, artifacts: v.artifactIds.length, final: sub?.finalVersionId === v.id })),
      challenges: ch.map((c) => ({ id: c.id, title: c.title })),
      editClosed: editClosedReason(event as unknown as EventRec, sub ?? null),
      submitClosed: submissionClosedReason(event, sub ?? null, Date.now()),
    };
  },
});

/** One version (snapshot) as the caller may see it. Blind judging hides who made it. */
export const version = app.query({
  access: "public",
  args: { versionId: s.string() },
  handler: async (ctx, { versionId }) => {
    const v = await ctx.db.get(submissionVersions, versionId);
    if (!v) fail("NOT_FOUND", "No such version.");
    const sub = (await ctx.db.get(submissions, v.submissionId))!;
    const { event, access } = await viewEvent(ctx, v.eventId);
    const view = await submissionView(ctx, event, sub, access);
    if (!view || ((view === "judge" || view === "public") && sub.finalVersionId !== v.id)) fail("NOT_FOUND", "No such version.");
    return versionView(ctx, v, view === "judge" && event.blindJudging);
  },
});

export async function versionView(ctx: Ctx, v: NonNullable<Awaited<ReturnType<typeof ctx.db.get<typeof submissionVersions>>>>, blind: boolean) {
  const arts = [];
  for (const id of v.artifactIds) {
    const a = await ctx.db.get(submissionArtifacts, id);
    if (a) arts.push({ id: a.id, kind: a.kind, name: a.name, contentType: a.contentType, size: a.size, blobId: a.blobId });
  }
  const ch = v.challengeId ? await ctx.db.get(challenges, v.challengeId) : null;
  const team = blind ? null : await ctx.db.get(teams, v.teamId);
  const names = blind ? {} : await namesOf(ctx, v.memberIds);
  return {
    id: v.id, number: v.number, kind: v.kind, createdAt: v.createdAt, digest: v.digest,
    name: v.name, tagline: v.tagline, description: v.description, problem: v.problem, solution: v.solution, innovation: v.innovation, technologies: v.technologies,
    repositoryUrl: v.repositoryUrl ?? null, demoUrl: v.demoUrl ?? null, videoUrl: v.videoUrl ?? null,
    challenge: ch ? { id: ch.id, title: ch.title } : null,
    team: blind ? null : { id: v.teamId, name: team?.name ?? "", members: v.memberIds.map((u) => ({ userId: u, name: (names as Record<string, string>)[u]! })) },
    artifacts: arts,
  };
}

/** Every submission of an event, for its organizers and staff. */
export const forEvent = app.query({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    await requireStaff(ctx, eventId);
    const subs = await ctx.db.find(submissions, { eventId });
    const out = [];
    for (const sub of subs) {
      const team = await ctx.db.get(teams, sub.teamId);
      const v = sub.finalVersionId ? await ctx.db.get(submissionVersions, sub.finalVersionId) : null;
      const p = await ctx.db.get(projects, sub.projectId);
      out.push({ id: sub.id, teamId: sub.teamId, teamName: team?.name ?? "", projectName: v?.name ?? p?.name ?? "", status: sub.status, versionCount: sub.versionCount, finalVersionId: sub.finalVersionId ?? null, lastSubmittedAt: sub.lastSubmittedAt ?? null, revisionDeadline: sub.revisionDeadline ?? null, visibility: sub.visibility, challengeId: v?.challengeId ?? p?.challengeId ?? null });
    }
    return out.sort((a, b) => (a.teamName < b.teamName ? -1 : 1));
  },
});

/** The public project showcase of an event (after results are published). */
export const showcase = app.query({
  access: "public",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { event, access } = await viewEvent(ctx, eventId);
    const out = [];
    const wins = await ctx.db.find(winners, { eventId });
    for (const sub of await ctx.db.find(submissions, { eventId })) {
      if (!sub.finalVersionId) continue;
      const view = await submissionView(ctx, event, sub, access);
      if (view !== "public" && !(view && (event.status === "results_published" || event.status === "archived"))) continue;
      const v = (await ctx.db.get(submissionVersions, sub.finalVersionId))!;
      const team = await ctx.db.get(teams, sub.teamId);
      const shot = (await Promise.all(v.artifactIds.map((id) => ctx.db.get(submissionArtifacts, id)))).find((a) => a && (a.kind === "screenshot" || a.kind === "image"));
      out.push({ submissionId: sub.id, versionId: v.id, teamId: sub.teamId, teamName: team?.name ?? "", name: v.name, tagline: v.tagline, technologies: v.technologies, demoUrl: v.demoUrl ?? null, repositoryUrl: v.repositoryUrl ?? null, imageBlobId: shot?.blobId ?? null, winner: wins.some((w) => w.teamId === sub.teamId) });
    }
    return out.sort((a, b) => Number(b.winner) - Number(a.winner) || (a.name < b.name ? -1 : 1));
  },
});

// ---------------------------------------------------------------- stored bytes

/**
 * Read a stored file. Authorized by what it belongs to: event images follow the event, a team logo its team,
 * challenge documents their challenge, project files the submission rules (team, staff, the judges assigned to it,
 * and the public only for files in a public final version).
 */
export const blob = app.query({
  access: "public",
  args: { blobId: s.string() },
  handler: async (ctx, { blobId }) => {
    const b = await ctx.db.get(blobs, blobId);
    if (!b) fail("NOT_FOUND", "No such file.");
    const [kind, id] = b.scope.split(":") as [string, string];
    const deny = () => fail("NOT_FOUND", "No such file.");
    if (b.purpose === "avatar" || b.purpose === "org_logo") {
      // People's pictures and organization logos are public by nature.
    } else if (b.purpose === "event_cover" || b.purpose === "event_logo") {
      await viewEvent(ctx, id);
    } else if (b.purpose === "team_logo") {
      const team = await ctx.db.get(teams, id);
      if (!team) deny();
      const { access } = await viewEvent(ctx, team!.eventId);
      if (team!.visibility === "private" && !access.staff && !(await activeMembers(ctx, id)).some((m) => m.userId === access.userId)) deny();
    } else if (b.purpose === "challenge_doc") {
      const ch = await ctx.db.get(challenges, id);
      if (!ch) deny();
      const { access } = await viewEvent(ctx, ch!.eventId);
      const doc = (await ctx.db.find(challengeDocuments, { challengeId: id })).find((d) => d.blobId === blobId);
      if (!doc || (!access.staff && !(ch!.status === "published" && (ch!.publishAt ?? 0) <= Date.now()))) deny();
    } else if (b.purpose === "artifact") {
      const team = await ctx.db.get(teams, id);
      if (!team || kind !== "team") deny();
      const event = (await ctx.db.get(events, team!.eventId))!;
      const access = await eventAccess(ctx, event);
      const [sub] = await ctx.db.find(submissions, { teamId: id }, { limit: 1 });
      const isMember = access.userId !== null && (await activeMembers(ctx, id)).some((m) => m.userId === access.userId);
      if (!isMember) {
        if (!sub) deny();
        const view = await submissionView(ctx, event, sub!, access);
        if (!view) deny();
        if (view === "judge" || view === "public") {
          const v = sub!.finalVersionId ? await ctx.db.get(submissionVersions, sub!.finalVersionId) : null;
          const arts = v ? await Promise.all(v.artifactIds.map((x) => ctx.db.get(submissionArtifacts, x))) : [];
          if (!arts.some((a) => a?.blobId === blobId)) deny();
        }
      }
    } else deny();
    return { name: b.name, contentType: b.contentType, size: b.size, sha256: b.sha256, dataBase64: b.data };
  },
});
