import { app, events, registrations, eventMemberships, judges, orgMemberships, teams, submissions, winners, awards, announcements, organizations, judgeAssignments } from "./app.js";
import { me, eventAccess, activeTeamOf, activeMembers } from "./_access.js";

/**
 * My Events: every event the caller takes part in (participant, organizer, staff, mentor, judge), with their
 * registration, team, submission and what is due next; recent announcements that reach them; their awards.
 */
export const mine = app.query({
  access: "hackground.use",
  handler: async (ctx) => {
    const userId = me(ctx);
    const ids = new Set<string>();
    for (const r of await ctx.db.find(registrations, { userId })) if (r.status !== "withdrawn") ids.add(r.eventId);
    for (const m of await ctx.db.find(eventMemberships, { userId })) if (m.status === "active") ids.add(m.eventId);
    for (const j of await ctx.db.find(judges, { userId })) if (j.status === "active") ids.add(j.eventId);
    for (const om of await ctx.db.find(orgMemberships, { userId })) {
      if (om.status !== "active") continue;
      for (const e of await ctx.db.find(events, { organizationId: om.organizationId })) ids.add(e.id);
    }
    const items = [];
    const news = [];
    for (const id of ids) {
      const e = await ctx.db.get(events, id);
      if (!e) continue;
      const access = await eventAccess(ctx, e);
      const org = await ctx.db.get(organizations, e.organizationId);
      const tm = await activeTeamOf(ctx, id, userId);
      const team = tm ? await ctx.db.get(teams, tm.teamId) : null;
      const [sub] = team ? await ctx.db.find(submissions, { teamId: team.id }, { limit: 1 }) : [];
      const roles = [access.organizer && "organizer", access.staff && !access.organizer && "staff", access.mentor && "mentor", access.judge && "judge", access.registration && access.registration.status !== "rejected" && "participant"].filter(Boolean) as string[];
      const pendingJudging = access.judge ? (await ctx.db.find(judgeAssignments, { judgeUserId: userId })).filter((a) => a.eventId === id && (a.status === "assigned" || a.status === "in_progress")).length : 0;
      items.push({
        id: e.id, slug: e.slug, name: e.name, tagline: e.tagline ?? null, status: e.status, format: e.format, organization: org?.name ?? "",
        startsAt: e.startsAt, endsAt: e.endsAt, submissionDeadline: e.submissionDeadline, registrationClosesAt: e.registrationClosesAt ?? null,
        teamFormationDeadline: e.teamFormationDeadline ?? null, judgingEndsAt: e.judgingEndsAt ?? null, winnersAnnouncedAt: e.winnersAnnouncedAt ?? null,
        coverBlobId: e.coverBlobId ?? null, accentColor: e.accentColor ?? org?.accentColor ?? null,
        roles, registration: access.registration?.status ?? null,
        team: team ? { id: team.id, name: team.name, members: (await activeMembers(ctx, team.id)).length, leader: team.leaderId === userId } : null,
        submission: sub ? { status: sub.status, versionCount: sub.versionCount, lastSubmittedAt: sub.lastSubmittedAt ?? null, revisionDeadline: sub.revisionDeadline ?? null } : null,
        pendingJudging,
      });
      for (const a of await ctx.db.find(announcements, { eventId: id })) {
        if (a.status !== "published") continue;
        const forMe = access.staff || a.audience === "everyone" || (a.audience === "participants" && access.approved) || (a.audience === "judges" && access.judge) || (a.audience === "mentors" && access.mentor) || (a.audience === "teams" && tm && a.teamIds.includes(tm.teamId));
        if (forMe) news.push({ id: a.id, eventName: e.name, eventSlug: e.slug, title: a.title, body: a.body, publishedAt: a.publishedAt ?? a.publishAt });
      }
    }
    const achievements = [];
    for (const w of await ctx.db.find(winners, {})) {
      if (!w.memberIds.includes(userId)) continue;
      const e = await ctx.db.get(events, w.eventId);
      if (!e || (e.status !== "results_published" && e.status !== "archived")) continue;
      const a = await ctx.db.get(awards, w.awardId);
      achievements.push({ award: a?.title ?? "", prize: a?.prize ?? null, eventName: e.name, eventSlug: e.slug, projectName: w.projectName, teamName: w.teamName, at: e.resultsPublishedAt ?? w.decidedAt });
    }
    const order: Record<string, number> = { in_progress: 0, registration_open: 1, submissions_closed: 2, judging: 3, published: 4, draft: 5, results_published: 6, archived: 7 };
    items.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.startsAt - b.startsAt);
    news.sort((a, b) => b.publishedAt - a.publishedAt);
    return { events: items, announcements: news.slice(0, 8), achievements };
  },
});
