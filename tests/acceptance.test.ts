/**
 * The acceptance scenario, end to end, against a real FeltDB instance. Every step is checked by reading persisted
 * state back through the application's own functions, and the runtime is restarted at the end to prove durability.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { api, withApp, person, DAY, HOUR } from "./helpers.js";

const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").toString("base64");

test("acceptance: from a new hackathon to the Winners Circle", () =>
  withApp(async (t) => {
    const olivia = person(t, "olivia");
    const [pat, quinn, riley] = ["pat", "quinn", "riley"].map((u) => person(t, u));
    const [jules, kai] = ["jules", "kai"].map((u) => person(t, u));

    // 1. An organizer creates a hackathon, publishes it, creates two challenges and opens registration.
    const organizationId = await olivia.mutation(api.orgs.create, { name: "Civic Lab", slug: "civic-lab", accentColor: "#7c3aed" });
    const now = Date.now();
    const eventId = await olivia.mutation(api.events.create, {
      organizationId, name: "Open Data Jam", slug: "open-data-jam", format: "virtual", timezone: "Europe/Berlin",
      startsAt: now + HOUR, endsAt: now + 3 * DAY, submissionDeadline: now + 2 * DAY,
    });
    await olivia.mutation(api.events.update, { eventId, description: "Build with open civic data.", minTeamSize: 1, maxTeamSize: 4, questions: [{ id: "why", label: "Why are you joining?", required: true }] });
    await olivia.mutation(api.events.transition, { eventId, to: "published" });
    const transit = await olivia.mutation(api.challenges.save, { eventId, title: "Transit for everyone", summary: "Make buses easier to use.", type: "problem_statement", resources: [] });
    const air = await olivia.mutation(api.challenges.save, { eventId, title: "Clean air", summary: "Visualize air quality.", type: "social_impact", resources: [] });
    for (const id of [transit, air]) await olivia.mutation(api.challenges.setStatus, { challengeId: id, status: "published" });
    await olivia.mutation(api.events.transition, { eventId, to: "registration_open" });

    const visitorView = await t.query(api.events.get, { slug: "open-data-jam" });
    assert.equal(visitorView.event.status, "registration_open");
    assert.equal((await t.query(api.challenges.list, { eventId })).length, 2, "a visitor sees both published challenges");
    assert.ok((await t.query(api.events.discover, {})).events.some((e) => e.id === eventId), "the event is discoverable");

    // 2. Three participants register.
    for (const p of [pat, quinn, riley]) {
      const r = await p.mutation(api.registration.register, { eventId, answers: [{ questionId: "why", answer: "To build." }], ageConfirmed: true, acceptTerms: true });
      assert.equal(r.status, "approved");
    }
    const regs = await olivia.query(api.registration.list, { eventId });
    assert.deepEqual(regs.map((r) => [r.userId, r.status]).sort(), [["pat", "approved"], ["quinn", "approved"], ["riley", "approved"]]);
    assert.equal(regs[0]!.answers[0]!.answer, "To build.");

    // 3. They create a team, invite one another, and join a challenge.
    const teamId = await pat.mutation(api.teams.create, { eventId, name: "Bus Stop", visibility: "public", lookingForMembers: true, desiredSkills: ["design", "data"] });
    const invQ = await pat.mutation(api.teams.invite, { teamId, inviteeId: "quinn", message: "Join us!" });
    const invR = await pat.mutation(api.teams.invite, { teamId, inviteeId: "riley" });
    assert.equal((await quinn.query(api.teams.mine)).invitations.length, 1);
    await quinn.mutation(api.teams.respond, { invitationId: invQ, accept: true });
    await riley.mutation(api.teams.respond, { invitationId: invR, accept: true });
    await pat.mutation(api.teams.setChallenge, { teamId, challengeId: transit });
    const team = await pat.query(api.teams.get, { teamId });
    assert.deepEqual(team.team.members.map((m) => m.userId).sort(), ["pat", "quinn", "riley"]);
    assert.equal(team.team.challenge?.id, transit);
    assert.equal(team.team.leaderId, "pat");

    // 4. The team creates a project, uploads supporting artifacts, and submits before the deadline.
    await quinn.mutation(api.submissions.saveDraft, { teamId, name: "NextBus", tagline: "Arrivals you can trust", description: "Live arrivals for every stop.", problem: "Riders wait blind.", solution: "Open GTFS feeds.", technologies: ["TypeScript", "GTFS"], challengeId: transit, demoUrl: "https://nextbus.example.org" });
    const shot = await riley.mutation(api.submissions.addArtifact, { teamId, kind: "screenshot", name: "home.png", contentType: "image/png", dataBase64: png });
    await pat.mutation(api.submissions.addArtifact, { teamId, kind: "deck", name: "pitch.pdf", contentType: "application/pdf", dataBase64: Buffer.from("%PDF-1.4 pitch").toString("base64") });
    const before = await pat.query(api.submissions.workspace, { teamId });
    assert.equal(before.submission?.status, "draft");
    assert.equal(before.versions.length, 0, "autosave writes no version");
    const submitted = await pat.mutation(api.submissions.submit, { teamId });
    assert.ok(submitted.submittedAt <= Date.now() && submitted.submittedAt < now + 2 * DAY);
    const ws = await pat.query(api.submissions.workspace, { teamId });
    assert.equal(ws.submission?.status, "submitted");
    assert.equal(ws.submission?.finalVersionId, submitted.versionId);
    const snapshot = await pat.query(api.submissions.version, { versionId: submitted.versionId });
    assert.equal(snapshot.name, "NextBus");
    assert.equal(snapshot.kind, "final");
    assert.equal(snapshot.artifacts.length, 2);
    assert.deepEqual(snapshot.team?.members.map((m) => m.userId).sort(), ["pat", "quinn", "riley"]);
    assert.match(snapshot.digest, /^[0-9a-f]{64}$/);
    const inbox = await quinn.query(api.inbox.list, {});
    assert.ok(inbox.items.some((n) => n.type === "submission.confirmed"), "every member is told the submission arrived");

    // 5. The organizer assigns two judges.
    for (const j of ["jules", "kai"]) await olivia.mutation(api.judging.addJudge, { eventId, userId: j, trackIds: [] });
    await olivia.mutation(api.judging.saveRubric, {
      eventId, name: "Main rubric", criteria: [
        { name: "Innovation", weight: 40, min: 1, max: 10, required: true },
        { name: "Technical execution", weight: 40, min: 1, max: 10, required: true },
        { name: "Presentation", weight: 20, min: 1, max: 5, required: true },
      ],
    });
    for (const to of ["in_progress", "submissions_closed", "judging"] as const) await olivia.mutation(api.events.transition, { eventId, to });
    const rubric = (await olivia.query(api.judging.rubric, { eventId }))!;
    const roundId = await olivia.mutation(api.judging.createRound, { eventId, name: "Final round", minJudgesPerSubmission: 2, tieBreakCriterionId: rubric.criteria[0]!.id });
    const auto = await olivia.mutation(api.judging.autoAssign, { roundId });
    assert.deepEqual(auto, { added: 2, shortfalls: [] });
    await olivia.mutation(api.judging.setRoundStatus, { roundId, status: "open" });

    // 6. Both judges independently evaluate the project using the published rubric.
    const [c1, c2, c3] = rubric.criteria.map((c) => c.id) as [string, string, string];
    const given = { jules: [8, 7, 4], kai: [9, 8, 5] } as const;
    for (const [who, caller] of [["jules", jules], ["kai", kai]] as const) {
      const [a] = await caller.query(api.judging.myAssignments);
      assert.ok(a, `${who} has an assignment`);
      const detail = await caller.query(api.judging.assignment, { assignmentId: a.id });
      assert.equal(detail.version.name, "NextBus");
      assert.equal(detail.evaluation, null, "a judge never sees another judge's evaluation");
      const [s1, s2, s3] = given[who];
      await caller.mutation(api.judging.saveEvaluation, { assignmentId: a.id, scores: [{ criterionId: c1, score: s1 }], comment: "draft", final: false });
      const r = await caller.mutation(api.judging.saveEvaluation, { assignmentId: a.id, scores: [{ criterionId: c1, score: s1, feedback: "Original." }, { criterionId: c2, score: s2 }, { criterionId: c3, score: s3 }], comment: `Scored by ${who}.`, final: true });
      assert.equal(r.status, "submitted");
    }

    // 7. The system calculates the configured results.
    const expected = (s: readonly number[]) => ((40 * (s[0]! - 1) / 9 + 40 * (s[1]! - 1) / 9 + 20 * (s[2]! - 1) / 4) / 100) * 100;
    const mean = Math.round(((expected(given.jules) + expected(given.kai)) / 2) * 10_000) / 10_000;
    const standings = await olivia.query(api.results.standings, { eventId });
    assert.equal(standings.rows.length, 1);
    assert.equal(standings.rows[0]!.evaluations, 2);
    assert.ok(Math.abs(standings.rows[0]!.score - mean) < 1e-3, `score ${standings.rows[0]!.score} ≈ ${mean}`);
    assert.equal(standings.rows[0]!.eligible, true);

    // 8. The organizer reviews and finalizes the winners.
    await olivia.mutation(api.judging.setRoundStatus, { roundId, status: "closed" });
    const grand = await olivia.mutation(api.results.saveAward, { eventId, title: "Grand Prize", kind: "place", place: 1, prize: "€2,000" });
    const applied = await olivia.mutation(api.results.applyRanking, { eventId });
    assert.equal(applied.filled, 1);
    const awardsBefore = await olivia.query(api.results.awardsFor, { eventId });
    assert.equal(awardsBefore.awards[0]!.winners[0]!.teamName, "Bus Stop");
    assert.equal(awardsBefore.awards[0]!.winners[0]!.basis, "ranking");
    assert.equal((await t.query(api.results.winnersCircle)).length, 0, "nothing is public before publication");
    const fin = await olivia.mutation(api.results.finalize, { eventId });
    assert.match(fin.digest, /^[0-9a-f]{64}$/);
    await olivia.mutation(api.results.publish, { eventId });

    // 9. The winning team appears in the public Winners Circle with its project and award.
    const circle = await t.query(api.results.winnersCircle);
    assert.equal(circle.length, 1);
    const award = circle[0]!.awards.find((a) => a.id === grand)!;
    assert.equal(award.title, "Grand Prize");
    assert.equal(award.prize, "€2,000");
    assert.equal(award.winners[0]!.teamName, "Bus Stop");
    assert.equal(award.winners[0]!.projectName, "NextBus");
    assert.deepEqual(award.winners[0]!.members.map((m) => m.userId).sort(), ["pat", "quinn", "riley"]);
    assert.ok(award.winners[0]!.imageBlobId, "the project's screenshot is shown");
    const pic = await t.query(api.submissions.blob, { blobId: award.winners[0]!.imageBlobId! });
    assert.equal(pic.dataBase64, png, "a visitor can load the winning project's public screenshot");
    assert.equal((await t.query(api.submissions.version, { versionId: submitted.versionId })).name, "NextBus", "the winning project is public");
    const fb = await pat.query(api.results.feedback, { teamId });
    assert.equal(fb.evaluations.length, 2);
    assert.equal(fb.rank, 1);

    // Every transition left evidence in the audit trail.
    const history = (await olivia.query(api.events.history, { eventId })).map((h) => h.type);
    for (const type of ["event.created", "registration.created", "team.created", "team.joined", "submission.submitted", "evaluation.submitted", "winner.set", "results.finalized"]) {
      assert.ok(history.includes(type), `audit has ${type}`);
    }
    void shot;

    // Durability: a restarted runtime serves the same results.
    await t.restart();
    const again = await t.query(api.results.winnersCircle);
    assert.equal(again[0]!.awards[0]!.winners[0]!.projectName, "NextBus");
    assert.equal((await person(t, "pat").query(api.submissions.workspace, { teamId })).submission?.status, "submitted");
  }));
