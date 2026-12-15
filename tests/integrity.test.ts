/**
 * Security and integrity: each test tries something the rules forbid, through the real API on a real FeltDB, and
 * checks it is refused and that nothing changed. Frontend restrictions play no part here.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { api, withApp, openEvent, reg, person, rejects, DAY, HOUR, type T } from "./helpers.js";

const b64 = (s: string) => Buffer.from(s).toString("base64");

/** Two teams (A: pat+quinn, B: riley) with A's project submitted, judging open with jules assigned to A only. */
async function judgedEvent(t: T) {
  const { eventId, organizer, organizationId } = await openEvent(t);
  for (const u of ["pat", "quinn", "riley"]) await reg(t, u, eventId);
  const pat = person(t, "pat");
  const riley = person(t, "riley");
  const teamA = await pat.mutation(api.teams.create, { eventId, name: "Team A", visibility: "public", lookingForMembers: true, desiredSkills: [] });
  await person(t, "quinn").mutation(api.teams.respond, { invitationId: await pat.mutation(api.teams.invite, { teamId: teamA, inviteeId: "quinn" }), accept: true });
  const teamB = await riley.mutation(api.teams.create, { eventId, name: "Team B", visibility: "public", lookingForMembers: false, desiredSkills: [] });
  await pat.mutation(api.submissions.saveDraft, { teamId: teamA, name: "Alpha", tagline: "A", description: "Alpha project" });
  const artA = await pat.mutation(api.submissions.addArtifact, { teamId: teamA, kind: "document", name: "secret.txt", contentType: "text/plain", dataBase64: b64("team A secret") });
  const vA = await pat.mutation(api.submissions.submit, { teamId: teamA });
  await riley.mutation(api.submissions.saveDraft, { teamId: teamB, name: "Beta", tagline: "B", description: "Beta project" });
  const vB = await riley.mutation(api.submissions.submit, { teamId: teamB });
  for (const j of ["jules", "kai"]) await organizer.mutation(api.judging.addJudge, { eventId, userId: j, trackIds: [] });
  await organizer.mutation(api.judging.saveRubric, { eventId, name: "R", criteria: [{ name: "Impact", weight: 1, min: 0, max: 10, required: true }] });
  for (const to of ["in_progress", "submissions_closed", "judging"] as const) await organizer.mutation(api.events.transition, { eventId, to });
  const roundId = await organizer.mutation(api.judging.createRound, { eventId, name: "R1", minJudgesPerSubmission: 1 });
  const subs = await organizer.query(api.submissions.forEvent, { eventId });
  const subA = subs.find((x) => x.teamId === teamA)!.id;
  const subB = subs.find((x) => x.teamId === teamB)!.id;
  const judges = await organizer.query(api.judging.listJudges, { eventId });
  await organizer.mutation(api.judging.assign, { roundId, judgeId: judges.find((j) => j.userId === "jules")!.id, submissionIds: [subA] });
  await organizer.mutation(api.judging.assign, { roundId, judgeId: judges.find((j) => j.userId === "kai")!.id, submissionIds: [subB] });
  await organizer.mutation(api.judging.setRoundStatus, { roundId, status: "open" });
  const ws = await pat.query(api.submissions.workspace, { teamId: teamA });
  const blobA = ws.artifacts.find((a) => a.id === artA)!.blobId;
  return { eventId, organizationId, organizer, teamA, teamB, vA, vB, subA, subB, roundId, blobA };
}

test("participants cannot read another team's private submission, files or workspace", () =>
  withApp(async (t) => {
    const x = await judgedEvent(t);
    const riley = person(t, "riley");
    await rejects(riley.query(api.submissions.workspace, { teamId: x.teamA }), "FORBIDDEN");
    await rejects(riley.query(api.submissions.version, { versionId: x.vA.versionId }), "NOT_FOUND");
    await rejects(riley.query(api.submissions.blob, { blobId: x.blobA }), "NOT_FOUND");
    await rejects(t.query(api.submissions.blob, { blobId: x.blobA }), "NOT_FOUND"); // anonymous
    await rejects(person(t, "mina").query(api.submissions.version, { versionId: x.vA.versionId }), "NOT_FOUND");
    assert.equal((await t.query(api.submissions.showcase, { eventId: x.eventId })).length, 0, "nothing is public before results");
    // The team itself, and the event's organizers, can.
    assert.equal((await person(t, "quinn").query(api.submissions.blob, { blobId: x.blobA })).dataBase64, b64("team A secret"));
    assert.equal((await x.organizer.query(api.submissions.version, { versionId: x.vA.versionId })).name, "Alpha");
  }));

