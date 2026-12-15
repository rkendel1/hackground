import { fail, s } from "@feltdb/feltkit";
import type { MutationCtx } from "@feltdb/feltkit";
import { app, events, teams, teamMemberships, teamInvitations, teamJoinRequests, registrations, challenges, submissions, profiles } from "./app.js";
import { me, viewEvent, activeTeamOf, activeMembers, requireTeamMember, requireTeamLeader, type Ctx } from "./_access.js";
import { clean, cleanList, defined, notify, record, storeBlob, DAY } from "./_util.js";
import { namesOf } from "./_people.js";
import { teamChangesClosedReason } from "../shared/lifecycle.js";

export const INVITATION_TTL_MS = 3 * DAY;


async function eventOf(ctx: Ctx, eventId: string) {
  const e = await ctx.db.get(events, eventId);
  if (!e) fail("NOT_FOUND", "No such event.");
  return e;
}

function changesOpen(e: Parameters<typeof teamChangesClosedReason>[0]) {
  const reason = teamChangesClosedReason(e, Date.now());
  if (reason) fail("FAILED_PRECONDITION", reason);
}

/** May this person join a team in this event right now? (approved, not on a team) */
async function requireJoinable(ctx: MutationCtx, eventId: string, userId: string, self: boolean) {
  const [r] = await ctx.db.find(registrations, { eventId, userId }, { limit: 1 });
  if (r?.status !== "approved") fail("FAILED_PRECONDITION", self ? "Your registration must be approved before you join a team." : "That person is not an approved participant of this event.");
  if (await activeTeamOf(ctx, eventId, userId)) fail("FAILED_PRECONDITION", self ? "You are already on a team for this event." : "That person is already on a team.");
}

async function requireRoom(ctx: MutationCtx, team: { id: string; status: string }, max: number) {
  if (team.status !== "active") fail("FAILED_PRECONDITION", "This team has disbanded.");
  if ((await activeMembers(ctx, team.id)).length >= max) fail("FAILED_PRECONDITION", `This team is full (at most ${max}).`);
}

/** Join: a membership, and the person's other open requests in the event closed. */
async function addMember(ctx: MutationCtx, team: { id: string; eventId: string; name: string }, userId: string, via: "invitation" | "request") {
  const now = Date.now();
  await ctx.db.insert(teamMemberships, { teamId: team.id, eventId: team.eventId, userId, role: "member", status: "active", via, joinedAt: now });
  for (const r of await ctx.db.find(teamJoinRequests, { requesterId: userId })) {
    if (r.eventId === team.eventId && r.status === "pending") await ctx.db.patch(teamJoinRequests, r.id, { status: "withdrawn", decidedAt: now });
  }
  for (const i of await ctx.db.find(teamInvitations, { inviteeId: userId })) {
    if (i.eventId === team.eventId && i.status === "pending" && i.teamId !== team.id) await ctx.db.patch(teamInvitations, i.id, { status: "declined", respondedAt: now });
  }
  await record(ctx, team.eventId, "team.joined", { teamId: team.id, userId, via });
  const members = await activeMembers(ctx, team.id);
  notify(ctx, members.map((m) => m.userId).filter((u) => u !== userId), { type: "team.update", title: `A new member joined ${team.name}`, data: { teamId: team.id }, key: `joined:${team.id}:${userId}:${now}` });
}

// ---------------------------------------------------------------- create and edit

