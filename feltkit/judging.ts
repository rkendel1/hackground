import { fail, s } from "@feltdb/feltkit";
import type { MutationCtx } from "@feltdb/feltkit";
import {
  app, events, judges, rubrics, rubricCriteria, judgingRounds, judgeAssignments, evaluations, evaluationScores, submissions, submissionVersions,
  teams, registrations, audit,
} from "./app.js";
import { me, requireOrganizer, requireStaff, viewEvent, type Ctx } from "./_access.js";
import { clean, defined, notify, record } from "./_util.js";
import { namesOf } from "./_people.js";
import { evaluationTotal, scoreProblems } from "../shared/scoring.js";
import { versionView } from "./submissions.js";

// ---------------------------------------------------------------- judges

export const listJudges = app.query({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    await requireStaff(ctx, eventId);
    const js = (await ctx.db.find(judges, { eventId })).filter((j) => j.status === "active");
    const names = await namesOf(ctx, js.map((j) => j.userId));
    const assigns = (await ctx.db.find(judgeAssignments, { eventId })).filter((a) => a.status !== "removed");
    return js.map((j) => {
      const mine = assigns.filter((a) => a.judgeId === j.id);
      return { id: j.id, userId: j.userId, name: names[j.userId]!, panel: j.panel ?? null, trackIds: j.trackIds, assigned: mine.length, submitted: mine.filter((a) => a.status === "submitted").length, conflicts: mine.filter((a) => a.status === "conflict").length };
    });
  },
});

export const addJudge = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), userId: s.string({ minLength: 1 }), panel: s.optional(s.string({ maxLength: 80 })), trackIds: s.array(s.string()) },
  handler: async (ctx, a) => {
    const { event } = await requireOrganizer(ctx, a.eventId);
    if (event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are finalized; judging setup can no longer change.");
    const [r] = await ctx.db.find(registrations, { eventId: a.eventId, userId: a.userId }, { limit: 1 });
    if (r && r.status !== "withdrawn" && r.status !== "rejected") fail("FAILED_PRECONDITION", "This person is registered as a participant; a participant cannot judge the same event.");
    const [j] = await ctx.db.find(judges, { eventId: a.eventId, userId: a.userId }, { limit: 1 });
    const fields = { ...defined({ panel: clean(a.panel) }), trackIds: a.trackIds, status: "active" as const };
    const id = j ? (await ctx.db.patch(judges, j.id, fields), j.id) : await ctx.db.insert(judges, { eventId: a.eventId, userId: a.userId, ...fields, addedBy: me(ctx), createdAt: Date.now() });
    await record(ctx, a.eventId, "judge.added", { userId: a.userId, judgeId: id });
    notify(ctx, [a.userId], { type: "judging.assigned", title: `You're a judge for ${event.name}`, data: { eventId: event.id }, key: `judge:${id}:${Date.now()}` });
    return id;
  },
});

export const removeJudge = app.mutation({
  access: "hackground.use",
  args: { judgeId: s.string() },
  handler: async (ctx, { judgeId }) => {
    const j = await ctx.db.get(judges, judgeId);
    if (!j) fail("NOT_FOUND", "No such judge.");
    const { event } = await requireOrganizer(ctx, j.eventId);
    if (event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are finalized; judging setup can no longer change.");
    await ctx.db.patch(judges, judgeId, { status: "removed" });
    // Submitted evaluations stay (they are evidence); unfinished assignments end.
    for (const a of await ctx.db.find(judgeAssignments, { judgeUserId: j.userId })) {
      if (a.eventId === j.eventId && a.status !== "submitted" && a.status !== "removed") await ctx.db.patch(judgeAssignments, a.id, { status: "removed", updatedAt: Date.now() });
    }
    await record(ctx, j.eventId, "judge.removed", { userId: j.userId });
  },
});

// ---------------------------------------------------------------- rubric

async function rubricOf(ctx: Ctx, eventId: string) {
  const [r] = await ctx.db.find(rubrics, { eventId }, { limit: 1 });
  if (!r) return null;
  const criteria = (await ctx.db.find(rubricCriteria, { rubricId: r.id })).sort((a, b) => a.order - b.order);
  return { ...r, criteria };
}

/** The rubric: organizers and staff always; judges and participants once judging has a round. */
export const rubric = app.query({
  access: "public",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { access } = await viewEvent(ctx, eventId);
    const r = await rubricOf(ctx, eventId);
    if (!r) return null;
    const published = (await ctx.db.find(judgingRounds, { eventId })).length > 0;
    if (!access.staff && !access.judge && !published) return null;
    return r;
  },
});