test("judges reach only their own assignments and cannot evaluate unassigned submissions", () =>
  withApp(async (t) => {
    const x = await judgedEvent(t);
    const jules = person(t, "jules");
    const kai = person(t, "kai");
    const [julesA] = await jules.query(api.judging.myAssignments);
    const [kaiB] = await kai.query(api.judging.myAssignments);
    assert.equal(julesA!.projectName, "Alpha");
    assert.equal((await jules.query(api.judging.myAssignments)).length, 1);
    // jules cannot open or score kai's assignment (team B) …
    await rejects(jules.query(api.judging.assignment, { assignmentId: kaiB!.id }), "NOT_FOUND");
    await rejects(jules.mutation(api.judging.saveEvaluation, { assignmentId: kaiB!.id, scores: [], final: false }), "NOT_FOUND");
    // … nor read team B's project at all.
    await rejects(jules.query(api.submissions.version, { versionId: x.vB.versionId }), "NOT_FOUND");
    // A judge cannot assign themselves.
    const judges = await x.organizer.query(api.judging.listJudges, { eventId: x.eventId });
    await rejects(jules.mutation(api.judging.assign, { roundId: x.roundId, judgeId: judges.find((j) => j.userId === "jules")!.id, submissionIds: [x.subB] }), "FORBIDDEN");
    // A participant is not a judge.
    await rejects(person(t, "pat").mutation(api.judging.saveEvaluation, { assignmentId: julesA!.id, scores: [], final: false }), "NOT_FOUND");
    // A removed judge loses access.
    await x.organizer.mutation(api.judging.removeJudge, { judgeId: judges.find((j) => j.userId === "kai")!.id });
    await rejects(kai.query(api.judging.assignment, { assignmentId: kaiB!.id }), "NOT_FOUND");
    assert.equal((await kai.query(api.judging.myAssignments)).length, 0);
  }));

test("blind judging hides the team from judges", () =>
  withApp(async (t) => {
    const { eventId, organizer } = await openEvent(t);
    await organizer.mutation(api.events.update, { eventId, blindJudging: true });
    await reg(t, "pat", eventId);
    const teamId = await person(t, "pat").mutation(api.teams.create, { eventId, name: "Hidden Team", visibility: "public", lookingForMembers: false, desiredSkills: [] });
    await person(t, "pat").mutation(api.submissions.saveDraft, { teamId, name: "P", tagline: "t", description: "d" });
    await person(t, "pat").mutation(api.submissions.submit, { teamId });
    await organizer.mutation(api.judging.addJudge, { eventId, userId: "jules", trackIds: [] });
    await organizer.mutation(api.judging.saveRubric, { eventId, name: "R", criteria: [{ name: "Impact", weight: 1, min: 0, max: 10, required: true }] });
    for (const to of ["in_progress", "submissions_closed", "judging"] as const) await organizer.mutation(api.events.transition, { eventId, to });
    const roundId = await organizer.mutation(api.judging.createRound, { eventId, name: "R1", minJudgesPerSubmission: 1 });
    await organizer.mutation(api.judging.autoAssign, { roundId });
    const [a] = await person(t, "jules").query(api.judging.myAssignments);
    assert.equal(a!.teamName, null);
    const detail = await person(t, "jules").query(api.judging.assignment, { assignmentId: a!.id });
    assert.equal(detail.version.team, null);
    assert.ok(!JSON.stringify(detail).includes("Hidden Team"));
  }));

test("teams cannot work on or submit for another team", () =>
  withApp(async (t) => {
    const { eventId } = await openEvent(t);
    for (const u of ["pat", "riley"]) await reg(t, u, eventId);
    const teamA = await person(t, "pat").mutation(api.teams.create, { eventId, name: "Team A", visibility: "public", lookingForMembers: true, desiredSkills: [] });
    await person(t, "riley").mutation(api.teams.create, { eventId, name: "Team B", visibility: "public", lookingForMembers: true, desiredSkills: [] });
    await person(t, "pat").mutation(api.submissions.saveDraft, { teamId: teamA, name: "Alpha", tagline: "A", description: "D" });
    const riley = person(t, "riley");
    await rejects(riley.mutation(api.submissions.submit, { teamId: teamA }), "FORBIDDEN");
    await rejects(riley.mutation(api.submissions.saveDraft, { teamId: teamA, name: "Hijacked" }), "FORBIDDEN");
    await rejects(riley.mutation(api.submissions.addArtifact, { teamId: teamA, kind: "other", name: "x", contentType: "text/plain", dataBase64: b64("x") }), "FORBIDDEN");
    await rejects(riley.mutation(api.teams.invite, { teamId: teamA, inviteeId: "riley" }), "FORBIDDEN");
    await rejects(riley.mutation(api.teams.disband, { teamId: teamA }), "FORBIDDEN");
    const ws = await person(t, "pat").query(api.submissions.workspace, { teamId: teamA });
    assert.equal(ws.project?.name, "Alpha");
    assert.equal(ws.submission?.status, "draft");
  }));

