import { fail, s } from "@feltdb/feltkit";
import type { MutationCtx } from "@feltdb/feltkit";
import {
  app, events, organizations, awards, winners, judgingRounds, evaluations, evaluationScores, rubricCriteria, submissions, submissionVersions,
  submissionArtifacts, teams, tracks, challenges, registrations, judges, AWARD_KINDS, audit,
} from "./app.js";
import { me, requireOrganizer, viewEvent, activeMembers, type Ctx } from "./_access.js";
import { clean, defined, notify, record, sha256Hex } from "./_util.js";
import { namesOf } from "./_people.js";
import { rank, type RankedRow } from "../shared/scoring.js";

/** The ranking for a round (default: the latest), computed from submitted evaluations only. */
async function standingsOf(ctx: Ctx, eventId: string, roundId?: string): Promise<{ round: { id: string; name: string } | null; rows: Array<RankedRow & { projectName: string; teamId: string; versionId: string }> }> {
  const rounds = (await ctx.db.find(judgingRounds, { eventId })).sort((a, b) => b.order - a.order);
  const round = roundId ? rounds.find((r) => r.id === roundId) : rounds[0];
  if (!round) return { round: null, rows: [] };
  const criteria = (await ctx.db.find(rubricCriteria, { rubricId: round.rubricId })).map((c) => ({ id: c.id, name: c.name, weight: c.weight, min: c.min, max: c.max, required: c.required }));
  const evs = (await ctx.db.find(evaluations, { roundId: round.id })).filter((e) => e.status === "submitted");
  const subs = (await ctx.db.find(submissions, { eventId })).filter((x) => x.finalVersionId && x.status === "submitted");
  const info = new Map<string, { teamName: string; projectName: string; teamId: string; versionId: string }>();
  for (const sub of subs) {
    const team = await ctx.db.get(teams, sub.teamId);
    const v = await ctx.db.get(submissionVersions, sub.finalVersionId!);
    info.set(sub.id, { teamName: team?.name ?? "", projectName: v?.name ?? "", teamId: sub.teamId, versionId: sub.finalVersionId! });
  }
  const inputs = [];
  for (const e of evs) inputs.push({ id: e.id, judgeUserId: e.judgeUserId, submissionId: e.submissionId, scores: (await ctx.db.find(evaluationScores, { evaluationId: e.id })).map((x) => ({ criterionId: x.criterionId, score: x.score })) });
  const rows = rank({
    criteria, evaluations: inputs, submissions: subs.map((x) => ({ id: x.id, teamName: info.get(x.id)!.teamName })),
    minJudges: round.minJudgesPerSubmission, ...defined({ minimumScore: round.minimumScore, tieBreakCriterionId: round.tieBreakCriterionId }),
  });
  return { round: { id: round.id, name: round.name }, rows: rows.map((r) => ({ ...r, ...info.get(r.submissionId)! })) };
}

function requireOpen(event: { resultsFinalizedAt?: number; status: string }) {
  if (event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are finalized. Reopen them to make changes.");
  if (event.status === "results_published" || event.status === "archived") fail("FAILED_PRECONDITION", "Results are published.");
}

// ---------------------------------------------------------------- organizer

export const standings = app.query({
  access: "hackground.use",
  args: { eventId: s.string(), roundId: s.optional(s.string()) },
  handler: async (ctx, { eventId, roundId }) => {
    await requireOrganizer(ctx, eventId);
    return standingsOf(ctx, eventId, roundId);
  },
});

export const awardsFor = app.query({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { event } = await requireOrganizer(ctx, eventId);
    const list = (await ctx.db.find(awards, { eventId })).sort((a, b) => a.order - b.order);
    const ws = await ctx.db.find(winners, { eventId });
    return { finalizedAt: event.resultsFinalizedAt ?? null, publishedAt: event.resultsPublishedAt ?? null, status: event.status, awards: list.map((a) => ({ ...a, winners: ws.filter((w) => w.awardId === a.id) })) };
  },
});

