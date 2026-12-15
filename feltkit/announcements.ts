import { fail, s } from "@feltdb/feltkit";
import type { MutationCtx } from "@feltdb/feltkit";
import { app, announcements, events, registrations, eventMemberships, judges, orgMemberships, teamMemberships } from "./app.js";
import { me, requireOrganizer, viewEvent, eventAccess, activeTeamOf, type Ctx, type EventAccess } from "./_access.js";
import { notify, record } from "./_util.js";
import { namesOf } from "./_people.js";

type Audience = "everyone" | "participants" | "teams" | "judges" | "mentors" | "staff";

/** Who an announcement reaches, resolved from current memberships at publication. */
async function recipients(ctx: Ctx, a: { eventId: string; audience: Audience; teamIds: string[] }, organizationId: string): Promise<string[]> {
  const out = new Set<string>();
  const participants = async () => (await ctx.db.find(registrations, { eventId: a.eventId })).filter((r) => r.status === "approved").forEach((r) => out.add(r.userId));
  const judgesOf = async () => (await ctx.db.find(judges, { eventId: a.eventId })).filter((j) => j.status === "active").forEach((j) => out.add(j.userId));
  const roleOf = async (role: string) => (await ctx.db.find(eventMemberships, { eventId: a.eventId })).filter((m) => m.status === "active" && m.role === role).forEach((m) => out.add(m.userId));
  const staff = async () => {
    await roleOf("organizer");
    await roleOf("staff");
    (await ctx.db.find(orgMemberships, { organizationId })).filter((m) => m.status === "active").forEach((m) => out.add(m.userId));
  };
  switch (a.audience) {
    case "everyone": await participants(); await judgesOf(); await roleOf("mentor"); await staff(); break;
    case "participants": await participants(); break;
    case "teams": for (const teamId of a.teamIds) (await ctx.db.find(teamMemberships, { teamId })).filter((m) => m.status === "active").forEach((m) => out.add(m.userId)); break;
    case "judges": await judgesOf(); break;
    case "mentors": await roleOf("mentor"); break;
    case "staff": await staff(); break;
  }
  return [...out];
}

/** Whether the caller is in an announcement's audience. Organizers and staff see every announcement. */
async function reaches(ctx: Ctx, a: { audience: Audience; teamIds: string[]; eventId: string }, access: EventAccess): Promise<boolean> {
  if (access.staff) return true;
  switch (a.audience) {
    case "everyone": return access.approved || access.judge || access.mentor;
    case "participants": return access.approved;
    case "teams": {
      const tm = access.userId ? await activeTeamOf(ctx, a.eventId, access.userId) : null;
      return Boolean(tm && a.teamIds.includes(tm.teamId));
    }
    case "judges": return access.judge;
    case "mentors": return access.mentor;
    case "staff": return false;
  }
}

async function deliver(ctx: MutationCtx, id: string) {
  const a = (await ctx.db.get(announcements, id))!;
  const event = (await ctx.db.get(events, a.eventId))!;
  const now = Date.now();
  await ctx.db.patch(announcements, id, { status: "published", publishedAt: now });
  notify(ctx, await recipients(ctx, a, event.organizationId), { type: "announcement", title: `${event.name}: ${a.title}`, body: a.body.slice(0, 500), data: { eventId: event.id, slug: event.slug, announcementId: id }, key: `announcement:${id}` });
  await record(ctx, a.eventId, "announcement.published", { announcementId: id, audience: a.audience });
}

export const create = app.mutation({
  access: "hackground.use",
  args: {
    eventId: s.string(),
    title: s.string({ minLength: 1, maxLength: 140 }),
    body: s.string({ minLength: 1, maxLength: 8000 }),
    audience: s.enum(["everyone", "participants", "teams", "judges", "mentors", "staff"]),
    teamIds: s.array(s.string()),
    publishAt: s.optional(s.number()),
  },
  quota: { per: "principal", limit: 60, windowMs: 3_600_000 },
  handler: async (ctx, a) => {
    await requireOrganizer(ctx, a.eventId);
    if (a.audience === "teams" && !a.teamIds.length) fail("INVALID_ARGUMENT", "Choose at least one team.");
    const now = Date.now();
    const scheduled = a.publishAt !== undefined && a.publishAt > now + 30_000;
    const id = await ctx.db.insert(announcements, {
      eventId: a.eventId, title: a.title.trim(), body: a.body.trim(), audience: a.audience, teamIds: a.audience === "teams" ? a.teamIds : [],
      status: "scheduled", publishAt: scheduled ? a.publishAt! : now, createdBy: me(ctx), createdAt: now,
    });
    if (scheduled) {
      ctx.afterCommit.jobs.enqueue("announcement.release", { announcementId: id }, { runAt: new Date(a.publishAt!).toISOString() });
      await record(ctx, a.eventId, "announcement.scheduled", { announcementId: id, publishAt: a.publishAt });
    } else await deliver(ctx, id);
    return id;
  },
});

/** Run by the announcement.release job at the scheduled time (as the organizer who scheduled it). */
export const release = app.mutation({
  access: "hackground.use",
  args: { announcementId: s.string() },
  handler: async (ctx, { announcementId }) => {
    const a = await ctx.db.get(announcements, announcementId);
    if (!a || a.status !== "scheduled") return { released: false };
    await requireOrganizer(ctx, a.eventId);
    if (a.publishAt > Date.now() + 60_000) fail("FAILED_PRECONDITION", "Not due yet.", );
    await deliver(ctx, announcementId);
    return { released: true };
  },
});

export const cancel = app.mutation({
  access: "hackground.use",
  args: { announcementId: s.string() },
  handler: async (ctx, { announcementId }) => {
    const a = await ctx.db.get(announcements, announcementId);
    if (!a) fail("NOT_FOUND", "No such announcement.");
    await requireOrganizer(ctx, a.eventId);
    if (a.status !== "scheduled") fail("FAILED_PRECONDITION", "Only a scheduled announcement can be cancelled.");
    await ctx.db.patch(announcements, announcementId, { status: "cancelled" });
  },
});

/** An event's announcements that reach the caller (organizers: all of them, scheduled ones too). */
export const forEvent = app.query({
  access: "public",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { access } = await viewEvent(ctx, eventId);
    const list = (await ctx.db.find(announcements, { eventId })).sort((a, b) => b.publishAt - a.publishAt);
    const out = [];
    for (const a of list) {
      if (a.status !== "published" && !access.organizer) continue;
      if (!(await reaches(ctx, a, access))) continue;
      out.push(a);
    }
    const names = await namesOf(ctx, out.map((a) => a.createdBy));
    return out.map((a) => ({ id: a.id, title: a.title, body: a.body, audience: a.audience, status: a.status, publishAt: a.publishAt, publishedAt: a.publishedAt ?? null, by: names[a.createdBy]!, teamIds: a.teamIds }));
  },
});

void eventAccess;
