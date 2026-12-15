/** The pure rules shared by server and UI: scoring arithmetic, ranking, and the event lifecycle. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreProblems, evaluationTotal, rank, type Criterion } from "../shared/scoring.js";
import { canTransition, STATUS_ORDER, registrationClosedReason, submissionClosedReason, teamChangesClosedReason } from "../shared/lifecycle.js";

const C: Criterion[] = [
  { id: "impact", name: "Impact", weight: 40, min: 0, max: 10, required: true },
  { id: "craft", name: "Craft", weight: 40, min: 0, max: 10, required: true },
  { id: "pitch", name: "Pitch", weight: 20, min: 1, max: 5, required: false },
];
const S = (impact: number, craft: number, pitch?: number) => [
  { criterionId: "impact", score: impact }, { criterionId: "craft", score: craft },
  ...(pitch === undefined ? [] : [{ criterionId: "pitch", score: pitch }]),
];

test("weighted totals normalize each criterion to its own range", () => {
  assert.equal(evaluationTotal(C, S(10, 10, 5)), 100);
  assert.equal(evaluationTotal(C, S(0, 0, 1)), 0);
  // impact .8*40 + craft .5*40 + pitch (3-1)/(5-1)=.5*20 = 32+20+10 = 62
  assert.equal(evaluationTotal(C, S(8, 5, 3)), 62);
  // An optional criterion left out does not count against: (.8*40 + .5*40) / 80 = 65
  assert.equal(evaluationTotal(C, S(8, 5)), 65);
  assert.equal(evaluationTotal(C, S(7, 7, 2)), 61);
});

test("score validation: range, half points, unknown and duplicate criteria, required when final", () => {
  assert.deepEqual(scoreProblems(C, S(8, 5, 3), true), []);
  assert.match(scoreProblems(C, S(11, 5), true).join(), /Impact.*between 0 and 10/);
  assert.match(scoreProblems(C, S(7.25, 5), true).join(), /steps of 0\.5/);
  assert.deepEqual(scoreProblems(C, S(7.5, 5), true), []);
  assert.match(scoreProblems(C, [{ criterionId: "nope", score: 1 }], false).join(), /nope|unknown/i);
  assert.match(scoreProblems(C, [...S(1, 1), { criterionId: "impact", score: 2 }], false).join(), /twice|duplicate/i);
  assert.match(scoreProblems(C, [{ criterionId: "impact", score: 5 }], true).join(), /"Craft" needs a score/);
  assert.deepEqual(scoreProblems(C, [{ criterionId: "impact", score: 5 }], false), [], "a draft may be partial");
});

test("ranking: score, then tie-break criterion, then judges' first places, then name; ineligible last", () => {
  const ev = (id: string, judge: string, sub: string, i: number, c: number) => ({ id, judgeUserId: judge, submissionId: sub, scores: S(i, c) });
  const rows = rank({
    criteria: C, minJudges: 2, tieBreakCriterionId: "impact",
    submissions: [{ id: "a", teamName: "Ant" }, { id: "b", teamName: "Bee" }, { id: "c", teamName: "Cat" }, { id: "d", teamName: "Dog" }],
    evaluations: [
      // a and b both average 50; b wins on impact (the tie-break).
      ev("1", "j1", "a", 4, 6), ev("2", "j2", "a", 4, 6),
      ev("3", "j1", "b", 6, 4), ev("4", "j2", "b", 6, 4),
      ev("5", "j1", "c", 10, 10), ev("6", "j2", "c", 9, 9),
      // d has one evaluation of two required: ineligible however high.
      ev("7", "j1", "d", 10, 10),
    ],
  });
  assert.deepEqual(rows.map((r) => [r.submissionId, r.rank, r.eligible]), [["c", 1, true], ["b", 2, true], ["a", 3, true], ["d", 4, false]]);
  assert.equal(rows[0]!.score, 95);
  assert.match(rows[3]!.ineligibleReason!, /1 of 2/);
  assert.equal(rows[1]!.tiedWith, undefined, "a tie-break resolved it");

  const tied = rank({ criteria: C, minJudges: 1, submissions: [{ id: "x", teamName: "Xi" }, { id: "y", teamName: "Yo" }],
    evaluations: [ev("1", "j1", "x", 5, 5), ev("2", "j2", "y", 5, 5)] });
  assert.deepEqual(tied.map((r) => r.submissionId), ["x", "y"], "an unresolved tie orders by name …");
  assert.deepEqual(tied[0]!.tiedWith, ["y"], "… and is reported, for the organizer to decide");

  const floor = rank({ criteria: C, minJudges: 1, minimumScore: 60, submissions: [{ id: "x", teamName: "Xi" }], evaluations: [ev("1", "j1", "x", 5, 5)] });
  assert.equal(floor[0]!.eligible, false);
});

test("lifecycle: only the defined transitions are allowed", () => {
  const allowed = new Set(["draft>published", "published>draft", "published>registration_open", "registration_open>published",
    "registration_open>in_progress", "in_progress>submissions_closed", "submissions_closed>in_progress", "submissions_closed>judging",
    "results_published>archived"]);
  for (const from of STATUS_ORDER) for (const to of STATUS_ORDER) assert.equal(canTransition(from, to), allowed.has(`${from}>${to}`), `${from} → ${to}`);
});

test("windows: registration, team changes and submissions close on time", () => {
  const now = 1_000_000;
  assert.equal(registrationClosedReason({ status: "registration_open" }, now), null);
  assert.match(registrationClosedReason({ status: "published" }, now)!, /not open/);
  assert.match(registrationClosedReason({ status: "registration_open", registrationClosesAt: now }, now)!, /closed/);
  assert.match(registrationClosedReason({ status: "registration_open", registrationOpensAt: now + 1 }, now)!, /not opened/);
  assert.match(teamChangesClosedReason({ status: "in_progress", teamFormationDeadline: now - 1 }, now)!, /deadline/);
  assert.match(teamChangesClosedReason({ status: "judging" }, now)!, /locked/);
  const e = { status: "in_progress" as const, submissionDeadline: now + 10 };
  assert.equal(submissionClosedReason(e, null, now), null);
  assert.match(submissionClosedReason(e, null, now + 10)!, /deadline/, "the deadline instant itself is closed");
  assert.equal(submissionClosedReason({ ...e, status: "judging" }, { status: "revision_requested", revisionDeadline: now + 50 }, now + 20), null, "a revision overrides");
  assert.match(submissionClosedReason(e, { status: "revision_requested", revisionDeadline: now + 50 }, now + 50)!, /revision deadline/);
});