export const create = app.mutation({
  access: "hackground.use",
  args: {
    eventId: s.string(),
    name: s.string({ minLength: 2, maxLength: 60 }),
    description: s.optional(s.string({ maxLength: 2000 })),
    visibility: s.enum(["public", "private"]),
    lookingForMembers: s.boolean(),
    desiredSkills: s.array(s.string({ maxLength: 40 })),
  },
  quota: { per: "principal", limit: 10, windowMs: 60_000 },
  handler: async (ctx, a) => {
    const userId = me(ctx);
    const event = await eventOf(ctx, a.eventId);
    changesOpen(event);
    await requireJoinable(ctx, a.eventId, userId, true);
    const name = a.name.trim();
    if ((await ctx.db.find(teams, { eventId: a.eventId, name }, { limit: 1 })).length) fail("CONFLICT", "A team with that name already exists in this event.");
    const solo = event.maxTeamSize === 1;
    const now = Date.now();
    const id = await ctx.db.insert(teams, {
      eventId: a.eventId, name, ...defined({ description: clean(a.description) }), visibility: a.visibility,
      lookingForMembers: solo ? false : a.lookingForMembers, desiredSkills: cleanList(a.desiredSkills, 12), leaderId: userId, solo, status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert(teamMemberships, { teamId: id, eventId: a.eventId, userId, role: "leader", status: "active", via: "created", joinedAt: now });
    await record(ctx, a.eventId, "team.created", { teamId: id, name });
    return id;
  },
});

export const update = app.mutation({
  access: "hackground.use",
  args: {
    teamId: s.string(),
    name: s.optional(s.string({ minLength: 2, maxLength: 60 })),
    description: s.optional(s.string({ maxLength: 2000 })),
    visibility: s.optional(s.enum(["public", "private"])),
    lookingForMembers: s.optional(s.boolean()),
    desiredSkills: s.optional(s.array(s.string({ maxLength: 40 }))),
  },
  handler: async (ctx, { teamId, ...a }) => {
    const { team } = await requireTeamLeader(ctx, teamId);
    if (team.status !== "active") fail("FAILED_PRECONDITION", "This team has disbanded.");
    const name = a.name?.trim();
    if (name && name !== team.name && (await ctx.db.find(teams, { eventId: team.eventId, name }, { limit: 1 })).length) fail("CONFLICT", "A team with that name already exists in this event.");
    await ctx.db.patch(teams, teamId, defined({
      name, description: a.description === undefined ? undefined : a.description.trim(), visibility: a.visibility,
      lookingForMembers: team.solo ? undefined : a.lookingForMembers, desiredSkills: a.desiredSkills ? cleanList(a.desiredSkills, 12) : undefined, updatedAt: Date.now(),
    }));
  },
});

export const setLogo = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string(), name: s.string({ maxLength: 200 }), contentType: s.string(), dataBase64: s.string() },
  quota: { per: "principal", limit: 20, windowMs: 60_000 },
  handler: async (ctx, { teamId, ...file }) => {
    await requireTeamMember(ctx, teamId);
    const blob = await storeBlob(ctx, { purpose: "team_logo", scope: `team:${teamId}`, imageOnly: true, ...file });
    await ctx.db.patch(teams, teamId, { logoBlobId: blob.id, updatedAt: Date.now() });
    return blob.id;
  },
});

/** The leader chooses the team's challenge (and with it, its track). */
export const setChallenge = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string(), challengeId: s.optional(s.string()) },
  handler: async (ctx, { teamId, challengeId }) => {
    const { team } = await requireTeamLeader(ctx, teamId);
    const event = await eventOf(ctx, team.eventId);
    if (!["published", "registration_open", "in_progress"].includes(event.status)) fail("FAILED_PRECONDITION", "Challenges can no longer be changed.");
    if (!challengeId) {
      await ctx.db.patch(teams, teamId, { challengeId: undefined, trackId: undefined, updatedAt: Date.now() });
      return;
    }
    const ch = await ctx.db.get(challenges, challengeId);
    if (!ch || ch.eventId !== team.eventId || ch.status !== "published" || (ch.publishAt ?? 0) > Date.now()) fail("NOT_FOUND", "No such challenge in this event.");
    await ctx.db.patch(teams, teamId, { challengeId, trackId: ch.trackId, updatedAt: Date.now() });
    await record(ctx, team.eventId, "team.challenge", { teamId, challengeId });
  },
});

// ---------------------------------------------------------------- invitations

