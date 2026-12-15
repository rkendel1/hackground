import { fail, s } from "@feltdb/feltkit";
import {
  app, events, organizations, eventMemberships, milestones, tracks, registrations, teams, teamMemberships, submissions,
  challenges, judges, judgeAssignments, evaluations, announcements, audit, CHALLENGE_TYPES as _CT,
} from "./app.js";
import { me, requireOrg, viewEvent, requireOrganizer, requireStaff, eventAccess, orgRole, isPlatformAdmin } from "./_access.js";
import { clean, cleanList, safeUrl, defined, record, sha256Hex, storeBlob } from "./_util.js";
import { namesOf, ensureProfile } from "./_people.js";
import { canTransition, scheduleProblems, STATUS_LABEL, type EventStatus } from "../shared/lifecycle.js";
void _CT;

const SLUG = "^[a-z0-9]+(?:-[a-z0-9]+)*$";
const link = s.object({ label: s.string({ minLength: 1, maxLength: 120 }), url: s.string({ minLength: 1, maxLength: 500 }) });

type EventRecord = NonNullable<Awaited<ReturnType<typeof getEvent>>>;
async function getEvent(ctx: Parameters<typeof viewEvent>[0], id: string) {
  return ctx.db.get(events, id);
}

/** What anyone who may see the event may see (never the invitation code's hash). */
function publicFields(e: EventRecord) {
  const { inviteCodeHash, ...rest } = e;
  return { ...rest, hasInviteCode: Boolean(inviteCodeHash) };
}

// ---------------------------------------------------------------- create and configure

export const create = app.mutation({
  access: "hackground.use",
  args: {
    organizationId: s.string(),
    name: s.string({ minLength: 2, maxLength: 120 }),
    slug: s.string({ minLength: 2, maxLength: 60, pattern: SLUG }),
    tagline: s.optional(s.string({ maxLength: 200 })),
    category: s.optional(s.string({ maxLength: 40 })),
    format: s.enum(["in_person", "virtual", "hybrid"]),
    timezone: s.string({ minLength: 1, maxLength: 60 }),
    startsAt: s.number(),
    endsAt: s.number(),
    submissionDeadline: s.number(),
  },
  quota: { per: "principal", limit: 30, windowMs: 3_600_000 },
  handler: async (ctx, a) => {
    const { org } = await requireOrg(ctx, a.organizationId, ["owner", "organizer"]);
    if (org.status !== "active") fail("FAILED_PRECONDITION", "This organization is suspended.");
    if ((await ctx.db.find(events, { slug: a.slug }, { limit: 1 })).length) fail("CONFLICT", "That address is taken; choose another.");
    await ensureProfile(ctx);
    const now = Date.now();
    const doc = {
      organizationId: a.organizationId, slug: a.slug, name: a.name.trim(), ...defined({ tagline: clean(a.tagline) }),
      category: clean(a.category) ?? "General", tags: [], visibility: "public" as const, format: a.format, links: [], status: "draft" as const,
      timezone: a.timezone, startsAt: a.startsAt, endsAt: a.endsAt, submissionDeadline: a.submissionDeadline,
      participation: "team" as const, minTeamSize: 1, maxTeamSize: 4, requiresApproval: false, waitlist: true, inviteOnly: false,
      allowedCountries: [], questions: [], faqs: [], resources: [], sponsors: [],
      allowRevisions: false, blindJudging: false, publicLeaderboard: false, projectsPublic: true,
      createdBy: me(ctx), createdAt: now, updatedAt: now,
    };
    const problems = scheduleProblems(doc);
    if (problems.length) fail("INVALID_ARGUMENT", problems.join(" "));
    const id = await ctx.db.insert(events, doc);
    await record(ctx, id, "event.created", { name: doc.name });
    return id;
  },
});