test("organizers cannot reach another organization's private data", () =>
  withApp(async (t) => {
    const { eventId, organizationId } = await openEvent(t, "olivia");
    await reg(t, "pat", eventId);
    await person(t, "olivia").mutation(api.events.update, { eventId, visibility: "private" });
    const draft = await person(t, "olivia").mutation(api.events.create, { organizationId, name: "Secret draft", slug: "secret-draft", format: "virtual", timezone: "UTC", startsAt: Date.now() + DAY, endsAt: Date.now() + 3 * DAY, submissionDeadline: Date.now() + 2 * DAY });
    await openEvent(t, "otto", { slug: "otto-jam" });
    const otto = person(t, "otto");
    for (const [fn, args] of [
      [api.registration.list, { eventId }], [api.events.manage, { eventId }], [api.events.operations, { eventId }], [api.analytics.event, { eventId }],
      [api.events.history, { eventId }], [api.submissions.forEvent, { eventId }], [api.judging.listJudges, { eventId }], [api.events.manage, { eventId: draft }],
    ] as const) await rejects(otto.query(fn as never, args as never), "NOT_FOUND");
    await rejects(otto.query(api.orgs.members, { organizationId }), "NOT_FOUND");
    await rejects(otto.query(api.events.forOrganization, { organizationId }), "NOT_FOUND");
    await rejects(otto.mutation(api.events.update, { eventId, name: "Taken over" }), "NOT_FOUND");
    await rejects(otto.mutation(api.events.create, { organizationId, name: "Intruder", slug: "intruder", format: "virtual", timezone: "UTC", startsAt: Date.now() + DAY, endsAt: Date.now() + 3 * DAY, submissionDeadline: Date.now() + 2 * DAY }), "NOT_FOUND");
    await rejects(otto.mutation(api.judging.addJudge, { eventId, userId: "otto", trackIds: [] }), "NOT_FOUND");
    await rejects(otto.mutation(api.orgs.setMember, { organizationId, userId: "otto", role: "owner" }), "NOT_FOUND");
    // The private event, and the draft, do not exist for outsiders.
    await rejects(otto.query(api.events.get, { slug: "olivia-build-night" }), "NOT_FOUND");
    await rejects(t.query(api.events.get, { slug: "secret-draft" }), "NOT_FOUND");
    // An organizer's staff role in one org grants nothing elsewhere.
    await person(t, "olivia").mutation(api.orgs.setMember, { organizationId, userId: "mina", role: "staff" });
    await rejects(person(t, "mina").query(api.registration.list, { eventId: (await otto.query(api.events.get, { slug: "otto-jam" })).event.id }), "NOT_FOUND");
    assert.equal((await person(t, "mina").query(api.registration.list, { eventId })).length, 1, "staff of the right org can");
    await rejects(person(t, "mina").mutation(api.registration.decide, { registrationId: (await person(t, "olivia").query(api.registration.list, { eventId }))[0]!.id, decision: "rejected" }), "FORBIDDEN", /organizers/);
  }));

