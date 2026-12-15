import { fail, s } from "@feltdb/feltkit";
import { app, challenges, challengeBookmarks, challengeDocuments, tracks, teams, events, registrations, CHALLENGE_TYPES } from "./app.js";
import { me, viewEvent, requireOrganizer, type Ctx } from "./_access.js";
import { clean, defined, record, safeUrl, storeBlob } from "./_util.js";

const link = s.object({ label: s.string({ minLength: 1, maxLength: 120 }), url: s.string({ minLength: 1, maxLength: 500 }) });

const fields = {
  trackId: s.optional(s.string()),
  title: s.string({ minLength: 2, maxLength: 140 }),
  summary: s.string({ maxLength: 400 }),
  type: s.enum(CHALLENGE_TYPES),
  problemStatement: s.optional(s.string({ maxLength: 10000 })),
  background: s.optional(s.string({ maxLength: 10000 })),
  targetAudience: s.optional(s.string({ maxLength: 2000 })),
  desiredOutcomes: s.optional(s.string({ maxLength: 4000 })),
  technicalRequirements: s.optional(s.string({ maxLength: 4000 })),
  constraints: s.optional(s.string({ maxLength: 4000 })),
  evaluationCriteria: s.optional(s.string({ maxLength: 4000 })),
  eligibility: s.optional(s.string({ maxLength: 2000 })),
  prize: s.optional(s.string({ maxLength: 500 })),
  sponsor: s.optional(s.string({ maxLength: 120 })),
  resources: s.array(link),
  publishAt: s.optional(s.number()),
};

const visibleNow = (c: { status: string; publishAt?: number }) => c.status === "published" && (c.publishAt ?? 0) <= Date.now();

async function checkTrack(ctx: Ctx, eventId: string, trackId?: string) {
  if (!trackId) return;
  const t = await ctx.db.get(tracks, trackId);
  if (!t || t.eventId !== eventId) fail("NOT_FOUND", "No such track in this event.");
}


export const save = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), challengeId: s.optional(s.string()), ...fields },
  handler: async (ctx, { eventId, challengeId, ...a }) => {
    await requireOrganizer(ctx, eventId);
    await checkTrack(ctx, eventId, a.trackId);
    const doc = {
      ...defined({
        problemStatement: clean(a.problemStatement), background: clean(a.background), targetAudience: clean(a.targetAudience),
        desiredOutcomes: clean(a.desiredOutcomes), technicalRequirements: clean(a.technicalRequirements), constraints: clean(a.constraints),
        evaluationCriteria: clean(a.evaluationCriteria), eligibility: clean(a.eligibility), prize: clean(a.prize), sponsor: clean(a.sponsor),
      }),
      trackId: a.trackId, publishAt: a.publishAt,
      title: a.title.trim(), summary: a.summary.trim(), type: a.type,
      resources: a.resources.map((r) => ({ label: r.label.trim(), url: safeUrl(r.url, r.label)! })),
      updatedAt: Date.now(),
    };
    if (challengeId) {
      const c = await ctx.db.get(challenges, challengeId);
      if (!c || c.eventId !== eventId) fail("NOT_FOUND", "No such challenge.");
      const blank = Object.fromEntries(["problemStatement", "background", "targetAudience", "desiredOutcomes", "technicalRequirements", "constraints", "evaluationCriteria", "eligibility", "prize", "sponsor"].map((k) => [k, undefined]));
      await ctx.db.patch(challenges, challengeId, { ...blank, ...doc });
      await record(ctx, eventId, "challenge.updated", { challengeId });
      return challengeId;
    }
    const id = await ctx.db.insert(challenges, { eventId, ...defined(doc), title: doc.title, summary: doc.summary, type: doc.type, resources: doc.resources, updatedAt: doc.updatedAt, status: "draft", createdBy: me(ctx), createdAt: Date.now() });
    await record(ctx, eventId, "challenge.created", { challengeId: id, title: doc.title });
    return id;
  },
});

/** Publish now, at a time (`publishAt`), or take back to draft. */
export const setStatus = app.mutation({
  access: "hackground.use",
  args: { challengeId: s.string(), status: s.enum(["draft", "published"]), publishAt: s.optional(s.number()) },
  handler: async (ctx, { challengeId, status, publishAt }) => {
    const c = await ctx.db.get(challenges, challengeId);
    if (!c) fail("NOT_FOUND", "No such challenge.");
    await requireOrganizer(ctx, c.eventId);
    if (status === "draft" && (await ctx.db.find(teams, { eventId: c.eventId })).some((t) => t.challengeId === challengeId && t.status === "active")) {
      fail("FAILED_PRECONDITION", "Teams have chosen this challenge; it cannot be unpublished.");
    }
    await ctx.db.patch(challenges, challengeId, { status, publishAt, updatedAt: Date.now() });
    await record(ctx, c.eventId, "challenge.status", { challengeId, status, publishAt: publishAt ?? null });
  },
});