export const update = app.mutation({
  access: "hackground.use",
  args: {
    eventId: s.string(),
    name: s.optional(s.string({ minLength: 2, maxLength: 120 })),
    tagline: s.optional(s.string({ maxLength: 200 })),
    description: s.optional(s.string({ maxLength: 10000 })),
    category: s.optional(s.string({ maxLength: 40 })),
    tags: s.optional(s.array(s.string({ maxLength: 30 }))),
    visibility: s.optional(s.enum(["public", "unlisted", "private"])),
    format: s.optional(s.enum(["in_person", "virtual", "hybrid"])),
    location: s.optional(s.string({ maxLength: 200 })),
    website: s.optional(s.string({ maxLength: 500 })),
    links: s.optional(s.array(link)),
    accentColor: s.optional(s.string({ pattern: "^#[0-9a-fA-F]{6}$" })),
    timezone: s.optional(s.string({ minLength: 1, maxLength: 60 })),
    registrationOpensAt: s.optional(s.number()),
    registrationClosesAt: s.optional(s.number()),
    startsAt: s.optional(s.number()),
    endsAt: s.optional(s.number()),
    teamFormationDeadline: s.optional(s.number()),
    submissionDeadline: s.optional(s.number()),
    judgingEndsAt: s.optional(s.number()),
    winnersAnnouncedAt: s.optional(s.number()),
    /** Schedule fields to clear (optional dates only). */
    clear: s.optional(s.array(s.enum(["registrationOpensAt", "registrationClosesAt", "teamFormationDeadline", "judgingEndsAt", "winnersAnnouncedAt", "capacity", "minAge", "location", "website"]))),
    participation: s.optional(s.enum(["individual", "team", "either"])),
    minTeamSize: s.optional(s.integer({ minimum: 1, maximum: 50 })),
    maxTeamSize: s.optional(s.integer({ minimum: 1, maximum: 50 })),
    requiresApproval: s.optional(s.boolean()),
    capacity: s.optional(s.integer({ minimum: 1 })),
    waitlist: s.optional(s.boolean()),
    inviteOnly: s.optional(s.boolean()),
    eligibility: s.optional(s.string({ maxLength: 2000 })),
    minAge: s.optional(s.integer({ minimum: 0, maximum: 120 })),
    allowedCountries: s.optional(s.array(s.string({ minLength: 2, maxLength: 2 }))),
    questions: s.optional(s.array(s.object({ id: s.string({ minLength: 1, maxLength: 40 }), label: s.string({ minLength: 1, maxLength: 300 }), required: s.boolean() }))),
    rules: s.optional(s.string({ maxLength: 20000 })),
    terms: s.optional(s.string({ maxLength: 20000 })),
    faqs: s.optional(s.array(s.object({ question: s.string({ maxLength: 300 }), answer: s.string({ maxLength: 4000 }) }))),
    resources: s.optional(s.array(link)),
    sponsors: s.optional(s.array(s.object({ name: s.string({ minLength: 1, maxLength: 80 }), url: s.optional(s.string({ maxLength: 500 })), tier: s.optional(s.string({ maxLength: 30 })) }))),
    allowRevisions: s.optional(s.boolean()),
    blindJudging: s.optional(s.boolean()),
    publicLeaderboard: s.optional(s.boolean()),
    projectsPublic: s.optional(s.boolean()),
  },
  handler: async (ctx, { eventId, clear, ...a }) => {
    const { event } = await requireOrganizer(ctx, eventId);
    if (event.status === "archived") fail("FAILED_PRECONDITION", "An archived event cannot be changed.");
    if (event.resultsFinalizedAt && (a.blindJudging !== undefined || a.minTeamSize !== undefined || a.maxTeamSize !== undefined)) {
      fail("FAILED_PRECONDITION", "Results are finalized; competition settings are locked.");
    }
    if (a.blindJudging !== undefined && a.blindJudging !== event.blindJudging && (await ctx.db.find(evaluations, { eventId }, { limit: 1 })).length) {
      fail("FAILED_PRECONDITION", "Blind judging cannot change once judges have started evaluating.");
    }
    const patch: Record<string, unknown> = defined({
      ...a,
      name: a.name?.trim(),
      tags: a.tags ? cleanList(a.tags, 10) : undefined,
      website: a.website === undefined ? undefined : safeUrl(a.website, "Website"),
      links: a.links?.map((l) => ({ label: l.label.trim(), url: safeUrl(l.url, l.label)! })),
      resources: a.resources?.map((l) => ({ label: l.label.trim(), url: safeUrl(l.url, l.label)! })),
      sponsors: a.sponsors?.map((sp) => ({ name: sp.name.trim(), ...defined({ url: safeUrl(sp.url, sp.name), tier: clean(sp.tier) }) })),
      allowedCountries: a.allowedCountries?.map((c) => c.toUpperCase()),
      updatedAt: Date.now(),
    });
    for (const f of clear ?? []) patch[f] = undefined;
    const merged = { ...event, ...patch } as EventRecord;
    if (merged.participation === "individual" && merged.maxTeamSize !== 1) {
      if (a.maxTeamSize !== undefined) fail("INVALID_ARGUMENT", "An individual event has teams of exactly one.");
      patch.minTeamSize = 1;
      patch.maxTeamSize = 1;
      merged.minTeamSize = 1;
      merged.maxTeamSize = 1;
    }
    const problems = scheduleProblems(merged);
    if (problems.length) fail("INVALID_ARGUMENT", problems.join(" "));
    if (merged.questions.length !== new Set(merged.questions.map((q) => q.id)).size) fail("INVALID_ARGUMENT", "Each registration question needs its own id.");
    await ctx.db.patch(events, eventId, patch);
    await record(ctx, eventId, "event.updated", { fields: Object.keys(patch).filter((k) => k !== "updatedAt") });
  },
});

