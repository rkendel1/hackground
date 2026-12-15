/**
 * Resource authorization: what a caller may do to a given organization, event, team or submission, decided from
 * stored memberships on every call. FeltKit's roles (app.ts) only admit a caller to a function; these rules decide
 * the rest. Every handler calls them, so a hidden button is never the only thing in the way.
 *
 * Reads made here are part of the calling function's read set: a mutation that relied on a membership fails with
 * CONFLICT if the membership changes before it commits, and a live query re-runs (and is then refused) when access
 * is revoked.
 *
 * Private things a caller may not see are NOT_FOUND, not FORBIDDEN, so their existence does not leak.
 */
import { fail } from "@feltdb/feltkit";
import type { QueryCtx, MutationCtx } from "@feltdb/feltkit";
import {
  events, eventMemberships, judges, judgeAssignments, organizations, orgMemberships, registrations, submissions,
  teamMemberships, teams, winners,
} from "./app.js";
import { isListed, type EventStatus } from "../shared/lifecycle.js";

export type Ctx = QueryCtx | MutationCtx;

export function me(ctx: Ctx): string {
  return ctx.auth.requirePrincipal().id;
}

export function maybeMe(ctx: Ctx): string | null {
  return ctx.auth.principal?.id ?? null;
}

export function isPlatformAdmin(ctx: Ctx): boolean {
  return ctx.auth.principal !== null && ctx.auth.has("platform.admin");
}

export function requirePlatformAdmin(ctx: Ctx): void {
  if (!isPlatformAdmin(ctx)) fail("FORBIDDEN", "Only platform administrators can do that.");
}

// ---------------------------------------------------------------- organizations

export async function orgRole(ctx: Ctx, organizationId: string, userId = maybeMe(ctx)): Promise<"owner" | "organizer" | "staff" | null> {
  if (!userId) return null;
  const [m] = await ctx.db.find(orgMemberships, { organizationId, userId }, { limit: 1 });
  return m && m.status === "active" ? m.role : null;
}

export async function requireOrg(ctx: Ctx, organizationId: string, roles: Array<"owner" | "organizer" | "staff">) {
  const org = await ctx.db.get(organizations, organizationId);
  if (!org) fail("NOT_FOUND", "No such organization.");
  const role = await orgRole(ctx, organizationId);
  if (!role && !isPlatformAdmin(ctx)) fail("NOT_FOUND", "No such organization.");
  if (!isPlatformAdmin(ctx) && !roles.includes(role!)) fail("FORBIDDEN", `This needs the ${roles.join(" or ")} role in ${org.name}.`);
  return { org, role };
}

// ---------------------------------------------------------------- events

export interface EventAccess {
  userId: string | null;
  admin: boolean;
  orgRole: "owner" | "organizer" | "staff" | null;
  /** May configure the event, decide registrations, run judging and results. */
  organizer: boolean;
  /** Event operations: sees registrations, teams and submissions; answers questions. */
  staff: boolean;
  mentor: boolean;
  judge: boolean;
  judgeId: string | null;
  registration: { id: string; status: string } | null;
  approved: boolean;
  /** May see the event at all. */
  canView: boolean;
}

export async function eventAccess(ctx: Ctx, event: { id: string; organizationId: string; status: EventStatus; visibility: string }): Promise<EventAccess> {
  const userId = maybeMe(ctx);
  const admin = isPlatformAdmin(ctx);
  const role = await orgRole(ctx, event.organizationId, userId);
  let eventRoles: string[] = [];
  let judgeId: string | null = null;
  let registration: EventAccess["registration"] = null;
  if (userId) {
    eventRoles = (await ctx.db.find(eventMemberships, { eventId: event.id, userId })).filter((m) => m.status === "active").map((m) => m.role);
    const [j] = await ctx.db.find(judges, { eventId: event.id, userId }, { limit: 1 });
    judgeId = j && j.status === "active" ? j.id : null;
    const [r] = await ctx.db.find(registrations, { eventId: event.id, userId }, { limit: 1 });
    registration = r ? { id: r.id, status: r.status } : null;
  }
  const organizer = role === "owner" || role === "organizer" || eventRoles.includes("organizer");
  const staff = organizer || role === "staff" || eventRoles.includes("staff");
  const mentor = eventRoles.includes("mentor");
  const approved = registration?.status === "approved";
  const insider = admin || staff || mentor || judgeId !== null || (registration !== null && registration.status !== "rejected");
  // A suspended organization's events are visible only to the people already involved in them.
  const org = await ctx.db.get(organizations, event.organizationId);
  const canView = insider || (org?.status === "active" && isListed(event.status) && event.visibility !== "private");
  return { userId, admin, orgRole: role, organizer: organizer || admin, staff: staff || admin, mentor, judge: judgeId !== null, judgeId, registration, approved, canView };
}