test("scores cannot be changed by anyone else, are final once submitted, and corrections keep the original", () =>
  withApp(async (t) => {
    const x = await judgedEvent(t);
    const jules = person(t, "jules");
    const [a] = await jules.query(api.judging.myAssignments);
    const crit = (await x.organizer.query(api.judging.rubric, { eventId: x.eventId }))!.criteria[0]!.id;
    await rejects(jules.mutation(api.judging.saveEvaluation, { assignmentId: a!.id, scores: [{ criterionId: crit, score: 11 }], final: true }), "INVALID_ARGUMENT", /between 0 and 10/);
    await rejects(jules.mutation(api.judging.saveEvaluation, { assignmentId: a!.id, scores: [], final: true }), "INVALID_ARGUMENT", /needs a score/);
    const ev = await jules.mutation(api.judging.saveEvaluation, { assignmentId: a!.id, scores: [{ criterionId: crit, score: 6 }], final: true });
    // Final: the judge cannot change it, nor can anyone else.
    await rejects(jules.mutation(api.judging.saveEvaluation, { assignmentId: a!.id, scores: [{ criterionId: crit, score: 10 }], final: true }), "FAILED_PRECONDITION", /final/);
    await rejects(person(t, "kai").mutation(api.judging.saveEvaluation, { assignmentId: a!.id, scores: [{ criterionId: crit, score: 10 }], final: true }), "NOT_FOUND");
    await rejects(person(t, "pat").mutation(api.judging.requestCorrection, { evaluationId: ev.evaluationId, reason: "please" }), "FORBIDDEN");
    await openEvent(t, "otto", { slug: "otto-jam" });
    await rejects(person(t, "otto").mutation(api.judging.requestCorrection, { evaluationId: ev.evaluationId, reason: "please" }), "NOT_FOUND");
    // The rubric is locked once an evaluation is in.
    await rejects(x.organizer.mutation(api.judging.saveRubric, { eventId: x.eventId, name: "R", criteria: [{ name: "Other", weight: 1, min: 0, max: 5, required: true }] }), "FAILED_PRECONDITION");
    // The organizer's correction: original kept (superseded), the judge revises a new draft.
    const replacement = await x.organizer.mutation(api.judging.requestCorrection, { evaluationId: ev.evaluationId, reason: "Typo in score" });
    const p1 = await x.organizer.query(api.judging.progress, { eventId: x.eventId, roundId: x.roundId });
    assert.equal(p1.rows.find((r) => r.submissionId === x.subA)!.assignments[0]!.evaluationId, replacement);
    const r2 = await jules.mutation(api.judging.saveEvaluation, { assignmentId: a!.id, scores: [{ criterionId: crit, score: 7 }], final: true });
    assert.equal(r2.evaluationId, replacement);
    assert.equal(r2.total, 70);
    const standings = await x.organizer.query(api.results.standings, { eventId: x.eventId });
    assert.equal(standings.rows.find((r) => r.submissionId === x.subA)!.score, 70, "only the current evaluation counts");
  }));

test("results can be finalized and published only by the event's organizers, in order", () =>
  withApp(async (t) => {
    const x = await judgedEvent(t);
    const crit = (await x.organizer.query(api.judging.rubric, { eventId: x.eventId }))!.criteria[0]!.id;
    for (const j of ["jules", "kai"]) {
      const [a] = await person(t, j).query(api.judging.myAssignments);
      await person(t, j).mutation(api.judging.saveEvaluation, { assignmentId: a!.id, scores: [{ criterionId: crit, score: j === "jules" ? 9 : 5 }], final: true });
    }
    const awardId = await x.organizer.mutation(api.results.saveAward, { eventId: x.eventId, title: "Winner", kind: "place", place: 1 });
    await rejects(x.organizer.mutation(api.results.finalize, { eventId: x.eventId }), "FAILED_PRECONDITION", /round/);
    await x.organizer.mutation(api.judging.setRoundStatus, { roundId: x.roundId, status: "closed" });
    await rejects(x.organizer.mutation(api.results.finalize, { eventId: x.eventId }), "FAILED_PRECONDITION", /no winner/);
    await rejects(x.organizer.mutation(api.results.publish, { eventId: x.eventId }), "FAILED_PRECONDITION", /Finalize/);
    await x.organizer.mutation(api.results.applyRanking, { eventId: x.eventId });
    // Participants and judges are told why; a stranger is told nothing.
    for (const [who, code] of [["pat", "FORBIDDEN"], ["jules", "FORBIDDEN"], ["mina", "NOT_FOUND"]] as const) {
      await rejects(person(t, who).mutation(api.results.finalize, { eventId: x.eventId }), code);
      await rejects(person(t, who).mutation(api.results.publish, { eventId: x.eventId }), code);
      await rejects(person(t, who).mutation(api.results.setWinner, { awardId, teamId: x.teamB }), code);
    }
    await rejects(x.organizer.mutation(api.events.transition, { eventId: x.eventId, to: "results_published" }), "FAILED_PRECONDITION");
    await x.organizer.mutation(api.results.finalize, { eventId: x.eventId });
    await rejects(x.organizer.mutation(api.results.setWinner, { awardId, teamId: x.teamB }), "FAILED_PRECONDITION", /finalized/);
    const [ja] = await person(t, "jules").query(api.judging.myAssignments);
    await rejects(x.organizer.mutation(api.judging.requestCorrection, { evaluationId: ja!.evaluation!.id, reason: "late" }), "FAILED_PRECONDITION");
    // Finalized results freeze the judging setup too.
    await rejects(x.organizer.mutation(api.judging.addJudge, { eventId: x.eventId, userId: "otto", trackIds: [] }), "FAILED_PRECONDITION", /finalized/);
    await rejects(x.organizer.mutation(api.judging.removeJudge, { judgeId: (await x.organizer.query(api.judging.listJudges, { eventId: x.eventId }))[0]!.id }), "FAILED_PRECONDITION", /finalized/);
    await rejects(x.organizer.mutation(api.judging.createRound, { eventId: x.eventId, name: "Late", minJudgesPerSubmission: 1 }), "FAILED_PRECONDITION", /finalized/);
    assert.equal((await t.query(api.results.forEvent, { eventId: x.eventId })).published, false, "not public until published");
    await x.organizer.mutation(api.results.publish, { eventId: x.eventId });
    const pub = await t.query(api.results.forEvent, { eventId: x.eventId });
    assert.equal(pub.published, true);
    assert.equal(pub.awards[0]!.winners[0]!.teamName, "Team A");
    assert.equal(pub.leaderboard, null, "no public leaderboard unless the organizer turned it on");
  }));