export const setImage = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), which: s.enum(["cover", "logo"]), name: s.string({ maxLength: 200 }), contentType: s.string(), dataBase64: s.string() },
  quota: { per: "principal", limit: 20, windowMs: 60_000 },
  handler: async (ctx, { eventId, which, ...file }) => {
    await requireOrganizer(ctx, eventId);
    const blob = await storeBlob(ctx, { purpose: which === "cover" ? "event_cover" : "event_logo", scope: `event:${eventId}`, imageOnly: true, ...file });
    await ctx.db.patch(events, eventId, which === "cover" ? { coverBlobId: blob.id, updatedAt: Date.now() } : { logoBlobId: blob.id, updatedAt: Date.now() });
    return blob.id;
  },
});

/**
 * Set a new invitation code (returned once; only its hash is kept) or remove it. With a code, people register with
 * it; with `inviteOnly`, only with it.
 */
export const setInviteCode = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), enabled: s.boolean() },
  handler: async (ctx, { eventId, enabled }) => {
    await requireOrganizer(ctx, eventId);
    if (!enabled) {
      await ctx.db.patch(events, eventId, { inviteCodeHash: undefined, updatedAt: Date.now() });
      await record(ctx, eventId, "invite_code.removed");
      return null;
    }
    const code = (await ctx.crypto.token(16)).replace(/[^A-Za-z0-9]/g, "").slice(0, 10).toUpperCase();
    await ctx.db.patch(events, eventId, { inviteCodeHash: await sha256Hex(code), updatedAt: Date.now() });
    await record(ctx, eventId, "invite_code.set");
    return code;
  },
});