export const addDocument = app.mutation({
  access: "hackground.use",
  args: { challengeId: s.string(), name: s.string({ minLength: 1, maxLength: 200 }), contentType: s.string({ maxLength: 120 }), dataBase64: s.string() },
  quota: { per: "principal", limit: 30, windowMs: 60_000 },
  handler: async (ctx, { challengeId, ...file }) => {
    const c = await ctx.db.get(challenges, challengeId);
    if (!c) fail("NOT_FOUND", "No such challenge.");
    await requireOrganizer(ctx, c.eventId);
    const blob = await storeBlob(ctx, { purpose: "challenge_doc", scope: `challenge:${challengeId}`, ...file });
    return ctx.db.insert(challengeDocuments, { challengeId, eventId: c.eventId, blobId: blob.id, name: file.name, contentType: file.contentType, size: blob.size, createdAt: Date.now(), createdBy: me(ctx) });
  },
});

export const removeDocument = app.mutation({
  access: "hackground.use",
  args: { documentId: s.string() },
  handler: async (ctx, { documentId }) => {
    const d = await ctx.db.get(challengeDocuments, documentId);
    if (!d) fail("NOT_FOUND", "No such document.");
    await requireOrganizer(ctx, d.eventId);
    await ctx.db.delete(challengeDocuments, documentId);
  },
});

/** An event's challenges: published ones (from their publication time) for everyone, all of them for organizers. */
export const list = app.query({
  access: "public",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { access } = await viewEvent(ctx, eventId);
    const all = (await ctx.db.find(challenges, { eventId })).filter((c) => access.staff || visibleNow(c));
    const ts = await ctx.db.find(tracks, { eventId });
    const teamList = (await ctx.db.find(teams, { eventId })).filter((t) => t.status === "active");
    const bookmarked = new Set(access.userId ? (await ctx.db.find(challengeBookmarks, { userId: access.userId })).map((b) => b.challengeId) : []);
    const out = [];
    for (const c of all.sort((a, b) => a.createdAt - b.createdAt)) {
      const docs = await ctx.db.find(challengeDocuments, { challengeId: c.id });
      out.push({
        ...c, trackName: ts.find((t) => t.id === c.trackId)?.name ?? null, teams: teamList.filter((t) => t.challengeId === c.id).length,
        bookmarks: await ctx.db.count(challengeBookmarks, { challengeId: c.id }), bookmarked: bookmarked.has(c.id), visibleNow: visibleNow(c),
        documents: docs.map((d) => ({ id: d.id, name: d.name, blobId: d.blobId, size: d.size, contentType: d.contentType })),
      });
    }
    return out;
  },
});

export const bookmark = app.mutation({
  access: "hackground.use",
  args: { challengeId: s.string(), on: s.boolean() },
  handler: async (ctx, { challengeId, on }) => {
    const userId = me(ctx);
    const c = await ctx.db.get(challenges, challengeId);
    if (!c) fail("NOT_FOUND", "No such challenge.");
    const { access } = await viewEvent(ctx, c.eventId);
    if (!visibleNow(c) && !access.staff) fail("NOT_FOUND", "No such challenge.");
    const [b] = await ctx.db.find(challengeBookmarks, { challengeId, userId }, { limit: 1 });
    if (on && !b) await ctx.db.insert(challengeBookmarks, { challengeId, eventId: c.eventId, userId, createdAt: Date.now() });
    if (!on && b) await ctx.db.delete(challengeBookmarks, b.id);
  },
});

/** Challenges across the caller's events (registered, staff or judging), with their bookmarks. */
export const mine = app.query({
  access: "hackground.use",
  handler: async (ctx) => {
    const userId = me(ctx);
    const eventIds = new Set((await ctx.db.find(registrations, { userId })).filter((r) => r.status === "approved" || r.status === "pending").map((r) => r.eventId));
    for (const b of await ctx.db.find(challengeBookmarks, { userId })) eventIds.add(b.eventId);
    const bookmarked = new Set((await ctx.db.find(challengeBookmarks, { userId })).map((b) => b.challengeId));
    const out = [];
    for (const eventId of eventIds) {
      const e = await ctx.db.get(events, eventId);
      if (!e) continue;
      for (const c of (await ctx.db.find(challenges, { eventId })).filter(visibleNow)) {
        out.push({ id: c.id, title: c.title, summary: c.summary, type: c.type, sponsor: c.sponsor ?? null, prize: c.prize ?? null, eventId, eventName: e.name, eventSlug: e.slug, bookmarked: bookmarked.has(c.id) });
      }
    }
    return out;
  },
});