export const saveAward = app.mutation({
  access: "hackground.use",
  args: {
    eventId: s.string(), awardId: s.optional(s.string()),
    title: s.string({ minLength: 1, maxLength: 120 }), kind: s.enum(AWARD_KINDS), place: s.optional(s.integer({ minimum: 1, maximum: 10 })),
    trackId: s.optional(s.string()), challengeId: s.optional(s.string()), sponsor: s.optional(s.string({ maxLength: 120 })),
    prize: s.optional(s.string({ maxLength: 300 })), description: s.optional(s.string({ maxLength: 2000 })),
  },
  handler: async (ctx, { eventId, awardId, ...a }) => {
    const { event } = await requireOrganizer(ctx, eventId);
    requireOpen(event);
    if (a.kind === "place" && !a.place) fail("INVALID_ARGUMENT", "A placing award needs a place (1, 2, 3…).");
    if (a.kind === "track" && !a.trackId) fail("INVALID_ARGUMENT", "Choose the track this award is for.");
    if (a.kind === "challenge" && !a.challengeId) fail("INVALID_ARGUMENT", "Choose the challenge this award is for.");
    if (a.trackId && (await ctx.db.get(tracks, a.trackId))?.eventId !== eventId) fail("NOT_FOUND", "No such track.");
    if (a.challengeId && (await ctx.db.get(challenges, a.challengeId))?.eventId !== eventId) fail("NOT_FOUND", "No such challenge.");
    const doc = { title: a.title.trim(), kind: a.kind, place: a.kind === "place" ? a.place : undefined, trackId: a.kind === "track" ? a.trackId : undefined, challengeId: a.kind === "challenge" ? a.challengeId : undefined, sponsor: clean(a.sponsor), prize: clean(a.prize), description: clean(a.description) };
    if (awardId) {
      const old = await ctx.db.get(awards, awardId);
      if (!old || old.eventId !== eventId) fail("NOT_FOUND", "No such award.");
      await ctx.db.patch(awards, awardId, doc);
      return awardId;
    }
    const order = await ctx.db.count(awards, { eventId });
    const id = await ctx.db.insert(awards, { eventId, ...(defined(doc) as typeof doc), order, createdAt: Date.now() });
    await record(ctx, eventId, "award.created", { awardId: id, title: doc.title });
    return id;
  },
});

export const removeAward = app.mutation({
  access: "hackground.use",
  args: { awardId: s.string() },
  handler: async (ctx, { awardId }) => {
    const a = await ctx.db.get(awards, awardId);
    if (!a) fail("NOT_FOUND", "No such award.");
    const { event } = await requireOrganizer(ctx, a.eventId);
    requireOpen(event);
    for (const w of await ctx.db.find(winners, { awardId })) await ctx.db.delete(winners, w.id);
    await ctx.db.delete(awards, awardId);
    await record(ctx, a.eventId, "award.removed", { awardId, title: a.title });
  },
});

/** Name a team for an award. The record keeps the team, project version and members as they are now. */
async function addWinner(ctx: MutationCtx, award: { id: string; eventId: string; kind: string; trackId?: string; challengeId?: string }, teamId: string, basis: "ranking" | "organizer", extra: { rank?: number; score?: number; note?: string }) {
  const team = await ctx.db.get(teams, teamId);
  if (!team || team.eventId !== award.eventId) fail("NOT_FOUND", "No such team in this event.");
  const [sub] = await ctx.db.find(submissions, { teamId }, { limit: 1 });
  if (!sub?.finalVersionId || sub.status !== "submitted") fail("FAILED_PRECONDITION", `${team.name} has no submitted project.`);
  const v = (await ctx.db.get(submissionVersions, sub.finalVersionId))!;
  if (award.kind === "track" && team.trackId !== award.trackId) fail("FAILED_PRECONDITION", `${team.name} is not in this award's track.`);
  if (award.kind === "challenge" && v.challengeId !== award.challengeId) fail("FAILED_PRECONDITION", `${team.name}'s project is not for this award's challenge.`);
  if ((await ctx.db.find(winners, { awardId: award.id, teamId }, { limit: 1 })).length) fail("CONFLICT", `${team.name} already holds this award.`);
  const id = await ctx.db.insert(winners, {
    awardId: award.id, eventId: award.eventId, teamId, submissionId: sub.id, submissionVersionId: v.id, teamName: team.name, projectName: v.name, memberIds: v.memberIds,
    basis, ...defined({ rank: extra.rank, score: extra.score, note: clean(extra.note) }), decidedBy: me(ctx), decidedAt: Date.now(),
  });
  await record(ctx, award.eventId, "winner.set", { awardId: award.id, teamId, basis, rank: extra.rank ?? null, score: extra.score ?? null });
  return id;
}