export const saveRubric = app.mutation({
  access: "hackground.use",
  args: {
    eventId: s.string(),
    name: s.string({ minLength: 1, maxLength: 80 }),
    criteria: s.array(s.object({
      id: s.optional(s.string()),
      name: s.string({ minLength: 1, maxLength: 80 }),
      description: s.optional(s.string({ maxLength: 1000 })),
      weight: s.number({ minimum: 0, maximum: 100 }),
      min: s.integer({ minimum: 0, maximum: 100 }),
      max: s.integer({ minimum: 1, maximum: 100 }),
      required: s.boolean(),
    })),
  },
  handler: async (ctx, { eventId, name, criteria }) => {
    await requireOrganizer(ctx, eventId);
    if (!criteria.length) fail("INVALID_ARGUMENT", "A rubric needs at least one criterion.");
    if (!criteria.some((c) => c.weight > 0)) fail("INVALID_ARGUMENT", "At least one criterion needs a weight above zero.");
    for (const c of criteria) if (c.min >= c.max) fail("INVALID_ARGUMENT", `"${c.name}": the lowest score must be below the highest.`);
    const existing = await rubricOf(ctx, eventId);
    if (existing?.lockedAt) fail("FAILED_PRECONDITION", "Judges have submitted evaluations against this rubric; it can no longer change.");
    const rubricId = existing?.id ?? (await ctx.db.insert(rubrics, { eventId, name: name.trim(), createdAt: Date.now() }));
    if (existing) await ctx.db.patch(rubrics, rubricId, { name: name.trim() });
    const keep = new Set(criteria.map((c) => c.id).filter(Boolean));
    for (const old of existing?.criteria ?? []) {
      if (!keep.has(old.id)) {
        await ctx.db.delete(rubricCriteria, old.id);
        for (const r of await ctx.db.find(judgingRounds, { eventId })) if (r.tieBreakCriterionId === old.id) await ctx.db.patch(judgingRounds, r.id, { tieBreakCriterionId: undefined });
      }
    }
    for (const [order, c] of criteria.entries()) {
      const doc = { rubricId, eventId, name: c.name.trim(), description: clean(c.description), weight: c.weight, min: c.min, max: c.max, required: c.required, order };
      if (c.id && existing?.criteria.some((x) => x.id === c.id)) await ctx.db.patch(rubricCriteria, c.id, doc);
      else await ctx.db.insert(rubricCriteria, defined(doc) as typeof doc);
    }
    await record(ctx, eventId, "rubric.saved", { criteria: criteria.length });
    return rubricId;
  },
});

// ---------------------------------------------------------------- rounds

export const rounds = app.query({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const { access } = await viewEvent(ctx, eventId);
    if (!access.staff && !access.judge) fail("FORBIDDEN", "Only organizers, staff and judges see judging rounds.");
    return (await ctx.db.find(judgingRounds, { eventId })).sort((a, b) => a.order - b.order);
  },
});

export const createRound = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string(), name: s.string({ minLength: 1, maxLength: 80 }), minJudgesPerSubmission: s.integer({ minimum: 1, maximum: 20 }), tieBreakCriterionId: s.optional(s.string()), minimumScore: s.optional(s.number({ minimum: 0, maximum: 100 })) },
  handler: async (ctx, a) => {
    const { event } = await requireOrganizer(ctx, a.eventId);
    if (event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are finalized; judging setup can no longer change.");
    const r = await rubricOf(ctx, a.eventId);
    if (!r) fail("FAILED_PRECONDITION", "Define the rubric before creating a judging round.");
    if (a.tieBreakCriterionId && !r.criteria.some((c) => c.id === a.tieBreakCriterionId)) fail("NOT_FOUND", "No such criterion in the rubric.");
    const order = (await ctx.db.count(judgingRounds, { eventId: a.eventId })) + 1;
    const id = await ctx.db.insert(judgingRounds, { eventId: a.eventId, rubricId: r.id, name: a.name.trim(), order, status: "setup", minJudgesPerSubmission: a.minJudgesPerSubmission, ...defined({ tieBreakCriterionId: a.tieBreakCriterionId, minimumScore: a.minimumScore }), createdAt: Date.now() });
    await record(ctx, a.eventId, "round.created", { roundId: id });
    return id;
  },
});