/** The event, if the caller may see it; NOT_FOUND otherwise. */
export async function viewEvent(ctx: Ctx, eventId: string) {
  const event = await ctx.db.get(events, eventId);
  if (!event) fail("NOT_FOUND", "No such event.");
  const access = await eventAccess(ctx, event);
  if (!access.canView) fail("NOT_FOUND", "No such event.");
  return { event, access };
}

/** Someone with no part in an event is told nothing about its records (NOT_FOUND); someone involved is told why not. */
function refuse(access: { staff: boolean; mentor: boolean; judge: boolean; registration: unknown }, message: string): never {
  if (!access.staff && !access.mentor && !access.judge && !access.registration) fail("NOT_FOUND", "Not found.");
  fail("FORBIDDEN", message);
}

export async function requireOrganizer(ctx: Ctx, eventId: string) {
  const { event, access } = await viewEvent(ctx, eventId);
  if (!access.organizer) refuse(access, "Only this event's organizers can do that.");
  return { event, access };
}

export async function requireStaff(ctx: Ctx, eventId: string) {
  const { event, access } = await viewEvent(ctx, eventId);
  if (!access.staff) refuse(access, "Only this event's organizers and staff can see that.");
  return { event, access };
}

// ---------------------------------------------------------------- teams

export async function activeTeamOf(ctx: Ctx, eventId: string, userId: string) {
  const ms = await ctx.db.find(teamMemberships, { eventId, userId });
  return ms.find((m) => m.status === "active") ?? null;
}

export async function activeMembers(ctx: Ctx, teamId: string) {
  return (await ctx.db.find(teamMemberships, { teamId })).filter((m) => m.status === "active");
}

/** The caller's active membership of the team; NOT_FOUND for a private team they are not on. */
export async function requireTeamMember(ctx: Ctx, teamId: string) {
  const userId = me(ctx);
  const team = await ctx.db.get(teams, teamId);
  if (!team) fail("NOT_FOUND", "No such team.");
  const members = await activeMembers(ctx, teamId);
  const membership = members.find((m) => m.userId === userId);
  if (!membership) fail(team.visibility === "public" ? "FORBIDDEN" : "NOT_FOUND", team.visibility === "public" ? "Only members of this team can do that." : "No such team.");
  return { team, membership, members, userId };
}

export async function requireTeamLeader(ctx: Ctx, teamId: string) {
  const r = await requireTeamMember(ctx, teamId);
  if (r.team.leaderId !== r.userId) fail("FORBIDDEN", "Only the team leader can do that.");
  return r;
}

// ---------------------------------------------------------------- submissions

export type SubmissionView = "team" | "staff" | "judge" | "public";

/**
 * How the caller may see a team's submission, or null. Judges see only submissions they are assigned to (any
 * assignment that was not removed); the public sees a submission only once results are published, when the team made
 * it public and either the event shows projects or the project won an award.
 */
export async function submissionView(
  ctx: Ctx,
  event: { id: string; organizationId: string; status: EventStatus; visibility: string; projectsPublic: boolean },
  submission: { id: string; teamId: string; visibility: string; finalVersionId?: string },
  access?: EventAccess,
): Promise<SubmissionView | null> {
  const a = access ?? (await eventAccess(ctx, event));
  if (a.userId) {
    const members = await activeMembers(ctx, submission.teamId);
    if (members.some((m) => m.userId === a.userId)) return "team";
  }
  if (a.staff) return "staff";
  if (a.userId && a.judge) {
    const assigned = (await ctx.db.find(judgeAssignments, { submissionId: submission.id })).some(
      (x) => x.judgeUserId === a.userId && x.status !== "removed",
    );
    if (assigned) return "judge";
  }
  if (!a.canView) return null;
  if ((event.status === "results_published" || event.status === "archived") && submission.visibility === "public" && submission.finalVersionId) {
    if (event.projectsPublic) return "public";
    if ((await ctx.db.find(winners, { teamId: submission.teamId }, { limit: 1 })).length) return "public";
  }
  return null;
}

export async function getSubmissionForTeam(ctx: Ctx, teamId: string) {
  const [sub] = await ctx.db.find(submissions, { teamId }, { limit: 1 });
  return sub ?? null;
}