export const setWinner = app.mutation({
  access: "hackground.use",
  args: { awardId: s.string(), teamId: s.string(), note: s.optional(s.string({ maxLength: 1000 })) },
  handler: async (ctx, { awardId, teamId, note }) => {
    const award = await ctx.db.get(awards, awardId);
    if (!award) fail("NOT_FOUND", "No such award.");
    const { event } = await requireOrganizer(ctx, award.eventId);
    requireOpen(event);
    const { rows } = await standingsOf(ctx, award.eventId);
    const row = rows.find((r) => r.teamId === teamId);
    return addWinner(ctx, award, teamId, "organizer", { ...(row ? { rank: row.rank, score: row.score } : {}), ...(note ? { note } : {}) });
  },
});

export const removeWinner = app.mutation({
  access: "hackground.use",
  args: { winnerId: s.string() },
  handler: async (ctx, { winnerId }) => {
    const w = await ctx.db.get(winners, winnerId);
    if (!w) fail("NOT_FOUND", "No such winner.");
    const { event } = await requireOrganizer(ctx, w.eventId);
    requireOpen(event);
    await ctx.db.delete(winners, winnerId);
    await record(ctx, w.eventId, "winner.removed", { awardId: w.awardId, teamId: w.teamId });
  },
});

/**
 * Fill the placing awards (1st, 2nd, 3rd…) that have no winner from the ranking: the eligible project at that rank.
 * The organizer still reviews everything before finalizing; nothing here is final.
 */
export const applyRanking = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), roundId: s.optional(s.string()) },
  handler: async (ctx, { eventId, roundId }) => {
    const { event } = await requireOrganizer(ctx, eventId);
    requireOpen(event);
    const { rows } = await standingsOf(ctx, eventId, roundId);
    const eligible = rows.filter((r) => r.eligible);
    let filled = 0;
    const ties: string[] = [];
    for (const a of (await ctx.db.find(awards, { eventId })).filter((x) => x.kind === "place" || x.kind === "overall")) {
      if ((await ctx.db.find(winners, { awardId: a.id }, { limit: 1 })).length) continue;
      const row = eligible[(a.kind === "overall" ? 1 : a.place!) - 1];
      if (!row) continue;
      if (row.tiedWith?.length) ties.push(`${a.title}: ${row.teamName} tied with ${row.tiedWith.length} other project(s) and was ordered by name`);
      await addWinner(ctx, a, row.teamId, "ranking", { rank: row.rank, score: row.score });
      filled++;
    }
    return { filled, ties };
  },
});

/** Lock the results: no open round, every award decided. Recorded with a digest of the standings and winners. */
export const finalize = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { event } = await requireOrganizer(ctx, eventId);
    requireOpen(event);
    if (event.status !== "judging") fail("FAILED_PRECONDITION", "Results are finalized during Judging.");
    if ((await ctx.db.find(judgingRounds, { eventId })).some((r) => r.status === "open")) fail("FAILED_PRECONDITION", "Close the open judging round first.");
    const list = await ctx.db.find(awards, { eventId });
    if (!list.length) fail("FAILED_PRECONDITION", "Create at least one award.");
    const ws = await ctx.db.find(winners, { eventId });
    const empty = list.filter((a) => !ws.some((w) => w.awardId === a.id));
    if (empty.length) fail("FAILED_PRECONDITION", `These awards have no winner: ${empty.map((a) => a.title).join(", ")}. Choose winners or remove them.`);
    const { rows } = await standingsOf(ctx, eventId);
    const digest = await sha256Hex(JSON.stringify({ rows: rows.map((r) => [r.submissionId, r.score, r.rank]), winners: ws.map((w) => [w.awardId, w.teamId, w.submissionVersionId]).sort() }));
    const now = Date.now();
    await ctx.db.patch(events, eventId, { resultsFinalizedAt: now, resultsFinalizedBy: me(ctx), updatedAt: now });
    await audit.record(ctx, { subject: "results", id: eventId, type: "results.finalized", data: { digest, winners: ws.length } });
    await record(ctx, eventId, "results.finalized", { digest });
    return { digest };
  },
});