test("registration: duplicates, capacity, waitlist promotion and concurrent sign-ups", () =>
  withApp(async (t) => {
    const { eventId, organizer } = await openEvent(t, "olivia", { capacity: 2 });
    await organizer.mutation(api.events.update, { eventId, waitlist: false });
    assert.equal((await reg(t, "pat", eventId)).status, "approved");
    await rejects(reg(t, "pat", eventId), "CONFLICT", /already registered/);
    // Two people race for the last seat: exactly one gets it.
    const race = await Promise.allSettled([reg(t, "quinn", eventId), reg(t, "riley", eventId)]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1, JSON.stringify(race.map((r) => r.status)));
    const loser = race.findIndex((r) => r.status === "rejected") === 0 ? "quinn" : "riley";
    await rejects(reg(t, loser, eventId), "FAILED_PRECONDITION", /full/);
    assert.equal((await organizer.query(api.registration.list, { eventId, status: "approved" })).length, 2);
    // With a waitlist: the next person waits, and takes a seat when one frees up.
    await organizer.mutation(api.events.update, { eventId, waitlist: true });
    assert.equal((await reg(t, "mina", eventId)).status, "waitlisted");
    await rejects(organizer.mutation(api.registration.decide, { registrationId: (await organizer.query(api.registration.list, { eventId, status: "waitlisted" }))[0]!.id, decision: "approved" }), "FAILED_PRECONDITION", /capacity/);
    await person(t, "pat").mutation(api.registration.withdraw, { eventId });
    const after = await organizer.query(api.registration.list, { eventId });
    assert.equal(after.find((r) => r.userId === "mina")!.status, "approved");
    assert.equal(after.filter((r) => r.status === "approved").length, 2);
    // Concurrent duplicates from one person: one registration.
    const { eventId: e2 } = await openEvent(t, "otto", { slug: "otto-jam" });
    await Promise.allSettled([reg(t, "jules", e2), reg(t, "jules", e2)]);
    assert.equal((await person(t, "otto").query(api.registration.list, { eventId: e2 })).length, 1);
  }));

test("registration: eligibility, questions, invitation codes, approval and closed windows", () =>
  withApp(async (t) => {
    const { eventId, organizer } = await openEvent(t, "olivia", { requiresApproval: true });
    await organizer.mutation(api.events.update, { eventId, minAge: 18, allowedCountries: ["DE", "FR"], questions: [{ id: "q", label: "Your idea?", required: true }] });
    await rejects(reg(t, "pat", eventId, { ageConfirmed: false, country: "DE", answers: [{ questionId: "q", answer: "x" }] }), "FAILED_PRECONDITION", /18/);
    await rejects(reg(t, "pat", eventId, { country: "US", answers: [{ questionId: "q", answer: "x" }] }), "FAILED_PRECONDITION", /DE, FR/);
    await rejects(reg(t, "pat", eventId, { country: "DE" }), "INVALID_ARGUMENT", /Your idea/);
    await rejects(reg(t, "pat", eventId, { country: "DE", answers: [{ questionId: "q", answer: "x" }], acceptTerms: false }), "INVALID_ARGUMENT");
    const r = await reg(t, "pat", eventId, { country: "de", answers: [{ questionId: "q", answer: "x" }] });
    assert.equal(r.status, "pending");
    // Pending participants cannot form teams until approved.
    await rejects(person(t, "pat").mutation(api.teams.create, { eventId, name: "Early", visibility: "public", lookingForMembers: false, desiredSkills: [] }), "FAILED_PRECONDITION", /approved/);
    await organizer.mutation(api.registration.decide, { registrationId: r.registrationId, decision: "approved" });
    assert.ok((await person(t, "pat").query(api.inbox.list, {})).items.some((n) => /approved/.test(n.title)));
    // Staff and judges cannot compete.
    await organizer.mutation(api.judging.addJudge, { eventId, userId: "jules", trackIds: [] });
    await rejects(reg(t, "jules", eventId, { country: "DE", answers: [{ questionId: "q", answer: "x" }] }), "FAILED_PRECONDITION", /judges/);
    // Private, invite-only event: invisible without the code, open with it; wrong codes refused.
    await organizer.mutation(api.events.update, { eventId, visibility: "private", inviteOnly: true, minAge: 0, allowedCountries: [], questions: [] });
    const code = (await organizer.mutation(api.events.setInviteCode, { eventId, enabled: true }))!;
    assert.match(code, /^[A-Z0-9]{6,10}$/);
    await rejects(reg(t, "quinn", eventId), "NOT_FOUND");
    await rejects(reg(t, "quinn", eventId, { inviteCode: "WRONGCODE1" }), "NOT_FOUND");
    assert.equal((await reg(t, "quinn", eventId, { inviteCode: code.toLowerCase() })).status, "pending");
    const manage = await organizer.query(api.events.manage, { eventId });
    assert.ok(!("inviteCodeHash" in manage.event), "the code's hash is never sent");
    // Closed window.
    await organizer.mutation(api.events.update, { eventId, registrationClosesAt: Date.now() - 1000, registrationOpensAt: Date.now() - 2 * DAY });
    await rejects(reg(t, "riley", eventId, { inviteCode: code }), "FAILED_PRECONDITION", /closed/);
  }));