export const updateRound = app.mutation({
  access: "hackground.use",
  args: { roundId: s.string(), minJudgesPerSubmission: s.optional(s.integer({ minimum: 1, maximum: 20 })), tieBreakCriterionId: s.optional(s.string()), minimumScore: s.optional(s.number({ minimum: 0, maximum: 100 })), clearMinimumScore: s.optional(s.boolean()) },
  handler: async (ctx, a) => {
    const round = await ctx.db.get(judgingRounds, a.roundId);
    if (!round) fail("NOT_FOUND", "No such round.");
    const { event } = await requireOrganizer(ctx, round.eventId);
    if (event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are finalized.");
    await ctx.db.patch(judgingRounds, a.roundId, { ...defined({ minJudgesPerSubmission: a.minJudgesPerSubmission, tieBreakCriterionId: a.tieBreakCriterionId, minimumScore: a.minimumScore }), ...(a.clearMinimumScore ? { minimumScore: undefined } : {}) });
    await record(ctx, round.eventId, "round.updated", { roundId: a.roundId });
  },
});

export const setRoundStatus = app.mutation({
  access: "hackground.use",
  args: { roundId: s.string(), status: s.enum(["open", "closed"]) },
  handler: async (ctx, { roundId, status }) => {
    const round = await ctx.db.get(judgingRounds, roundId);
    if (!round) fail("NOT_FOUND", "No such round.");
    const { event } = await requireOrganizer(ctx, round.eventId);
    if (event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are finalized.");
    if (status === "open" && event.status !== "judging") fail("FAILED_PRECONDITION", "Move the event to Judging before opening a round.");
    const now = Date.now();
    await ctx.db.patch(judgingRounds, roundId, status === "open" ? { status, openedAt: now } : { status, closedAt: now });
    await record(ctx, round.eventId, `round.${status}`, { roundId });
  },
});

// ---------------------------------------------------------------- assignments

async function assignOne(ctx: MutationCtx, round: { id: string; eventId: string }, judge: { id: string; userId: string }, sub: { id: string; teamId: string }, by: string) {
  const [existing] = await ctx.db.find(judgeAssignments, { roundId: round.id, judgeUserId: judge.userId, submissionId: sub.id }, { limit: 1 });
  if (existing && existing.status !== "removed") return false;
  if (existing?.status === "removed") {
    await ctx.db.patch(judgeAssignments, existing.id, { status: "assigned", conflictNote: undefined, assignedBy: by, updatedAt: Date.now() });
  } else {
    await ctx.db.insert(judgeAssignments, { eventId: round.eventId, roundId: round.id, judgeId: judge.id, judgeUserId: judge.userId, submissionId: sub.id, teamId: sub.teamId, status: "assigned", assignedBy: by, createdAt: Date.now(), updatedAt: Date.now() });
  }
  return true;
}

async function eligibleSubmissions(ctx: Ctx, eventId: string) {
  return (await ctx.db.find(submissions, { eventId })).filter((x) => x.finalVersionId && x.status === "submitted");
}

export const assign = app.mutation({
  access: "hackground.use",
  args: { roundId: s.string(), judgeId: s.string(), submissionIds: s.array(s.string()) },
  handler: async (ctx, { roundId, judgeId, submissionIds }) => {
    const round = await ctx.db.get(judgingRounds, roundId);
    if (!round) fail("NOT_FOUND", "No such round.");
    const { event } = await requireOrganizer(ctx, round.eventId);
    if (round.status === "closed" || event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "This round is closed.");
    const judge = await ctx.db.get(judges, judgeId);
    if (!judge || judge.eventId !== round.eventId || judge.status !== "active") fail("NOT_FOUND", "No such judge in this event.");
    let added = 0;
    for (const id of submissionIds) {
      const sub = await ctx.db.get(submissions, id);
      if (!sub || sub.eventId !== round.eventId) fail("NOT_FOUND", "No such submission in this event.");
      if (!sub.finalVersionId || sub.status !== "submitted") fail("FAILED_PRECONDITION", "Only submitted projects can be assigned.");
      if (await assignOne(ctx, round, judge, sub, me(ctx))) added++;
    }
    await record(ctx, round.eventId, "judging.assigned", { roundId, judgeUserId: judge.userId, submissionIds });
    if (added) notify(ctx, [judge.userId], { type: "judging.assigned", title: `${added} project(s) to judge at ${event.name}`, data: { eventId: event.id }, key: `assigned:${roundId}:${judge.userId}:${Date.now()}` });
    return added;
  },
});

/**
 * Give every submitted project the round's number of judges. A judge covers the tracks they were added for (none
 * listed: all), never one with a conflict on that project, and the least-loaded judge goes first (ties by id), so the
 * result is reproducible.
 */
export const autoAssign = app.mutation({
  access: "hackground.use",
  args: { roundId: s.string() },
  handler: async (ctx, { roundId }) => {
    const round = await ctx.db.get(judgingRounds, roundId);
    if (!round) fail("NOT_FOUND", "No such round.");
    const { event } = await requireOrganizer(ctx, round.eventId);
    if (round.status === "closed" || event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "This round is closed.");
    const js = (await ctx.db.find(judges, { eventId: round.eventId })).filter((j) => j.status === "active").sort((a, b) => (a.userId < b.userId ? -1 : 1));
    if (!js.length) fail("FAILED_PRECONDITION", "Add judges first.");
    const all = await ctx.db.find(judgeAssignments, { roundId });
    const load = new Map(js.map((j) => [j.userId, all.filter((a) => a.judgeUserId === j.userId && a.status !== "removed").length]));
    const shortfalls: string[] = [];
    let added = 0;
    const by = me(ctx);
    for (const sub of await eligibleSubmissions(ctx, round.eventId)) {
      const team = await ctx.db.get(teams, sub.teamId);
      const mine = all.filter((a) => a.submissionId === sub.id);
      const active = mine.filter((a) => a.status !== "removed" && a.status !== "conflict");
      let need = round.minJudgesPerSubmission - active.length;
      const candidates = js
        .filter((j) => !mine.some((a) => a.judgeUserId === j.userId && a.status !== "removed"))
        .filter((j) => !j.trackIds.length || (team?.trackId && j.trackIds.includes(team.trackId)))
        .sort((a, b) => load.get(a.userId)! - load.get(b.userId)! || (a.userId < b.userId ? -1 : 1));
      for (const j of candidates) {
        if (need <= 0) break;
        await assignOne(ctx, round, j, sub, by);
        load.set(j.userId, load.get(j.userId)! + 1);
        need--;
        added++;
      }
      if (need > 0) shortfalls.push(team?.name ?? sub.id);
    }
    await record(ctx, round.eventId, "judging.auto_assigned", { roundId, added });
    for (const j of js) notify(ctx, [j.userId], { type: "judging.assigned", title: `Your judging assignments for ${event.name} are ready`, data: { eventId: event.id }, key: `auto:${roundId}:${j.userId}:${added}` });
    return { added, shortfalls };
  },
});

export const unassign = app.mutation({
  access: "hackground.use",
  args: { assignmentId: s.string() },
  handler: async (ctx, { assignmentId }) => {
    const a = await ctx.db.get(judgeAssignments, assignmentId);
    if (!a) fail("NOT_FOUND", "No such assignment.");
    await requireOrganizer(ctx, a.eventId);
    if (a.status === "submitted") fail("FAILED_PRECONDITION", "This evaluation is submitted. Request a correction instead.");
    await ctx.db.patch(judgeAssignments, assignmentId, { status: "removed", updatedAt: Date.now() });
    await record(ctx, a.eventId, "judging.unassigned", { assignmentId });
  },
});

// ---------------------------------------------------------------- the judge's side

/** The judge's own assignment, or NOT_FOUND (a judge cannot reach anyone else's). */
async function ownAssignment(ctx: Ctx, assignmentId: string) {
  const a = await ctx.db.get(judgeAssignments, assignmentId);
  if (!a || a.judgeUserId !== me(ctx) || a.status === "removed") fail("NOT_FOUND", "No such assignment.");
  const j = await ctx.db.get(judges, a.judgeId);
  if (!j || j.status !== "active") fail("NOT_FOUND", "No such assignment.");
  return a;
}

async function currentEvaluation(ctx: Ctx, assignmentId: string) {
  const list = (await ctx.db.find(evaluations, { assignmentId })).filter((e) => e.status !== "superseded");
  return list.sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
}

/** The judge's dashboard: every assignment across events. */
export const myAssignments = app.query({
  access: "hackground.use",
  handler: async (ctx) => {
    const userId = me(ctx);
    const out = [];
    for (const a of await ctx.db.find(judgeAssignments, { judgeUserId: userId })) {
      if (a.status === "removed") continue;
      const j = await ctx.db.get(judges, a.judgeId);
      if (!j || j.status !== "active") continue;
      const event = (await ctx.db.get(events, a.eventId))!;
      const round = (await ctx.db.get(judgingRounds, a.roundId))!;
      const sub = (await ctx.db.get(submissions, a.submissionId))!;
      const v = sub.finalVersionId ? await ctx.db.get(submissionVersions, sub.finalVersionId) : null;
      const ev = await currentEvaluation(ctx, a.id);
      const team = event.blindJudging ? null : await ctx.db.get(teams, a.teamId);
      out.push({
        id: a.id, status: a.status, eventId: event.id, eventName: event.name, eventSlug: event.slug, blind: event.blindJudging,
        round: { id: round.id, name: round.name, status: round.status }, projectName: v?.name ?? "Project", tagline: v?.tagline ?? "",
        teamName: team?.name ?? null, evaluation: ev ? { id: ev.id, status: ev.status, total: ev.total ?? null, updatedAt: ev.updatedAt, correction: Boolean(ev.supersedesId) } : null,
      });
    }
    return out;
  },
});

/** One assignment: the project version to judge, the rubric, and the judge's evaluation so far. */
export const assignment = app.query({
  access: "hackground.use",
  args: { assignmentId: s.string() },
  handler: async (ctx, { assignmentId }) => {
    const a = await ownAssignment(ctx, assignmentId);
    const event = (await ctx.db.get(events, a.eventId))!;
    const round = (await ctx.db.get(judgingRounds, a.roundId))!;
    const sub = (await ctx.db.get(submissions, a.submissionId))!;
    const v = (await ctx.db.get(submissionVersions, sub.finalVersionId!))!;
    const r = (await rubricOf(ctx, a.eventId))!;
    const ev = await currentEvaluation(ctx, a.id);
    const scores = ev ? await ctx.db.find(evaluationScores, { evaluationId: ev.id }) : [];
    return {
      assignment: { id: a.id, status: a.status, conflictNote: a.conflictNote ?? null },
      event: { id: event.id, name: event.name, slug: event.slug, blind: event.blindJudging, status: event.status },
      round: { id: round.id, name: round.name, status: round.status },
      version: await versionView(ctx, v, event.blindJudging),
      rubric: r,
      evaluation: ev ? { id: ev.id, status: ev.status, comment: ev.comment ?? "", total: ev.total ?? null, submittedAt: ev.submittedAt ?? null, correctionReason: ev.correctionReason ?? null, scores: scores.map((x) => ({ criterionId: x.criterionId, score: x.score, feedback: x.feedback ?? "" })) } : null,
      editable: round.status === "open" && event.status === "judging" && a.status !== "conflict" && ev?.status !== "submitted",
    };
  },
});

/** Save scores as a draft, or submit them (final: every required criterion, then immutable). */
export const saveEvaluation = app.mutation({
  access: "hackground.use",
  args: {
    assignmentId: s.string(),
    scores: s.array(s.object({ criterionId: s.string(), score: s.number(), feedback: s.optional(s.string({ maxLength: 4000 })) })),
    comment: s.optional(s.string({ maxLength: 8000 })),
    final: s.boolean(),
  },
  handler: async (ctx, { assignmentId, scores, comment, final }) => {
    const a = await ownAssignment(ctx, assignmentId);
    const event = (await ctx.db.get(events, a.eventId))!;
    const round = (await ctx.db.get(judgingRounds, a.roundId))!;
    if (event.status !== "judging" || round.status !== "open") fail("FAILED_PRECONDITION", "This judging round is not open.");
    if (event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are finalized.");
    if (a.status === "conflict") fail("FAILED_PRECONDITION", "You declared a conflict of interest for this project.");
    const r = (await rubricOf(ctx, a.eventId))!;
    const problems = scoreProblems(r.criteria, scores, final);
    if (problems.length) fail("INVALID_ARGUMENT", problems.join(" "));
    const now = Date.now();
    let ev = await currentEvaluation(ctx, a.id);
    if (ev?.status === "submitted") fail("FAILED_PRECONDITION", "This evaluation is submitted and final. Ask an organizer for a correction.");
    const sub = (await ctx.db.get(submissions, a.submissionId))!;
    if (!ev) {
      const id = await ctx.db.insert(evaluations, { eventId: a.eventId, roundId: a.roundId, assignmentId: a.id, submissionId: a.submissionId, submissionVersionId: sub.finalVersionId!, teamId: a.teamId, judgeUserId: a.judgeUserId, status: "draft", createdAt: now, updatedAt: now });
      ev = (await ctx.db.get(evaluations, id))!;
    }
    const existing = await ctx.db.find(evaluationScores, { evaluationId: ev.id });
    for (const old of existing) if (!scores.some((x) => x.criterionId === old.criterionId)) await ctx.db.delete(evaluationScores, old.id);
    for (const x of scores) {
      const old = existing.find((e) => e.criterionId === x.criterionId);
      const doc = { score: x.score, feedback: clean(x.feedback) };
      if (old) await ctx.db.patch(evaluationScores, old.id, doc);
      else await ctx.db.insert(evaluationScores, { evaluationId: ev.id, criterionId: x.criterionId, ...defined(doc), score: x.score });
    }
    const total = evaluationTotal(r.criteria, scores);
    await ctx.db.patch(evaluations, ev.id, { comment: clean(comment), updatedAt: now, ...(final ? { status: "submitted", submittedAt: now, total, submissionVersionId: sub.finalVersionId! } : {}) });
    await ctx.db.patch(judgeAssignments, a.id, { status: final ? "submitted" : "in_progress", updatedAt: now });
    if (final) {
      if (!r.lockedAt) await ctx.db.patch(rubrics, r.id, { lockedAt: now });
      await audit.record(ctx, { subject: "evaluation", id: ev.id, type: "evaluation.submitted", data: { total, scores: scores.map((x) => [x.criterionId, x.score]) } });
      await record(ctx, a.eventId, "evaluation.submitted", { evaluationId: ev.id, assignmentId: a.id, total });
    }
    return { evaluationId: ev.id, status: final ? "submitted" : "draft", total };
  },
});

export const declareConflict = app.mutation({
  access: "hackground.use",
  args: { assignmentId: s.string(), note: s.string({ minLength: 3, maxLength: 500 }) },
  handler: async (ctx, { assignmentId, note }) => {
    const a = await ownAssignment(ctx, assignmentId);
    if (a.status === "submitted") fail("FAILED_PRECONDITION", "This evaluation is already submitted; tell the organizers directly.");
    await ctx.db.patch(judgeAssignments, a.id, { status: "conflict", conflictNote: note.trim(), updatedAt: Date.now() });
    await record(ctx, a.eventId, "judging.conflict", { assignmentId: a.id, note });
  },
});

/**
 * Correct a submitted evaluation: the original is kept as it was (superseded) and the judge gets a new draft with the
 * same scores to revise and submit. Only before results are finalized.
 */
export const requestCorrection = app.mutation({
  access: "hackground.use",
  args: { evaluationId: s.string(), reason: s.string({ minLength: 3, maxLength: 1000 }) },
  handler: async (ctx, { evaluationId, reason }) => {
    const ev = await ctx.db.get(evaluations, evaluationId);
    if (!ev) fail("NOT_FOUND", "No such evaluation.");
    const { event } = await requireOrganizer(ctx, ev.eventId);
    if (event.resultsFinalizedAt) fail("FAILED_PRECONDITION", "Results are finalized; reopen them first.");
    if (ev.status !== "submitted") fail("FAILED_PRECONDITION", "Only a submitted evaluation can be corrected.");
    const now = Date.now();
    await ctx.db.patch(evaluations, ev.id, { status: "superseded", updatedAt: now });
    const { id: _id, __version: _v, status: _s, total: _t, submittedAt: _sa, ...rest } = ev;
    const newId = await ctx.db.insert(evaluations, { ...rest, status: "draft", supersedesId: ev.id, correctionReason: reason.trim(), correctionRequestedBy: me(ctx), createdAt: now, updatedAt: now });
    for (const x of await ctx.db.find(evaluationScores, { evaluationId: ev.id })) {
      await ctx.db.insert(evaluationScores, { evaluationId: newId, criterionId: x.criterionId, score: x.score, ...defined({ feedback: x.feedback }) });
    }
    await ctx.db.patch(judgeAssignments, ev.assignmentId, { status: "in_progress", updatedAt: now });
    await audit.record(ctx, { subject: "evaluation", id: ev.id, type: "evaluation.correction_requested", data: { reason, replacement: newId } });
    await record(ctx, ev.eventId, "evaluation.correction_requested", { evaluationId: ev.id, replacement: newId });
    notify(ctx, [ev.judgeUserId], { type: "judging.assigned", title: `An organizer asked you to correct an evaluation at ${event.name}`, body: reason.trim(), data: { assignmentId: ev.assignmentId }, key: `correction:${ev.id}` });
    return newId;
  },
});

// ---------------------------------------------------------------- the organizer's view

/** Judging progress for a round: assignments, missing evaluations, conflicts, and each evaluation's total. */
export const progress = app.query({
  access: "hackground.use",
  args: { eventId: s.string(), roundId: s.string() },
  handler: async (ctx, { eventId, roundId }) => {
    await requireOrganizer(ctx, eventId);
    const round = await ctx.db.get(judgingRounds, roundId);
    if (!round || round.eventId !== eventId) fail("NOT_FOUND", "No such round.");
    const assigns = (await ctx.db.find(judgeAssignments, { roundId })).filter((a) => a.status !== "removed");
    const evs = (await ctx.db.find(evaluations, { roundId })).filter((e) => e.status !== "superseded");
    const subs = await eligibleSubmissions(ctx, eventId);
    const names = await namesOf(ctx, assigns.map((a) => a.judgeUserId));
    const rows = [];
    for (const sub of subs) {
      const team = await ctx.db.get(teams, sub.teamId);
      const v = (await ctx.db.get(submissionVersions, sub.finalVersionId!))!;
      const mine = assigns.filter((a) => a.submissionId === sub.id);
      const done = evs.filter((e) => e.submissionId === sub.id && e.status === "submitted");
      rows.push({
        submissionId: sub.id, teamName: team?.name ?? "", projectName: v.name, assigned: mine.length, submitted: done.length,
        missing: Math.max(0, round.minJudgesPerSubmission - done.length), conflicts: mine.filter((a) => a.status === "conflict").length,
        assignments: mine.map((a) => {
          const e = evs.find((x) => x.assignmentId === a.id);
          return { id: a.id, judgeUserId: a.judgeUserId, judgeName: names[a.judgeUserId]!, status: a.status, conflictNote: a.conflictNote ?? null, evaluationId: e?.id ?? null, evaluationStatus: e?.status ?? null, total: e?.total ?? null, correction: Boolean(e?.supersedesId) };
        }),
      });
    }
    return {
      round,
      totals: { assignments: assigns.length, submitted: assigns.filter((a) => a.status === "submitted").length, pending: assigns.filter((a) => a.status === "assigned" || a.status === "in_progress").length, conflicts: assigns.filter((a) => a.status === "conflict").length },
      rows,
    };
  },
});
