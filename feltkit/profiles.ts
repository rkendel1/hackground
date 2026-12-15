import { fail, s } from "@feltdb/feltkit";
import { app, profiles, registrations, teamMemberships, teams, winners, events, awards } from "./app.js";
import { me, viewEvent, activeTeamOf } from "./_access.js";
import { clean, cleanList, safeUrl, storeBlob } from "./_util.js";

const EXPERIENCE = ["beginner", "intermediate", "advanced", "expert"] as const;

/** The signed-in person's profile (null until they save one) and their hackathon history. */
export const mine = app.query({
  access: "hackground.use",
  handler: async (ctx) => {
    const userId = me(ctx);
    const [profile] = await ctx.db.find(profiles, { userId }, { limit: 1 });
    return { userId, profile: profile ?? null };
  },
});

export const save = app.mutation({
  access: "hackground.use",
  args: {
    displayName: s.string({ minLength: 1, maxLength: 80 }),
    bio: s.optional(s.string({ maxLength: 2000 })),
    skills: s.array(s.string({ maxLength: 40 })),
    interests: s.array(s.string({ maxLength: 40 })),
    experience: s.enum(EXPERIENCE),
    portfolioUrl: s.optional(s.string({ maxLength: 500 })),
    githubUrl: s.optional(s.string({ maxLength: 500 })),
    linkedinUrl: s.optional(s.string({ maxLength: 500 })),
  },
  handler: async (ctx, a) => {
    const userId = me(ctx);
    const now = Date.now();
    const fields = {
      displayName: a.displayName.trim(),
      bio: clean(a.bio),
      skills: cleanList(a.skills),
      interests: cleanList(a.interests),
      experience: a.experience,
      portfolioUrl: safeUrl(a.portfolioUrl, "Portfolio"),
      githubUrl: safeUrl(a.githubUrl, "GitHub"),
      linkedinUrl: safeUrl(a.linkedinUrl, "LinkedIn"),
      updatedAt: now,
    };
    if (!fields.displayName) fail("INVALID_ARGUMENT", "Your name cannot be blank.");
    const [p] = await ctx.db.find(profiles, { userId }, { limit: 1 });
    if (p) await ctx.db.patch(profiles, p.id, fields);
    else await ctx.db.insert(profiles, { userId, ...fields, createdAt: now });
    return userId;
  },
});

export const setAvatar = app.mutation({
  access: "hackground.use",
  args: { name: s.string({ maxLength: 200 }), contentType: s.string({ maxLength: 120 }), dataBase64: s.string() },
  quota: { per: "principal", limit: 20, windowMs: 60_000 },
  handler: async (ctx, a) => {
    const userId = me(ctx);
    const [p] = await ctx.db.find(profiles, { userId }, { limit: 1 });
    if (!p) fail("FAILED_PRECONDITION", "Save your profile first.");
    const blob = await storeBlob(ctx, { purpose: "avatar", scope: `user:${userId}`, imageOnly: true, ...a });
    await ctx.db.patch(profiles, p.id, { avatarBlobId: blob.id, updatedAt: Date.now() });
    return blob.id;
  },
});

/**
 * A person's public profile, with the hackathons they took part in and their awards. Signed-in people only;
 * nothing here is private (the person chose what to show), and private events are left out.
 */