export const invite = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string(), inviteeId: s.string({ minLength: 1 }), message: s.optional(s.string({ maxLength: 500 })) },
  quota: { per: "principal", limit: 30, windowMs: 3_600_000 },
  handler: async (ctx, { teamId, inviteeId, message }) => {
    const { team, userId } = await requireTeamLeader(ctx, teamId);
    const event = await eventOf(ctx, team.eventId);
    changesOpen(event);
    await requireRoom(ctx, team, event.maxTeamSize);
    if (inviteeId === userId) fail("INVALID_ARGUMENT", "You are already on this team.");
    await requireJoinable(ctx, team.eventId, inviteeId, false);
    if ((await ctx.db.find(teamInvitations, { teamId })).some((i) => i.inviteeId === inviteeId && i.status === "pending" && i.expiresAt > Date.now())) {
      fail("CONFLICT", "That person already has an invitation from this team.");
    }
    const now = Date.now();
    const id = await ctx.db.insert(teamInvitations, { teamId, eventId: team.eventId, inviteeId, invitedBy: userId, ...defined({ message: clean(message) }), status: "pending", expiresAt: now + INVITATION_TTL_MS, createdAt: now });
    await record(ctx, team.eventId, "team.invited", { teamId, inviteeId, invitationId: id });
    notify(ctx, [inviteeId], { type: "team.invitation", title: `You're invited to join ${team.name} at ${event.name}`, data: { teamId, invitationId: id, eventId: event.id }, key: `invite:${id}` });
    return id;
  },
});

export const respond = app.mutation({
  access: "hackground.use",
  args: { invitationId: s.string(), accept: s.boolean() },
  handler: async (ctx, { invitationId, accept }) => {
    const userId = me(ctx);
    const inv = await ctx.db.get(teamInvitations, invitationId);
    // Only the invitee may see or answer an invitation.
    if (!inv || inv.inviteeId !== userId) fail("NOT_FOUND", "No such invitation.");
    if (inv.status !== "pending") fail("FAILED_PRECONDITION", `This invitation was already ${inv.status}.`);
    if (Date.now() >= inv.expiresAt) fail("FAILED_PRECONDITION", "This invitation has expired. Ask the team for a new one.");
    const now = Date.now();
    if (!accept) {
      await ctx.db.patch(teamInvitations, invitationId, { status: "declined", respondedAt: now });
      await record(ctx, inv.eventId, "team.invitation_declined", { teamId: inv.teamId, invitationId });
      return;
    }
    const team = (await ctx.db.get(teams, inv.teamId))!;
    const event = await eventOf(ctx, team.eventId);
    changesOpen(event);
    await requireJoinable(ctx, team.eventId, userId, true);
    await requireRoom(ctx, team, event.maxTeamSize);
    await ctx.db.patch(teamInvitations, invitationId, { status: "accepted", respondedAt: now });
    await addMember(ctx, team, userId, "invitation");
  },
});

export const revokeInvitation = app.mutation({
  access: "hackground.use",
  args: { invitationId: s.string() },
  handler: async (ctx, { invitationId }) => {
    const inv = await ctx.db.get(teamInvitations, invitationId);
    if (!inv) fail("NOT_FOUND", "No such invitation.");
    await requireTeamLeader(ctx, inv.teamId);
    if (inv.status !== "pending") fail("FAILED_PRECONDITION", "Only a pending invitation can be withdrawn.");
    await ctx.db.patch(teamInvitations, invitationId, { status: "revoked", respondedAt: Date.now() });
  },
});

// ---------------------------------------------------------------- join requests

export const requestJoin = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string(), message: s.optional(s.string({ maxLength: 500 })) },
  quota: { per: "principal", limit: 20, windowMs: 3_600_000 },
  handler: async (ctx, { teamId, message }) => {
    const userId = me(ctx);
    const team = await ctx.db.get(teams, teamId);
    if (!team || team.visibility !== "public") fail("NOT_FOUND", "No such team.");
    const event = await eventOf(ctx, team.eventId);
    changesOpen(event);
    await requireJoinable(ctx, team.eventId, userId, true);
    await requireRoom(ctx, team, event.maxTeamSize);
    if ((await ctx.db.find(teamJoinRequests, { teamId })).some((r) => r.requesterId === userId && r.status === "pending")) fail("CONFLICT", "You already asked to join this team.");
    const id = await ctx.db.insert(teamJoinRequests, { teamId, eventId: team.eventId, requesterId: userId, ...defined({ message: clean(message) }), status: "pending", createdAt: Date.now() });
    await record(ctx, team.eventId, "team.join_requested", { teamId, requestId: id });
    notify(ctx, [team.leaderId], { type: "team.request", title: `Someone asked to join ${team.name}`, data: { teamId, requestId: id }, key: `request:${id}` });
    return id;
  },
});

