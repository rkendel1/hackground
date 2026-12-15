/**
 * Event and platform analytics. Aggregates only: no list of people, no free-text answers, and no demographic data
 * beyond what registration collected for eligibility (country), shown only as counts.
 */
import { s } from "@feltdb/feltkit";
import {
  app, events, registrations, teams, teamMemberships, challenges, challengeBookmarks, submissions, judgeAssignments, awards, winners, profiles,
  organizations, announcements,
} from "./app.js";
import { requireOrganizer, requirePlatformAdmin } from "./_access.js";

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

export const event = app.query({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    await requireOrganizer(ctx, eventId);
    const regs = await ctx.db.find(registrations, { eventId });
    const approved = regs.filter((r) => r.status === "approved");
    const byDay = new Map<string, number>();
    for (const r of regs.sort((a, b) => a.createdAt - b.createdAt)) byDay.set(day(r.createdAt), (byDay.get(day(r.createdAt)) ?? 0) + 1);
    let running = 0;
    const registrationsOverTime = [...byDay.entries()].map(([d, n]) => ({ day: d, count: n, cumulative: (running += n) }));

    const skills = new Map<string, number>();
    const experience = new Map<string, number>();
    for (const r of approved) {
      const [p] = await ctx.db.find(profiles, { userId: r.userId }, { limit: 1 });
      for (const k of p?.skills ?? []) skills.set(k, (skills.get(k) ?? 0) + 1);
      if (p) experience.set(p.experience, (experience.get(p.experience) ?? 0) + 1);
    }
    const countries = new Map<string, number>();
    for (const r of approved) if (r.country) countries.set(r.country, (countries.get(r.country) ?? 0) + 1);

    const ts = (await ctx.db.find(teams, { eventId })).filter((t) => t.status === "active");
    const members = (await ctx.db.find(teamMemberships, { eventId })).filter((m) => m.status === "active");
    const inTeams = new Set(members.map((m) => m.userId));
    const chs = await ctx.db.find(challenges, { eventId });
    const subs = await ctx.db.find(submissions, { eventId });
    const assigns = (await ctx.db.find(judgeAssignments, { eventId })).filter((a) => a.status !== "removed");
    const aw = await ctx.db.find(awards, { eventId });
    const ws = await ctx.db.find(winners, { eventId });
    const bookmarks = await ctx.db.find(challengeBookmarks, {});
    const top = (m: Map<string, number>, n = 12) => [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n).map(([label, value]) => ({ label, value }));
    return {
      registrationsOverTime,
      registrationStatus: ["approved", "pending", "waitlisted", "rejected", "withdrawn"].map((st) => ({ label: st, value: regs.filter((r) => r.status === st).length })),
      skills: top(skills),
      experience: top(experience),
      countries: top(countries),
      teamFormation: { approved: approved.length, inTeams: approved.filter((r) => inTeams.has(r.userId)).length, teams: ts.length, averageSize: ts.length ? Math.round((members.length / ts.length) * 10) / 10 : 0 },
      challengePopularity: chs.map((c) => ({ label: c.title, teams: ts.filter((t) => t.challengeId === c.id).length, bookmarks: bookmarks.filter((b) => b.challengeId === c.id).length })),
      submissionRate: { teams: ts.length, submitted: subs.filter((x) => x.finalVersionId).length, drafts: subs.filter((x) => !x.finalVersionId).length },
      judging: { assignments: assigns.length, submitted: assigns.filter((a) => a.status === "submitted").length },
      awards: aw.map((a) => ({ label: a.title, kind: a.kind, winners: ws.filter((w) => w.awardId === a.id).length })),
      engagement: { announcements: await ctx.db.count(announcements, { eventId }), bookmarks: bookmarks.filter((b) => b.eventId === eventId).length },
    };
  },
});

export const platform = app.query({
  access: "platform.admin",
  handler: async (ctx) => {
    requirePlatformAdmin(ctx);
    const evs = await ctx.db.find(events, {});
    const orgs = await ctx.db.find(organizations, {});
    const regs = await ctx.db.find(registrations, {});
    const subs = await ctx.db.find(submissions, {});
    const byStatus = new Map<string, number>();
    for (const e of evs) byStatus.set(e.status, (byStatus.get(e.status) ?? 0) + 1);
    const out = [];
    for (const e of evs.sort((a, b) => b.createdAt - a.createdAt)) {
      const org = orgs.find((o) => o.id === e.organizationId);
      out.push({ id: e.id, slug: e.slug, name: e.name, status: e.status, visibility: e.visibility, organization: org?.name ?? "", organizationStatus: org?.status ?? "active", participants: regs.filter((r) => r.eventId === e.id && r.status === "approved").length, createdAt: e.createdAt });
    }
    return {
      totals: { organizations: orgs.length, events: evs.length, registrations: regs.filter((r) => r.status === "approved").length, people: await ctx.db.count(profiles, {}), submissions: subs.filter((x) => x.finalVersionId).length, teams: await ctx.db.count(teams, {}) },
      eventsByStatus: [...byStatus.entries()].map(([label, value]) => ({ label, value })),
      organizations: orgs.map((o) => ({ id: o.id, name: o.name, slug: o.slug, status: o.status, events: evs.filter((e) => e.organizationId === o.id).length, createdAt: o.createdAt })),
      events: out,
    };
  },
});