/** Move the event along its lifecycle (shared/lifecycle.ts). Results are published only with results:publish. */
export const transition = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), to: s.enum(["draft", "published", "registration_open", "in_progress", "submissions_closed", "judging", "results_published", "archived"]) },
  handler: async (ctx, { eventId, to }) => {
    const { event } = await requireOrganizer(ctx, eventId);
    const from = event.status as EventStatus;
    if (!canTransition(from, to)) fail("FAILED_PRECONDITION", `An event cannot go from ${STATUS_LABEL[from]} to ${STATUS_LABEL[to]}.`);
    const org = await ctx.db.get(organizations, event.organizationId);
    if (org?.status !== "active" && to !== "draft") fail("FAILED_PRECONDITION", "This organization is suspended.");
    if (to === "draft" && (await ctx.db.find(registrations, { eventId }, { limit: 1 })).length) {
      fail("FAILED_PRECONDITION", "People have registered; an event with registrations cannot return to draft.");
    }
    if (to === "published") {
      const problems = scheduleProblems(event);
      if (problems.length) fail("FAILED_PRECONDITION", problems.join(" "));
      if (!event.description?.trim()) fail("FAILED_PRECONDITION", "Add a description before publishing.");
    }
    const now = Date.now();
    await ctx.db.patch(events, eventId, { status: to, updatedAt: now, ...(to === "published" && !event.publishedAt ? { publishedAt: now } : {}) });
    await record(ctx, eventId, "event.status", { from, to });
  },
});

// ---------------------------------------------------------------- reading

/** Discover: listed public events of active organizations. Anyone, signed in or not. */
export const discover = app.query({
  access: "public",
  args: {
    text: s.optional(s.string({ maxLength: 80 })),
    category: s.optional(s.string({ maxLength: 40 })),
    format: s.optional(s.enum(["in_person", "virtual", "hybrid"])),
    when: s.optional(s.enum(["upcoming", "live", "past", "all"])),
  },
  handler: async (ctx, a) => {
    const now = Date.now();
    const orgs = new Map((await ctx.db.find(organizations, {})).map((o) => [o.id, o]));
    const all = (await ctx.db.find(events, { visibility: "public" })).filter((e) => e.status !== "draft" && orgs.get(e.organizationId)?.status === "active");
    const q = a.text?.trim().toLowerCase();
    const live = (e: EventRecord) => ["in_progress", "submissions_closed", "judging"].includes(e.status) || (e.status === "registration_open" && now >= e.startsAt);
    const past = (e: EventRecord) => e.status === "results_published" || e.status === "archived";
    const out = all
      .filter((e) => !q || [e.name, e.tagline ?? "", e.category, ...e.tags].some((t) => t.toLowerCase().includes(q)))
      .filter((e) => !a.category || e.category === a.category)
      .filter((e) => !a.format || e.format === a.format)
      .filter((e) => (a.when ?? "all") === "all" || (a.when === "live" ? live(e) : a.when === "past" ? past(e) : !live(e) && !past(e)));
    const result = [];
    for (const e of out) {
      const org = orgs.get(e.organizationId)!;
      result.push({
        id: e.id, slug: e.slug, name: e.name, tagline: e.tagline ?? null, category: e.category, tags: e.tags, format: e.format, location: e.location ?? null,
        status: e.status, startsAt: e.startsAt, endsAt: e.endsAt, submissionDeadline: e.submissionDeadline, registrationClosesAt: e.registrationClosesAt ?? null,
        coverBlobId: e.coverBlobId ?? null, logoBlobId: e.logoBlobId ?? null, accentColor: e.accentColor ?? org.accentColor ?? null,
        organization: { name: org.name, slug: org.slug },
        participants: await ctx.db.count(registrations, { eventId: e.id, status: "approved" }),
        capacity: e.capacity ?? null, live: live(e),
      });
    }
    result.sort((x, y) => (x.live === y.live ? (past(x as never) ? y.startsAt - x.startsAt : x.startsAt - y.startsAt) : x.live ? -1 : 1));
    return { events: result, categories: [...new Set(all.map((e) => e.category))].sort() };
  },
});