export const decideRequest = app.mutation({
  access: "hackground.use",
  args: { requestId: s.string(), approve: s.boolean() },
  handler: async (ctx, { requestId, approve }) => {
    const req = await ctx.db.get(teamJoinRequests, requestId);
    if (!req) fail("NOT_FOUND", "No such request.");
    const { team, userId } = await requireTeamLeader(ctx, req.teamId);
    if (req.status !== "pending") fail("FAILED_PRECONDITION", `This request was already ${req.status}.`);
    const now = Date.now();
    if (approve) {
      const event = await eventOf(ctx, team.eventId);
      changesOpen(event);
      await requireJoinable(ctx, team.eventId, req.requesterId, false);
      await requireRoom(ctx, team, event.maxTeamSize);
    }
    await ctx.db.patch(teamJoinRequests, requestId, { status: approve ? "approved" : "rejected", decidedAt: now, decidedBy: userId });
    if (approve) await addMember(ctx, team, req.requesterId, "request");
    else await record(ctx, team.eventId, "team.join_rejected", { teamId: team.id, requestId });
    notify(ctx, [req.requesterId], { type: "team.update", title: approve ? `You joined ${team.name}` : `${team.name} declined your request`, data: { teamId: team.id }, key: `request-decided:${requestId}` });
  },
});

export const withdrawRequest = app.mutation({
  access: "hackground.use",
  args: { requestId: s.string() },
  handler: async (ctx, { requestId }) => {
    const req = await ctx.db.get(teamJoinRequests, requestId);
    if (!req || req.requesterId !== me(ctx)) fail("NOT_FOUND", "No such request.");
    if (req.status !== "pending") fail("FAILED_PRECONDITION", "Only a pending request can be withdrawn.");
    await ctx.db.patch(teamJoinRequests, requestId, { status: "withdrawn", decidedAt: Date.now() });
  },
});

// ---------------------------------------------------------------- membership changes

export const removeMember = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string(), userId: s.string() },
  handler: async (ctx, { teamId, userId }) => {
    const { team, members, userId: leader } = await requireTeamLeader(ctx, teamId);
    if (userId === leader) fail("INVALID_ARGUMENT", "Transfer leadership or leave the team instead.");
    changesOpen(await eventOf(ctx, team.eventId));
    const m = members.find((x) => x.userId === userId);
    if (!m) fail("NOT_FOUND", "That person is not on this team.");
    await ctx.db.patch(teamMemberships, m.id, { status: "removed", endedAt: Date.now(), endedBy: leader });
    await record(ctx, team.eventId, "team.member_removed", { teamId, userId });
    notify(ctx, [userId], { type: "team.update", title: `You were removed from ${team.name}`, data: { teamId }, key: `removed:${m.id}` });
  },
});

export const transferLeadership = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string(), userId: s.string() },
  handler: async (ctx, { teamId, userId }) => {
    const { team, members, membership } = await requireTeamLeader(ctx, teamId);
    const next = members.find((x) => x.userId === userId);
    if (!next || next.id === membership.id) fail("INVALID_ARGUMENT", "Choose another member of the team.");
    await ctx.db.patch(teamMemberships, membership.id, { role: "member" });
    await ctx.db.patch(teamMemberships, next.id, { role: "leader" });
    await ctx.db.patch(teams, teamId, { leaderId: userId, updatedAt: Date.now() });
    await record(ctx, team.eventId, "team.leader", { teamId, from: membership.userId, to: userId });
    notify(ctx, [userId], { type: "team.update", title: `You now lead ${team.name}`, data: { teamId }, key: `leader:${teamId}:${userId}:${Date.now()}` });
  },
});

export const leave = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string() },
  handler: async (ctx, { teamId }) => {
    const { team, members, membership, userId } = await requireTeamMember(ctx, teamId);
    changesOpen(await eventOf(ctx, team.eventId));
    if (members.length === 1) return disbandTeam(ctx, team, userId);
    if (team.leaderId === userId) fail("FAILED_PRECONDITION", "Hand leadership to another member before you leave.");
    await ctx.db.patch(teamMemberships, membership.id, { status: "left", endedAt: Date.now(), endedBy: userId });
    await record(ctx, team.eventId, "team.left", { teamId, userId });
  },
});

export const disband = app.mutation({
  access: "hackground.use",
  args: { teamId: s.string() },
  handler: async (ctx, { teamId }) => {
    const { team, userId } = await requireTeamLeader(ctx, teamId);
    changesOpen(await eventOf(ctx, team.eventId));
    await disbandTeam(ctx, team, userId);
  },
});