test("team size, membership rules and invitation expiry", () =>
  withApp(async (t) => {
    const { eventId } = await openEvent(t, "olivia", { minTeamSize: 2, maxTeamSize: 2 });
    for (const u of ["pat", "quinn", "riley", "mina"]) await reg(t, u, eventId);
    const pat = person(t, "pat");
    const teamId = await pat.mutation(api.teams.create, { eventId, name: "Pair", visibility: "public", lookingForMembers: true, desiredSkills: [] });
    await pat.mutation(api.submissions.saveDraft, { teamId, name: "P", tagline: "t", description: "d" });
    await rejects(pat.mutation(api.submissions.submit, { teamId }), "FAILED_PRECONDITION", /at least 2/);
    await rejects(pat.mutation(api.teams.create, { eventId, name: "Second", visibility: "public", lookingForMembers: true, desiredSkills: [] }), "FAILED_PRECONDITION", /already on a team/);
    const invQ = await pat.mutation(api.teams.invite, { teamId, inviteeId: "quinn" });
    const invR = await pat.mutation(api.teams.invite, { teamId, inviteeId: "riley" });
    await rejects(pat.mutation(api.teams.invite, { teamId, inviteeId: "quinn" }), "CONFLICT");
    await rejects(person(t, "riley").mutation(api.teams.respond, { invitationId: invQ, accept: true }), "NOT_FOUND", undefined);
    await person(t, "quinn").mutation(api.teams.respond, { invitationId: invQ, accept: true });
    await rejects(person(t, "riley").mutation(api.teams.respond, { invitationId: invR, accept: true }), "FAILED_PRECONDITION", /full/);
    await rejects(person(t, "mina").mutation(api.teams.requestJoin, { teamId }), "FAILED_PRECONDITION", /full/);
    await rejects(pat.mutation(api.teams.invite, { teamId, inviteeId: "mina" }), "FAILED_PRECONDITION", /full/);
    // The leader cannot leave without handing over; leadership moves; the old leader may then leave.
    await rejects(pat.mutation(api.teams.leave, { teamId }), "FAILED_PRECONDITION", /leadership/);
    await pat.mutation(api.teams.transferLeadership, { teamId, userId: "quinn" });
    await pat.mutation(api.teams.leave, { teamId });
    const team = await person(t, "quinn").query(api.teams.get, { teamId });
    assert.deepEqual(team.team.members.map((m) => [m.userId, m.role]), [["quinn", "leader"]]);
    // Join by request, decided by the leader.
    const req = await person(t, "mina").mutation(api.teams.requestJoin, { teamId, message: "I design." });
    await rejects(pat.mutation(api.teams.decideRequest, { requestId: req, approve: true }), "FORBIDDEN");
    await person(t, "quinn").mutation(api.teams.decideRequest, { requestId: req, approve: true });
    assert.equal((await person(t, "quinn").query(api.teams.get, { teamId })).team.members.length, 2);
    // An invitation expires after three days.
    const solo = await pat.mutation(api.teams.create, { eventId, name: "Solo", visibility: "private", lookingForMembers: false, desiredSkills: [] });
    const late = await pat.mutation(api.teams.invite, { teamId: solo, inviteeId: "riley" });
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 3 * DAY + HOUR });
    try {
      await rejects(person(t, "riley").mutation(api.teams.respond, { invitationId: late, accept: true }), "FAILED_PRECONDITION", /expired/);
    } finally {
      mock.timers.reset();
    }
    assert.equal((await pat.query(api.teams.get, { teamId: solo })).team.members.length, 1);
    // Private teams are invisible to outsiders.
    await rejects(person(t, "riley").query(api.teams.get, { teamId: solo }), "NOT_FOUND");
    assert.ok(!(await t.query(api.teams.discover, { eventId })).teams.some((x) => x.id === solo));
  }));