/** One event, as the caller may see it, with what they may do there. */
export const get = app.query({
  access: "public",
  args: { slug: s.string() },
  handler: async (ctx, { slug }) => {
    const [found] = await ctx.db.find(events, { slug }, { limit: 1 });
    if (!found) fail("NOT_FOUND", "No such event.");
    const { event, access } = await viewEvent(ctx, found.id);
    const org = (await ctx.db.get(organizations, event.organizationId))!;
    const ms = (await ctx.db.find(milestones, { eventId: event.id })).sort((a, b) => a.at - b.at);
    const ts = (await ctx.db.find(tracks, { eventId: event.id })).sort((a, b) => a.order - b.order);
    const staffMs = (await ctx.db.find(eventMemberships, { eventId: event.id })).filter((m) => m.status === "active" && m.role === "mentor");
    const names = await namesOf(ctx, staffMs.map((m) => m.userId));
    return {
      event: publicFields(event),
      organization: { id: org.id, name: org.name, slug: org.slug, logoBlobId: org.logoBlobId ?? null, accentColor: org.accentColor ?? null },
      milestones: ms,
      tracks: ts,
      mentors: staffMs.map((m) => ({ userId: m.userId, name: names[m.userId]!, note: m.note ?? null })),
      counts: {
        participants: await ctx.db.count(registrations, { eventId: event.id, status: "approved" }),
        teams: (await ctx.db.find(teams, { eventId: event.id })).filter((t) => t.status === "active").length,
        challenges: (await ctx.db.find(challenges, { eventId: event.id })).filter((c) => c.status === "published" && (c.publishAt ?? 0) <= Date.now()).length,
      },
      access: {
        signedIn: access.userId !== null, organizer: access.organizer, staff: access.staff, mentor: access.mentor, judge: access.judge,
        registration: access.registration, approved: access.approved,
      },
    };
  },
});

/** Events of one organization, drafts included, for Organizer Studio. */
export const forOrganization = app.query({
  access: "hackground.use",
  args: { organizationId: s.string() },
  handler: async (ctx, { organizationId }) => {
    await requireOrg(ctx, organizationId, ["owner", "organizer", "staff"]);
    const list = await ctx.db.find(events, { organizationId });
    const out = [];
    for (const e of list.sort((a, b) => b.startsAt - a.startsAt)) {
      out.push({ ...publicFields(e), participants: await ctx.db.count(registrations, { eventId: e.id, status: "approved" }), pending: await ctx.db.count(registrations, { eventId: e.id, status: "pending" }) });
    }
    return out;
  },
});

/** Every event the caller runs (organizer or staff), across organizations: Organizer Studio's home. */
export const studio = app.query({
  access: "hackground.use",
  handler: async (ctx) => {
    const userId = me(ctx);
    const ids = new Set<string>();
    for (const m of await ctx.db.find(eventMemberships, { userId })) if (m.status === "active" && m.role !== "mentor") ids.add(m.eventId);
    const out = [];
    for (const id of ids) {
      const e = await ctx.db.get(events, id);
      if (e) out.push({ id: e.id, slug: e.slug, name: e.name, status: e.status, startsAt: e.startsAt });
    }
    return out;
  },
});

/** The event's full record for its organizers (the configuration screens). */
export const manage = app.query({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { event, access } = await requireStaff(ctx, eventId);
    const org = (await ctx.db.get(organizations, event.organizationId))!;
    return { event: publicFields(event), organization: { id: org.id, name: org.name, slug: org.slug }, organizer: access.organizer };
  },
});

// ---------------------------------------------------------------- milestones and tracks

export const addMilestone = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), title: s.string({ minLength: 1, maxLength: 120 }), description: s.optional(s.string({ maxLength: 1000 })), at: s.number() },
  handler: async (ctx, a) => {
    await requireOrganizer(ctx, a.eventId);
    return ctx.db.insert(milestones, { eventId: a.eventId, title: a.title.trim(), ...defined({ description: clean(a.description) }), at: a.at, createdAt: Date.now() });
  },
});