async function disbandTeam(ctx: MutationCtx, team: { id: string; eventId: string; name: string }, by: string) {
  const [sub] = await ctx.db.find(submissions, { teamId: team.id }, { limit: 1 });
  if (sub?.finalVersionId) fail("FAILED_PRECONDITION", "This team has submitted a project; it cannot be disbanded.");
  const now = Date.now();
  const members = await activeMembers(ctx, team.id);
  for (const m of members) await ctx.db.patch(teamMemberships, m.id, { status: m.userId === by ? "left" : "removed", endedAt: now, endedBy: by });
  for (const i of await ctx.db.find(teamInvitations, { teamId: team.id })) if (i.status === "pending") await ctx.db.patch(teamInvitations, i.id, { status: "revoked", respondedAt: now });
  for (const r of await ctx.db.find(teamJoinRequests, { teamId: team.id })) if (r.status === "pending") await ctx.db.patch(teamJoinRequests, r.id, { status: "rejected", decidedAt: now, decidedBy: by });
  await ctx.db.patch(teams, team.id, { status: "disbanded", disbandedAt: now, lookingForMembers: false, updatedAt: now });
  await record(ctx, team.eventId, "team.disbanded", { teamId: team.id });
  notify(ctx, members.map((m) => m.userId).filter((u) => u !== by), { type: "team.update", title: `${team.name} was disbanded`, data: { teamId: team.id }, key: `disband:${team.id}` });
}

// ---------------------------------------------------------------- reading

async function teamSummary(ctx: Ctx, team: NonNullable<Awaited<ReturnType<typeof ctx.db.get<typeof teams>>>>) {
  const members = await activeMembers(ctx, team.id);
  const names = await namesOf(ctx, members.map((m) => m.userId));
  const skills = new Set<string>();
  for (const m of members) {
    const [p] = await ctx.db.find(profiles, { userId: m.userId }, { limit: 1 });
    p?.skills.forEach((k) => skills.add(k));
  }
  const ch = team.challengeId ? await ctx.db.get(challenges, team.challengeId) : null;
  const [sub] = await ctx.db.find(submissions, { teamId: team.id }, { limit: 1 });
  return {
    id: team.id, eventId: team.eventId, name: team.name, description: team.description ?? null, logoBlobId: team.logoBlobId ?? null,
    visibility: team.visibility, lookingForMembers: team.lookingForMembers, desiredSkills: team.desiredSkills, status: team.status, solo: team.solo,
    leaderId: team.leaderId, challenge: ch ? { id: ch.id, title: ch.title } : null,
    members: members.map((m) => ({ userId: m.userId, name: names[m.userId]!, role: m.role, joinedAt: m.joinedAt })),
    skills: [...skills], submissionStatus: (sub?.status ?? "none") as typeof sub.status | "none",
  };
}

/** Team discovery for an event: public teams (and the caller's own), filterable. */
export const discover = app.query({
  access: "public",
  args: { eventId: s.string(), skill: s.optional(s.string({ maxLength: 40 })), challengeId: s.optional(s.string()), open: s.optional(s.boolean()) },
  handler: async (ctx, a) => {
    const { event, access } = await viewEvent(ctx, a.eventId);
    const mine = access.userId ? await activeTeamOf(ctx, a.eventId, access.userId) : null;
    const list = (await ctx.db.find(teams, { eventId: a.eventId })).filter((t) => t.status === "active" && (t.visibility === "public" || access.staff || t.id === mine?.teamId));
    const out = [];
    for (const t of list) {
      const sum = await teamSummary(ctx, t);
      const openSeats = Math.max(0, event.maxTeamSize - sum.members.length);
      if (a.open && (!t.lookingForMembers || openSeats === 0)) continue;
      if (a.challengeId && t.challengeId !== a.challengeId) continue;
      if (a.skill) {
        const k = a.skill.toLowerCase();
        if (![...sum.skills, ...t.desiredSkills].some((x) => x.toLowerCase().includes(k))) continue;
      }
      out.push({ ...sum, openSeats, mine: t.id === mine?.teamId });
    }
    out.sort((x, y) => Number(y.mine) - Number(x.mine) || y.openSeats - x.openSeats || (x.name < y.name ? -1 : 1));
    return { teams: out, maxTeamSize: event.maxTeamSize, minTeamSize: event.minTeamSize };
  },
});