export const reopen = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), reason: s.string({ minLength: 3, maxLength: 500 }) },
  handler: async (ctx, { eventId, reason }) => {
    const { event } = await requireOrganizer(ctx, eventId);
    if (!event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are not finalized.");
    if (event.status !== "judging") fail("FAILED_PRECONDITION", "Published results cannot be reopened.");
    await ctx.db.patch(events, eventId, { resultsFinalizedAt: undefined, resultsFinalizedBy: undefined, updatedAt: Date.now() });
    await audit.record(ctx, { subject: "results", id: eventId, type: "results.reopened", data: { reason } });
    await record(ctx, eventId, "results.reopened", { reason });
  },
});

/** Announce the finalized results: the event moves to Results published and everyone involved is told. */
export const publish = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { event } = await requireOrganizer(ctx, eventId);
    if (!event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Finalize the results before publishing them.");
    if (event.status !== "judging") fail("FAILED_PRECONDITION", "Results are published from Judging.");
    const now = Date.now();
    await ctx.db.patch(events, eventId, { status: "results_published", resultsPublishedAt: now, updatedAt: now });
    await audit.record(ctx, { subject: "results", id: eventId, type: "results.published", data: {} });
    await record(ctx, eventId, "event.status", { from: "judging", to: "results_published" });
    const people = new Set<string>();
    for (const r of await ctx.db.find(registrations, { eventId })) if (r.status === "approved") people.add(r.userId);
    for (const j of await ctx.db.find(judges, { eventId })) if (j.status === "active") people.add(j.userId);
    notify(ctx, people, { type: "results.published", title: `The winners of ${event.name} are announced`, data: { eventId, slug: event.slug }, key: `results:${eventId}` });
  },
});

// ---------------------------------------------------------------- public

async function winnerCards(ctx: Ctx, eventId: string) {
  const list = (await ctx.db.find(awards, { eventId })).sort((a, b) => a.order - b.order);
  const ws = await ctx.db.find(winners, { eventId });
  const out = [];
  for (const a of list) {
    const cards = [];
    for (const w of ws.filter((x) => x.awardId === a.id)) {
      const v = await ctx.db.get(submissionVersions, w.submissionVersionId);
      const sub = await ctx.db.get(submissions, w.submissionId);
      const team = await ctx.db.get(teams, w.teamId);
      const names = await namesOf(ctx, w.memberIds);
      let imageBlobId: string | null = null;
      for (const id of v?.artifactIds ?? []) {
        const art = await ctx.db.get(submissionArtifacts, id);
        if (art && (art.kind === "screenshot" || art.kind === "image")) { imageBlobId = art.blobId; break; }
      }
      const showProject = sub?.visibility === "public";
      cards.push({
        winnerId: w.id, teamId: w.teamId, teamName: w.teamName, teamLogoBlobId: team?.visibility === "public" ? team.logoBlobId ?? null : null, projectName: w.projectName,
        tagline: showProject ? v?.tagline ?? "" : "", versionId: showProject ? w.submissionVersionId : null, demoUrl: showProject ? v?.demoUrl ?? null : null,
        videoUrl: showProject ? v?.videoUrl ?? null : null, repositoryUrl: showProject ? v?.repositoryUrl ?? null : null, imageBlobId: showProject ? imageBlobId : null,
        technologies: showProject ? v?.technologies ?? [] : [], members: w.memberIds.map((u) => ({ userId: u, name: names[u]! })), rank: w.rank ?? null, score: w.score ?? null, decidedAt: w.decidedAt,
      });
    }
    out.push({ id: a.id, title: a.title, kind: a.kind, place: a.place ?? null, sponsor: a.sponsor ?? null, prize: a.prize ?? null, description: a.description ?? null, winners: cards });
  }
  return out;
}