export const removeMilestone = app.mutation({
  access: "hackground.use",
  args: { milestoneId: s.string() },
  handler: async (ctx, { milestoneId }) => {
    const m = await ctx.db.get(milestones, milestoneId);
    if (!m) fail("NOT_FOUND", "No such milestone.");
    await requireOrganizer(ctx, m.eventId);
    await ctx.db.delete(milestones, milestoneId);
  },
});

export const saveTrack = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), trackId: s.optional(s.string()), name: s.string({ minLength: 1, maxLength: 80 }), description: s.optional(s.string({ maxLength: 2000 })) },
  handler: async (ctx, a) => {
    await requireOrganizer(ctx, a.eventId);
    if (a.trackId) {
      const t = await ctx.db.get(tracks, a.trackId);
      if (!t || t.eventId !== a.eventId) fail("NOT_FOUND", "No such track.");
      await ctx.db.patch(tracks, a.trackId, { name: a.name.trim(), description: clean(a.description) });
      return a.trackId;
    }
    const order = await ctx.db.count(tracks, { eventId: a.eventId });
    return ctx.db.insert(tracks, { eventId: a.eventId, name: a.name.trim(), ...defined({ description: clean(a.description) }), order, createdAt: Date.now() });
  },
});

export const removeTrack = app.mutation({
  access: "hackground.use",
  args: { trackId: s.string() },
  handler: async (ctx, { trackId }) => {
    const t = await ctx.db.get(tracks, trackId);
    if (!t) fail("NOT_FOUND", "No such track.");
    await requireOrganizer(ctx, t.eventId);
    if ((await ctx.db.find(challenges, { eventId: t.eventId })).some((c) => c.trackId === trackId)) fail("FAILED_PRECONDITION", "Move this track's challenges first.");
    await ctx.db.delete(tracks, trackId);
  },
});

// ---------------------------------------------------------------- event staff

export const staff = app.query({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    await requireStaff(ctx, eventId);
    const ms = (await ctx.db.find(eventMemberships, { eventId })).filter((m) => m.status === "active");
    const names = await namesOf(ctx, ms.map((m) => m.userId));
    return ms.map((m) => ({ id: m.id, userId: m.userId, name: names[m.userId]!, role: m.role, note: m.note ?? null }));
  },
});

export const addStaff = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), userId: s.string({ minLength: 1 }), role: s.enum(["organizer", "staff", "mentor"]), note: s.optional(s.string({ maxLength: 300 })) },
  handler: async (ctx, a) => {
    await requireOrganizer(ctx, a.eventId);
    const [m] = await ctx.db.find(eventMemberships, { eventId: a.eventId, userId: a.userId, role: a.role }, { limit: 1 });
    if (m) await ctx.db.patch(eventMemberships, m.id, { status: "active", note: clean(a.note), endedAt: undefined });
    else await ctx.db.insert(eventMemberships, { eventId: a.eventId, userId: a.userId, role: a.role, status: "active", ...defined({ note: clean(a.note) }), addedBy: me(ctx), createdAt: Date.now() });
    await record(ctx, a.eventId, "staff.added", { userId: a.userId, role: a.role });
  },
});

export const removeStaff = app.mutation({
  access: "hackground.use",
  args: { membershipId: s.string() },
  handler: async (ctx, { membershipId }) => {
    const m = await ctx.db.get(eventMemberships, membershipId);
    if (!m) fail("NOT_FOUND", "No such staff member.");
    await requireOrganizer(ctx, m.eventId);
    if (m.role === "organizer" && m.userId === me(ctx)) fail("FAILED_PRECONDITION", "You cannot remove yourself as organizer.");
    await ctx.db.patch(eventMemberships, membershipId, { status: "removed", endedAt: Date.now() });
    await record(ctx, m.eventId, "staff.removed", { userId: m.userId, role: m.role });
  },
});

// ---------------------------------------------------------------- operations