/** One team: members see invitations and requests; others see the public profile of a public team. */
export const get = app.query({
  access: "public",
  args: { teamId: s.string() },
  handler: async (ctx, { teamId }) => {
    const team = await ctx.db.get(teams, teamId);
    if (!team) fail("NOT_FOUND", "No such team.");
    const { event, access } = await viewEvent(ctx, team.eventId);
    const members = await activeMembers(ctx, teamId);
    const isMember = access.userId !== null && members.some((m) => m.userId === access.userId);
    if (team.visibility === "private" && !isMember && !access.staff) fail("NOT_FOUND", "No such team.");
    const summary = await teamSummary(ctx, team);
    let inside = null;
    if (isMember || access.staff) {
      const invs = (await ctx.db.find(teamInvitations, { teamId })).filter((i) => i.status === "pending");
      const reqs = (await ctx.db.find(teamJoinRequests, { teamId })).filter((r) => r.status === "pending");
      const names = await namesOf(ctx, [...invs.map((i) => i.inviteeId), ...reqs.map((r) => r.requesterId)]);
      const now = Date.now();
      inside = {
        invitations: invs.map((i) => ({ id: i.id, inviteeId: i.inviteeId, name: names[i.inviteeId]!, expiresAt: i.expiresAt, expired: i.expiresAt <= now, createdAt: i.createdAt })),
        requests: reqs.map((r) => ({ id: r.id, requesterId: r.requesterId, name: names[r.requesterId]!, message: r.message ?? null, createdAt: r.createdAt })),
      };
    }
    const myRequest = access.userId && !isMember ? (await ctx.db.find(teamJoinRequests, { teamId })).find((r) => r.requesterId === access.userId && r.status === "pending") ?? null : null;
    return {
      team: summary, event: { id: event.id, slug: event.slug, name: event.name, status: event.status, maxTeamSize: event.maxTeamSize, minTeamSize: event.minTeamSize, teamFormationDeadline: event.teamFormationDeadline ?? null },
      isMember, isLeader: access.userId === team.leaderId, inside, myRequestId: myRequest?.id ?? null,
      canJoin: Boolean(access.approved && !isMember && team.visibility === "public" && team.status === "active" && !(await activeTeamOf(ctx, team.eventId, access.userId!))),
    };
  },
});

/** The caller's teams, invitations and join requests across events. */
export const mine = app.query({
  access: "hackground.use",
  handler: async (ctx) => {
    const userId = me(ctx);
    const ms = (await ctx.db.find(teamMemberships, { userId })).filter((m) => m.status === "active");
    const out = [];
    for (const m of ms) {
      const t = await ctx.db.get(teams, m.teamId);
      const e = t ? await ctx.db.get(events, t.eventId) : null;
      if (t && e) out.push({ ...(await teamSummary(ctx, t)), event: { id: e.id, slug: e.slug, name: e.name, status: e.status, submissionDeadline: e.submissionDeadline, minTeamSize: e.minTeamSize, maxTeamSize: e.maxTeamSize } });
    }
    const now = Date.now();
    const invitations = [];
    for (const i of await ctx.db.find(teamInvitations, { inviteeId: userId })) {
      if (i.status !== "pending") continue;
      const t = await ctx.db.get(teams, i.teamId);
      const e = await ctx.db.get(events, i.eventId);
      const names = await namesOf(ctx, [i.invitedBy]);
      invitations.push({ id: i.id, teamId: i.teamId, teamName: t?.name ?? "", eventName: e?.name ?? "", eventSlug: e?.slug ?? "", invitedBy: names[i.invitedBy]!, message: i.message ?? null, expiresAt: i.expiresAt, expired: i.expiresAt <= now });
    }
    const requests = [];
    for (const r of await ctx.db.find(teamJoinRequests, { requesterId: userId })) {
      if (r.status !== "pending") continue;
      const t = await ctx.db.get(teams, r.teamId);
      requests.push({ id: r.id, teamId: r.teamId, teamName: t?.name ?? "", createdAt: r.createdAt });
    }
    return { teams: out, invitations, requests };
  },
});