/** An event's published results (organizers may preview them before publication). */
export const forEvent = app.query({
  access: "public",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { event, access } = await viewEvent(ctx, eventId);
    const published = event.status === "results_published" || event.status === "archived";
    if (!published && !access.organizer) return { published: false, preview: false, awards: [], leaderboard: null };
    const leaderboard = event.publicLeaderboard || access.organizer
      ? (await standingsOf(ctx, eventId)).rows.filter((r) => r.eligible).map((r) => ({ rank: r.rank, teamName: r.teamName, projectName: r.projectName, score: r.score }))
      : null;
    return { published, preview: !published, publishedAt: event.resultsPublishedAt ?? null, awards: await winnerCards(ctx, eventId), leaderboard: published && !event.publicLeaderboard ? null : leaderboard };
  },
});

/** Judges' feedback for the caller's team, once results are published. Judges are not named. */
export const feedback = app.query({
  access: "hackground.use",
  args: { teamId: s.string() },
  handler: async (ctx, { teamId }) => {
    const team = await ctx.db.get(teams, teamId);
    if (!team) fail("NOT_FOUND", "No such team.");
    const members = await activeMembers(ctx, teamId);
    if (!members.some((m) => m.userId === me(ctx))) fail("NOT_FOUND", "No such team.");
    const event = (await ctx.db.get(events, team.eventId))!;
    if (event.status !== "results_published" && event.status !== "archived") return { available: false, evaluations: [], rank: null, score: null };
    const evs = (await ctx.db.find(evaluations, { eventId: team.eventId })).filter((e) => e.teamId === teamId && e.status === "submitted");
    const out = [];
    for (const [i, e] of evs.entries()) {
      const scores = await ctx.db.find(evaluationScores, { evaluationId: e.id });
      const crit = await Promise.all(scores.map((x) => ctx.db.get(rubricCriteria, x.criterionId)));
      out.push({ label: `Judge ${i + 1}`, total: e.total ?? null, comment: e.comment ?? null, scores: scores.map((x, k) => ({ criterion: crit[k]?.name ?? "", score: x.score, max: crit[k]?.max ?? null, feedback: x.feedback ?? null })) });
    }
    const row = (await standingsOf(ctx, team.eventId)).rows.find((r) => r.teamId === teamId);
    return { available: true, evaluations: out, rank: row?.eligible ? row.rank : null, score: row?.score ?? null };
  },
});

/** The Winners Circle: every published result of every listed public event, newest first. */
export const winnersCircle = app.query({
  access: "public",
  handler: async (ctx) => {
    const orgs = new Map((await ctx.db.find(organizations, {})).map((o) => [o.id, o]));
    const evs = [...(await ctx.db.find(events, { status: "results_published" })), ...(await ctx.db.find(events, { status: "archived" }))]
      .filter((e) => e.visibility === "public" && orgs.get(e.organizationId)?.status === "active")
      .sort((a, b) => (b.resultsPublishedAt ?? 0) - (a.resultsPublishedAt ?? 0));
    const out = [];
    for (const e of evs) {
      const org = orgs.get(e.organizationId)!;
      out.push({
        event: { id: e.id, slug: e.slug, name: e.name, tagline: e.tagline ?? null, startsAt: e.startsAt, resultsPublishedAt: e.resultsPublishedAt ?? null, coverBlobId: e.coverBlobId ?? null, accentColor: e.accentColor ?? org.accentColor ?? null, sponsors: e.sponsors, organization: org.name },
        participants: await ctx.db.count(registrations, { eventId: e.id, status: "approved" }),
        projects: (await ctx.db.find(submissions, { eventId: e.id })).filter((x) => x.finalVersionId).length,
        awards: await winnerCards(ctx, e.id),
      });
    }
    return out;
  },
});