/** The live operations dashboard: counts organizers and staff act on. */
export const operations = app.query({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { event } = await requireStaff(ctx, eventId);
    const regs = await ctx.db.find(registrations, { eventId });
    const byStatus = (st: string) => regs.filter((r) => r.status === st).length;
    const ts = (await ctx.db.find(teams, { eventId })).filter((t) => t.status === "active");
    const tms = (await ctx.db.find(teamMemberships, { eventId })).filter((m) => m.status === "active");
    const subs = await ctx.db.find(submissions, { eventId });
    const approvedIds = new Set(regs.filter((r) => r.status === "approved").map((r) => r.userId));
    const inTeam = new Set(tms.map((m) => m.userId));
    const sizes = new Map<string, number>();
    for (const m of tms) sizes.set(m.teamId, (sizes.get(m.teamId) ?? 0) + 1);
    const undersized = ts.filter((t) => (sizes.get(t.id) ?? 0) < event.minTeamSize);
    const chs = await ctx.db.find(challenges, { eventId });
    const issues: string[] = [];
    if (byStatus("pending")) issues.push(`${byStatus("pending")} registration(s) wait for a decision.`);
    if (undersized.length) issues.push(`${undersized.length} team(s) are below the minimum size of ${event.minTeamSize}.`);
    const unteamed = [...approvedIds].filter((u) => !inTeam.has(u)).length;
    if (unteamed && event.participation !== "individual") issues.push(`${unteamed} approved participant(s) have no team.`);
    const noChallenge = ts.filter((t) => !t.challengeId && chs.length).length;
    if (noChallenge) issues.push(`${noChallenge} team(s) have not chosen a challenge.`);
    const assignments = (await ctx.db.find(judgeAssignments, { eventId })).filter((a) => a.status !== "removed");
    if (event.status === "judging" && assignments.some((a) => a.status === "conflict")) issues.push("A judge declared a conflict of interest; reassign it.");
    return {
      status: event.status,
      registrations: { total: regs.length, approved: byStatus("approved"), pending: byStatus("pending"), waitlisted: byStatus("waitlisted"), withdrawn: byStatus("withdrawn"), rejected: byStatus("rejected") },
      capacity: event.capacity ?? null,
      teams: { active: ts.length, members: tms.length, undersized: undersized.length, unteamed, lookingForMembers: ts.filter((t) => t.lookingForMembers).length },
      challenges: chs.map((c) => ({ id: c.id, title: c.title, status: c.status, teams: ts.filter((t) => t.challengeId === c.id).length })),
      submissions: { drafts: subs.filter((x) => x.status === "draft").length, submitted: subs.filter((x) => x.status === "submitted").length, revision: subs.filter((x) => x.status === "revision_requested").length },
      judging: { assignments: assignments.length, submitted: assignments.filter((a) => a.status === "submitted").length, conflicts: assignments.filter((a) => a.status === "conflict").length, judges: (await ctx.db.find(judges, { eventId })).filter((j) => j.status === "active").length },
      announcements: await ctx.db.count(announcements, { eventId }),
      issues,
    };
  },
});

/** The event's business history (audit trail), newest first. */
export const history = app.query({
  access: "hackground.use",
  args: { eventId: s.string(), limit: s.optional(s.integer({ minimum: 1, maximum: 500 })) },
  handler: async (ctx, { eventId, limit }) => {
    await requireOrganizer(ctx, eventId);
    const items = await audit.history(ctx, "event", eventId);
    const recent = items.slice(-(limit ?? 200)).reverse();
    const names = await namesOf(ctx, recent.map((i) => i.actor));
    return recent.map((i) => ({ id: i.id, type: i.type, actor: i.actor, actorName: names[i.actor]!, at: i.at, seq: i.seq, data: i.data ?? {}, requestId: i.requestId }));
  },
});

void eventAccess; void orgRole; void isPlatformAdmin;
