/**
 * Scoring and ranking. Pure and deterministic: the same evaluations always give the same totals and the same order.
 * The server computes results with it (feltkit/results.ts); the UI only displays what the server returned.
 *
 * - An evaluation's total is the weighted mean of its criterion scores, each normalized to 0-1 over the criterion's
 *   range, on a 0-100 scale. An optional criterion a judge left blank is left out of both sides of the mean.
 * - A submission's score is the mean of its submitted evaluations' totals.
 * - Order: score (desc); then the tie-break criterion's mean normalized score (desc); then how many judges ranked it
 *   first among the submissions they evaluated (desc); then team name (asc). Rows still equal on the first three are
 *   marked `tiedWith` so an organizer sees that name order decided it.
 */
export interface Criterion { id: string; name?: string; weight: number; min: number; max: number; required: boolean }
export interface ScoreInput { criterionId: string; score: number }
export interface EvaluationInput { id: string; judgeUserId: string; submissionId: string; scores: ScoreInput[] }

export class ScoringError extends Error {}

/** Validate one evaluation's scores against the rubric. Returns messages (empty: valid). */
export function scoreProblems(criteria: Criterion[], scores: ScoreInput[], final: boolean): string[] {
  const problems: string[] = [];
  const byId = new Map(criteria.map((c) => [c.id, c]));
  const seen = new Set<string>();
  for (const s of scores) {
    const c = byId.get(s.criterionId);
    if (!c) { problems.push(`Unknown criterion ${s.criterionId}.`); continue; }
    if (seen.has(s.criterionId)) problems.push(`"${c.name ?? c.id}" is scored twice.`);
    seen.add(s.criterionId);
    if (!Number.isFinite(s.score) || s.score < c.min || s.score > c.max) problems.push(`A score for "${c.name ?? c.id}" must be between ${c.min} and ${c.max}.`);
    if (!Number.isInteger(s.score * 2)) problems.push(`Scores move in steps of 0.5.`);
  }
  if (final) for (const c of criteria) if (c.required && !seen.has(c.id)) problems.push(`"${c.name ?? c.id}" needs a score.`);
  return problems;
}

function normalized(c: Criterion, score: number): number {
  return c.max === c.min ? 1 : (score - c.min) / (c.max - c.min);
}

/** The evaluation's weighted total, 0-100, rounded to 4 decimals (so totals compare exactly). */
export function evaluationTotal(criteria: Criterion[], scores: ScoreInput[]): number {
  const byId = new Map(criteria.map((c) => [c.id, c]));
  let num = 0;
  let den = 0;
  for (const s of scores) {
    const c = byId.get(s.criterionId);
    if (!c) throw new ScoringError(`Unknown criterion ${s.criterionId}`);
    num += c.weight * normalized(c, s.score);
    den += c.weight;
  }
  return den === 0 ? 0 : round4((num / den) * 100);
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export interface RankedRow {
  submissionId: string;
  teamName: string;
  evaluations: number;
  score: number;
  tieBreak: number | null;
  firstPlaces: number;
  eligible: boolean;
  ineligibleReason?: string;
  rank: number;
  tiedWith?: string[];
}

export function rank(input: {
  criteria: Criterion[];
  evaluations: EvaluationInput[];
  submissions: Array<{ id: string; teamName: string }>;
  minJudges: number;
  minimumScore?: number;
  tieBreakCriterionId?: string;
}): RankedRow[] {
  const { criteria, evaluations, submissions, minJudges, minimumScore, tieBreakCriterionId } = input;
  const tie = tieBreakCriterionId ? criteria.find((c) => c.id === tieBreakCriterionId) : undefined;
  const totals = new Map<string, number>(evaluations.map((e) => [e.id, evaluationTotal(criteria, e.scores)]));

  // Each judge's first place(s): the highest total among the evaluations that judge submitted.
  const firsts = new Map<string, number>();
  const byJudge = new Map<string, EvaluationInput[]>();
  for (const e of evaluations) byJudge.set(e.judgeUserId, [...(byJudge.get(e.judgeUserId) ?? []), e]);
  for (const list of byJudge.values()) {
    if (list.length < 2) continue;
    const best = Math.max(...list.map((e) => totals.get(e.id)!));
    for (const e of list) if (totals.get(e.id) === best) firsts.set(e.submissionId, (firsts.get(e.submissionId) ?? 0) + 1);
  }

  const rows: RankedRow[] = submissions.map((sub) => {
    const evs = evaluations.filter((e) => e.submissionId === sub.id);
    const score = evs.length ? round4(evs.reduce((a, e) => a + totals.get(e.id)!, 0) / evs.length) : 0;
    let tieBreak: number | null = null;
    if (tie) {
      const vals = evs.flatMap((e) => e.scores.filter((s) => s.criterionId === tie.id).map((s) => normalized(tie, s.score)));
      tieBreak = vals.length ? round4(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    }
    let ineligibleReason: string | undefined;
    if (evs.length < minJudges) ineligibleReason = `${evs.length} of ${minJudges} required evaluations`;
    else if (minimumScore !== undefined && score < minimumScore) ineligibleReason = `Below the minimum score of ${minimumScore}`;
    return { submissionId: sub.id, teamName: sub.teamName, evaluations: evs.length, score, tieBreak, firstPlaces: firsts.get(sub.id) ?? 0, eligible: !ineligibleReason, ...(ineligibleReason ? { ineligibleReason } : {}), rank: 0 };
  });

  const key = (r: RankedRow) => `${r.score}|${r.tieBreak ?? -1}|${r.firstPlaces}`;
  rows.sort((a, b) =>
    Number(b.eligible) - Number(a.eligible) ||
    b.score - a.score ||
    (b.tieBreak ?? -1) - (a.tieBreak ?? -1) ||
    b.firstPlaces - a.firstPlaces ||
    (a.teamName < b.teamName ? -1 : a.teamName > b.teamName ? 1 : 0),
  );
  rows.forEach((r, i) => (r.rank = i + 1));
  const groups = new Map<string, RankedRow[]>();
  for (const r of rows) if (r.eligible) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  for (const g of groups.values()) if (g.length > 1) for (const r of g) r.tiedWith = g.filter((o) => o !== r).map((o) => o.submissionId);
  return rows;
}