test("submission deadlines: drafts versus final, versions, revisions, and the deadline itself", () =>
  withApp(async (t) => {
    const { eventId, organizer } = await openEvent(t);
    await reg(t, "pat", eventId);
    const pat = person(t, "pat");
    const teamId = await pat.mutation(api.teams.create, { eventId, name: "Solo", visibility: "public", lookingForMembers: false, desiredSkills: [] });
    await pat.mutation(api.submissions.saveDraft, { teamId, name: "One" });
    await rejects(pat.mutation(api.submissions.submit, { teamId }), "FAILED_PRECONDITION", /tagline, description/);
    await pat.mutation(api.submissions.saveDraft, { teamId, tagline: "t", description: "first" });
    const cp = await pat.mutation(api.submissions.checkpoint, { teamId });
    let ws = await pat.query(api.submissions.workspace, { teamId });
    assert.equal(ws.submission?.status, "draft", "a checkpoint is not a submission");
    assert.equal(ws.versions[0]!.kind, "checkpoint");
    const v2 = await pat.mutation(api.submissions.submit, { teamId });
    await pat.mutation(api.submissions.saveDraft, { teamId, description: "second" });
    const v3 = await pat.mutation(api.submissions.submit, { teamId });
    assert.deepEqual([cp.number, v2.number, v3.number], [1, 2, 3]);
    const old = await pat.query(api.submissions.version, { versionId: v2.versionId });
    assert.equal(old.description, "first", "an earlier version never changes");
    ws = await pat.query(api.submissions.workspace, { teamId });
    assert.equal(ws.submission?.finalVersionId, v3.versionId, "judges see the latest final version");
    // After the deadline nothing changes: not the working copy, not the files, not the submission.
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * DAY + HOUR });
    try {
      await rejects(pat.mutation(api.submissions.submit, { teamId }), "FAILED_PRECONDITION", /deadline/);
      await rejects(pat.mutation(api.submissions.saveDraft, { teamId, description: "late" }), "FAILED_PRECONDITION", /deadline/);
      await rejects(pat.mutation(api.submissions.addArtifact, { teamId, kind: "other", name: "late.txt", contentType: "text/plain", dataBase64: b64("late") }), "FAILED_PRECONDITION", /deadline/);
    } finally {
      mock.timers.reset();
    }
    // A revision reopens the team's submission until the revision's own deadline.
    await organizer.mutation(api.events.update, { eventId, allowRevisions: true });
    const subId = (await organizer.query(api.submissions.forEvent, { eventId }))[0]!.id;
    await organizer.mutation(api.submissions.requestRevision, { submissionId: subId, note: "Add a demo link.", deadline: Date.now() + 3 * DAY });
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * DAY + HOUR });
    try {
      await pat.mutation(api.submissions.saveDraft, { teamId, demoUrl: "https://demo.example.org" });
      const v4 = await pat.mutation(api.submissions.submit, { teamId });
      assert.equal(v4.number, 4);
    } finally {
      mock.timers.reset();
    }
    await rejects(pat.mutation(api.submissions.saveDraft, { teamId, demoUrl: "javascript:alert(1)" }), "INVALID_ARGUMENT", /https/);
    assert.equal((await pat.query(api.submissions.workspace, { teamId })).submission?.status, "submitted");
  }));

test("event lifecycle refuses invalid transitions", () =>
  withApp(async (t) => {
    const { eventId, organizer } = await openEvent(t);
    await rejects(organizer.mutation(api.events.transition, { eventId, to: "judging" }), "FAILED_PRECONDITION", /cannot go/);
    await rejects(organizer.mutation(api.events.transition, { eventId, to: "archived" }), "FAILED_PRECONDITION");
    await reg(t, "pat", eventId);
    await organizer.mutation(api.events.transition, { eventId, to: "published" });
    await rejects(organizer.mutation(api.events.transition, { eventId, to: "draft" }), "FAILED_PRECONDITION", /registrations/);
    await rejects(person(t, "pat").mutation(api.events.transition, { eventId, to: "registration_open" }), "FORBIDDEN");
    await rejects(organizer.mutation(api.events.update, { eventId, endsAt: Date.now() }), "INVALID_ARGUMENT", /end after/);
  }));