export const get = app.query({
  access: "hackground.use",
  args: { userId: s.string() },
  handler: async (ctx, { userId }) => {
    const [profile] = await ctx.db.find(profiles, { userId }, { limit: 1 });
    if (!profile) fail("NOT_FOUND", "No such person.");
    const regs = (await ctx.db.find(registrations, { userId })).filter((r) => r.status === "approved");
    const history = [];
    for (const r of regs) {
      const ev = await ctx.db.get(events, r.eventId);
      if (!ev || ev.visibility === "private" || ev.status === "draft") continue;
      const tm = await activeTeamOf(ctx, ev.id, userId);
      const team = tm ? await ctx.db.get(teams, tm.teamId) : null;
      history.push({ eventId: ev.id, slug: ev.slug, name: ev.name, status: ev.status, startsAt: ev.startsAt, teamName: team?.name ?? null });
    }
    const won = [];
    for (const w of await ctx.db.find(winners, {})) {
      if (!w.memberIds.includes(userId)) continue;
      const ev = await ctx.db.get(events, w.eventId);
      if (!ev || (ev.status !== "results_published" && ev.status !== "archived") || ev.visibility === "private") continue;
      const aw = await ctx.db.get(awards, w.awardId);
      won.push({ eventName: ev.name, slug: ev.slug, award: aw?.title ?? "Award", projectName: w.projectName, teamName: w.teamName });
    }
    return { profile, history, awards: won };
  },
});

/** Find people by name, for adding organizers, staff and judges. */
export const search = app.query({
  access: "hackground.use",
  args: { text: s.string({ minLength: 1, maxLength: 80 }) },
  handler: async (ctx, { text }) => {
    const q = text.trim().toLowerCase();
    const all = await ctx.db.find(profiles, {});
    return all
      .filter((p) => p.displayName.toLowerCase().includes(q) || p.userId.toLowerCase() === q)
      .slice(0, 20)
      .map((p) => ({ userId: p.userId, displayName: p.displayName, skills: p.skills, avatarBlobId: p.avatarBlobId ?? null }));
  },
});

/**
 * Participants of an event who are not on a team yet, for team building: visible to the event's approved
 * participants and staff only. With `suggest`, ordered by how well their skills complement the caller's team
 * (deterministic: desired skills they have, then skills the team lacks, then experience), not by a model.
 */
export const available = app.query({
  access: "hackground.use",
  args: { eventId: s.string(), skill: s.optional(s.string({ maxLength: 40 })) },
  handler: async (ctx, { eventId, skill }) => {
    const { access } = await viewEvent(ctx, eventId);
    if (!access.approved && !access.staff) fail("FORBIDDEN", "Register for this event to see who is looking for a team.");
    const approved = (await ctx.db.find(registrations, { eventId })).filter((r) => r.status === "approved");
    const myTm = access.userId ? await activeTeamOf(ctx, eventId, access.userId) : null;
    const myTeam = myTm ? await ctx.db.get(teams, myTm.teamId) : null;
    const teamSkills = new Set<string>();
    if (myTm) {
      for (const m of (await ctx.db.find(teamMemberships, { teamId: myTm.teamId })).filter((x) => x.status === "active")) {
        const [p] = await ctx.db.find(profiles, { userId: m.userId }, { limit: 1 });
        p?.skills.forEach((k) => teamSkills.add(k.toLowerCase()));
      }
    }
    const desired = new Set((myTeam?.desiredSkills ?? []).map((k) => k.toLowerCase()));
    const levels = { beginner: 0, intermediate: 1, advanced: 2, expert: 3 } as const;
    const out = [];
    for (const r of approved) {
      if (r.userId === access.userId) continue;
      if (await activeTeamOf(ctx, eventId, r.userId)) continue;
      const [p] = await ctx.db.find(profiles, { userId: r.userId }, { limit: 1 });
      const skills = p?.skills ?? [];
      if (skill && !skills.some((k) => k.toLowerCase() === skill.toLowerCase())) continue;
      const lower = skills.map((k) => k.toLowerCase());
      const wanted = lower.filter((k) => desired.has(k));
      const fresh = lower.filter((k) => !teamSkills.has(k));
      const score = wanted.length * 3 + fresh.length + (p ? levels[p.experience] * 0.5 : 0);
      out.push({ userId: r.userId, displayName: p?.displayName ?? r.userId, skills, interests: p?.interests ?? [], experience: p?.experience ?? null, avatarBlobId: p?.avatarBlobId ?? null, match: { score, wanted: skills.filter((k) => desired.has(k.toLowerCase())) } });
    }
    out.sort((a, b) => b.match.score - a.match.score || (a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : 0));
    return out;
  },
});