test("public and private visibility; anonymous callers", () =>
  withApp(async (t) => {
    const { eventId, organizer } = await openEvent(t);
    await rejects(t.query(api.dashboard.mine), "UNAUTHORIZED");
    await rejects(t.mutation(api.registration.register, { eventId, answers: [], ageConfirmed: true, acceptTerms: true }), "UNAUTHORIZED");
    assert.ok((await t.query(api.events.discover, {})).events.some((e) => e.id === eventId));
    await organizer.mutation(api.events.update, { eventId, visibility: "unlisted" });
    assert.ok(!(await t.query(api.events.discover, {})).events.some((e) => e.id === eventId), "unlisted: not in Discover");
    assert.equal((await t.query(api.events.get, { slug: "olivia-build-night" })).event.id, eventId, "… but reachable by its link");
    // A draft challenge, or one scheduled for later, is not shown to participants.
    const ch = await organizer.mutation(api.challenges.save, { eventId, title: "Later", summary: "s", type: "technical", resources: [] });
    await organizer.mutation(api.challenges.setStatus, { challengeId: ch, status: "published", publishAt: Date.now() + DAY });
    assert.equal((await t.query(api.challenges.list, { eventId })).length, 0);
    assert.equal((await organizer.query(api.challenges.list, { eventId })).length, 1);
    // Platform moderation: a suspended organization's events disappear for the public.
    const orgId = (await organizer.query(api.orgs.mine))[0]!.id;
    await rejects(person(t, "pat").mutation(api.orgs.setStatus, { organizationId: orgId, status: "suspended", reason: "spam" }), "FORBIDDEN");
    await t.as("ada").mutation(api.orgs.setStatus, { organizationId: orgId, status: "suspended", reason: "Reported spam" });
    await rejects(t.query(api.events.get, { slug: "olivia-build-night" }), "NOT_FOUND");
    await rejects(reg(t, "pat", eventId), "NOT_FOUND");
    assert.equal((await t.as("ada").query(api.analytics.platform)).totals.organizations, 1);
    await rejects(person(t, "olivia").query(api.analytics.platform), "FORBIDDEN");
  }));

test("announcements reach only their audience; scheduled ones wait for their time", () =>
  withApp(async (t) => {
    const { eventId, organizer } = await openEvent(t);
    for (const u of ["pat", "riley"]) await reg(t, u, eventId);
    const teamId = await person(t, "pat").mutation(api.teams.create, { eventId, name: "Team A", visibility: "public", lookingForMembers: false, desiredSkills: [] });
    await organizer.mutation(api.judging.addJudge, { eventId, userId: "jules", trackIds: [] });
    await organizer.mutation(api.announcements.create, { eventId, title: "For judges", body: "Judges meet at 5.", audience: "judges", teamIds: [] });
    await organizer.mutation(api.announcements.create, { eventId, title: "For Team A", body: "Your table is 4.", audience: "teams", teamIds: [teamId] });
    await organizer.mutation(api.announcements.create, { eventId, title: "Welcome", body: "Hello all.", audience: "participants", teamIds: [] });
    const titles = async (u: string) => (await person(t, u).query(api.announcements.forEvent, { eventId })).map((a) => a.title).sort();
    assert.deepEqual(await titles("pat"), ["For Team A", "Welcome"]);
    assert.deepEqual(await titles("riley"), ["Welcome"]);
    assert.deepEqual(await titles("jules"), ["For judges"]);
    assert.deepEqual((await t.query(api.announcements.forEvent, { eventId })).length, 0);
    assert.ok((await person(t, "riley").query(api.inbox.list, {})).items.some((n) => n.title.endsWith("Welcome")));
    assert.ok(!(await person(t, "riley").query(api.inbox.list, {})).items.some((n) => n.title.endsWith("For Team A")));
    await rejects(person(t, "pat").mutation(api.announcements.create, { eventId, title: "x", body: "y", audience: "participants", teamIds: [] }), "FORBIDDEN");
    // Scheduled: invisible to participants until the release job runs at its time.
    await organizer.mutation(api.announcements.create, { eventId, title: "Later", body: "Soon.", audience: "participants", teamIds: [], publishAt: Date.now() + HOUR });
    assert.ok(!(await titles("riley")).includes("Later"));
    const early = await t.runtime.runServices();
    void early;
    assert.ok(!(await titles("riley")).includes("Later"), "not before its time");
    mock.timers.enable({ apis: ["Date"], now: Date.now() + HOUR + 60_000 });
    try {
      await t.runtime.runServices();
    } finally {
      mock.timers.reset();
    }
    assert.ok((await titles("riley")).includes("Later"), "released by the job at its time");
  }));
