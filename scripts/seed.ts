/**
 * Seed a running Hackground (development: `npm run dev`) with a realistic history, entirely through the public API:
 * every record is created by a dev person signing in and calling the same functions the UI calls, so authorization,
 * validation, notifications and the audit trail all apply. Nothing is written to FeltDB directly.
 *
 *   node scripts/seed.ts [http://localhost:3000]
 *
 * It creates: a completed event with published winners (Aurora Climate Jam), a live event mid-hack (Open Data Sprint),
 * an upcoming event from a second organization (Northern Lights Hack), and a private draft. Run it once on a fresh
 * state: slugs are unique, so a second run stops at the first duplicate.
 */
import { createClient, type FeltKitClient } from "@feltdb/feltkit/client";
import { pathToFileURL } from "node:url";
import { api } from "../feltkit/_generated/api.ts";

let URL_ = "http://localhost:3000";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const clients = new Map<string, FeltKitClient>();

async function as(userId: string): Promise<FeltKitClient> {
  let c = clients.get(userId);
  if (!c) {
    const store = new Map<string, string>();
    c = createClient({ url: URL_, session: "bearer", context: false, tokens: { get: () => store.get("t") ?? null, set: (v: string | null) => (v === null ? store.delete("t") : store.set("t", v)) } as never });
    await c.signInAsDevUser(userId);
    clients.set(userId, c);
  }
  return c;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const svg = (body: string, w = 1200, h = 525) => b64(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${body}</svg>`);

function cover(_title: string, a: string, b: string, motif: "waves" | "grid" | "aurora") {
  const shapes = motif === "waves"
    ? Array.from({ length: 7 }, (_, i) => `<path d="M0 ${300 + i * 34} C 300 ${240 + i * 30}, 600 ${380 + i * 26}, 1200 ${280 + i * 30}" stroke="rgba(255,255,255,${0.08 + i * 0.03})" stroke-width="3" fill="none"/>`).join("")
    : motif === "grid"
      ? Array.from({ length: 60 }, (_, i) => `<rect x="${(i % 12) * 100 + 20}" y="${Math.floor(i / 12) * 100 + 30}" width="${30 + ((i * 37) % 50)}" height="${30 + ((i * 53) % 50)}" rx="8" fill="rgba(255,255,255,${0.05 + ((i * 7) % 10) / 60})"/>`).join("")
      : Array.from({ length: 5 }, (_, i) => `<ellipse cx="${200 + i * 220}" cy="${120 + (i % 2) * 60}" rx="260" ry="70" fill="rgba(134,239,172,${0.12 + i * 0.03})" transform="rotate(${-12 + i * 6} ${200 + i * 220} 120)"/>`).join("") + Array.from({ length: 40 }, (_, i) => `<circle cx="${(i * 97) % 1200}" cy="${(i * 53) % 260}" r="${1 + (i % 3)}" fill="#fff" opacity=".7"/>`).join("");
  return svg(`<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1200" height="525" fill="url(#g)"/>${shapes}`);
}

function logo(letter: string, a: string, b: string) {
  return svg(`<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="256" height="256" rx="56" fill="url(#g)"/><text x="128" y="170" text-anchor="middle" font-family="Inter, Helvetica, Arial, sans-serif" font-size="140" font-weight="800" fill="#fff">${letter}</text>`, 256, 256);
}

/** A stylized app screenshot for a project. */
function shot(title: string, accent: string, kind: "map" | "chart" | "list") {
  const content = kind === "map"
    ? Array.from({ length: 24 }, (_, i) => `<rect x="${330 + (i % 6) * 130}" y="${130 + Math.floor(i / 6) * 90}" width="120" height="80" rx="6" fill="${accent}" opacity="${0.15 + ((i * 13) % 10) / 12}"/>`).join("")
    : kind === "chart"
      ? `<polyline points="${Array.from({ length: 14 }, (_, i) => `${340 + i * 58},${480 - ((i * 37) % 9) * 30 - i * 8}`).join(" ")}" fill="none" stroke="${accent}" stroke-width="6"/>` + Array.from({ length: 14 }, (_, i) => `<rect x="${330 + i * 58}" y="${520 - ((i * 29) % 7) * 12}" width="34" height="${((i * 29) % 7) * 12 + 10}" fill="${accent}" opacity=".35"/>`).join("")
      : Array.from({ length: 6 }, (_, i) => `<rect x="330" y="${130 + i * 70}" width="780" height="54" rx="10" fill="#fff" stroke="#e5e7eb"/><circle cx="364" cy="${157 + i * 70}" r="14" fill="${accent}" opacity="${0.4 + i * 0.1}"/><rect x="394" y="${148 + i * 70}" width="${300 - i * 25}" height="16" rx="8" fill="#d1d5db"/>`).join("");
  return svg(`<rect width="1200" height="675" fill="#f8fafc"/><rect width="1200" height="64" fill="#0f172a"/><circle cx="34" cy="32" r="8" fill="#ef4444"/><circle cx="60" cy="32" r="8" fill="#f59e0b"/><circle cx="86" cy="32" r="8" fill="#22c55e"/><text x="130" y="41" font-family="Helvetica, Arial" font-size="22" fill="#e2e8f0">${title}</text><rect x="0" y="64" width="290" height="611" fill="#eef2ff"/>${Array.from({ length: 6 }, (_, i) => `<rect x="28" y="${104 + i * 56}" width="${200 - i * 12}" height="18" rx="9" fill="${i === 0 ? accent : "#c7d2fe"}"/>`).join("")}${content}`, 1200, 675);
}

async function step<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const err = e as { code?: string; message?: string };
    throw new Error(`${label}: ${err.code ?? ""} ${err.message ?? String(e)}`);
  }
}

const PROFILES: Record<string, { displayName: string; bio: string; skills: string[]; interests: string[]; experience: "beginner" | "intermediate" | "advanced" | "expert"; githubUrl?: string }> = {
  olivia: { displayName: "Olivia Okafor", bio: "Runs community programs at Northwind Labs. Has organized 14 hackathons and still loves demo day.", skills: ["community", "product"], interests: ["climate", "civic tech"], experience: "expert" },
  pat: { displayName: "Pat Nguyen", bio: "Full-stack engineer who likes maps, energy data and shipping before lunch.", skills: ["typescript", "react", "postgis"], interests: ["climate", "maps"], experience: "advanced", githubUrl: "https://github.com/example-pat" },
  quinn: { displayName: "Quinn Alvarez", bio: "Product designer. Turns messy research into interfaces people trust.", skills: ["design", "figma", "user research"], interests: ["health", "accessibility"], experience: "intermediate" },
  riley: { displayName: "Riley Chen", bio: "Data scientist working on forecasting. Python, notebooks, and too many charts.", skills: ["python", "machine learning", "data viz"], interests: ["energy", "open data"], experience: "advanced" },
  jules: { displayName: "Jules Moreau", bio: "Climate investor and former founder. Judges for impact and honesty.", skills: ["venture", "climate"], interests: ["energy transition"], experience: "expert" },
  kai: { displayName: "Kai Tanaka", bio: "Staff engineer, infrastructure. Mentors first-time hackers.", skills: ["go", "distributed systems", "kubernetes"], interests: ["open source"], experience: "expert" },
  mina: { displayName: "Mina Haddad", bio: "Student in civil engineering, learning to code through hackathons.", skills: ["python", "gis", "research"], interests: ["cities", "climate"], experience: "beginner" },
  otto: { displayName: "Otto Lindqvist", bio: "Organizer at Fjord Collective, a Nordic maker community.", skills: ["hardware", "community"], interests: ["arctic", "makers"], experience: "advanced" },
  ada: { displayName: "Ada Admin", bio: "Keeps Hackground running.", skills: ["operations"], interests: [], experience: "expert" },
};

/** Seed the app at `url`. Returns false (and writes nothing) if it already holds events, so it is safe to call on every start. */
export async function seed(url: string, opts: { force?: boolean } = {}): Promise<boolean> {
  URL_ = url;
  clients.clear();
  if (!opts.force) {
    const probe = createClient({ url, session: "bearer", context: false });
    const { events } = await probe.query(api.events.discover, {});
    if (events.length > 0) return false;
  }
  await main();
  return true;
}

async function main() {
  const now = Date.now();
  console.log(`Seeding ${URL_}`);
  for (const [id, p] of Object.entries(PROFILES)) await step(`profile ${id}`, async () => (await as(id)).mutation(api.profiles.save, p));

  // ------------------------------------------------------------ organizations
  const olivia = await as("olivia");
  const otto = await as("otto");
  const northwind = await step("org northwind", () => olivia.mutation(api.orgs.create, { name: "Northwind Labs", slug: "northwind-labs", description: "An open innovation lab for climate and civic technology.", website: "https://northwind.example.org", accentColor: "#7c3aed" }));
  await olivia.mutation(api.orgs.setLogo, { organizationId: northwind, name: "northwind.svg", contentType: "image/svg+xml", dataBase64: logo("N", "#7c3aed", "#db2777") });
  await olivia.mutation(api.orgs.setMember, { organizationId: northwind, userId: "kai", role: "staff" });
  const fjord = await step("org fjord", () => otto.mutation(api.orgs.create, { name: "Fjord Collective", slug: "fjord-collective", description: "A Nordic community of makers, hardware hackers and designers.", accentColor: "#0ea5e9" }));
  await otto.mutation(api.orgs.setLogo, { organizationId: fjord, name: "fjord.svg", contentType: "image/svg+xml", dataBase64: logo("F", "#0ea5e9", "#1e3a8a") });

  // ------------------------------------------------------------ 1. a completed event, through every stage
  const aurora = await step("event aurora", () => olivia.mutation(api.events.create, {
    organizationId: northwind, name: "Aurora Climate Jam", slug: "aurora-climate-jam", tagline: "48 hours to make the grid, and our cities, a little smarter.",
    category: "Climate", format: "hybrid", timezone: "Europe/Amsterdam", startsAt: now + HOUR, endsAt: now + 3 * DAY, submissionDeadline: now + 2 * DAY,
  }));
  await olivia.mutation(api.events.update, {
    eventId: aurora, description: "Aurora brings engineers, designers and climate researchers together for a weekend of building.\n\nBring an idea or find one here: our challenge partners bring real data and real problems.",
    tags: ["climate", "energy", "cities"], location: "Amsterdam & online", capacity: 120, minTeamSize: 1, maxTeamSize: 4, allowRevisions: true, publicLeaderboard: true,
    rules: "Teams of up to four. All code must be written during the event. Use any open-source library; credit what you use.",
    faqs: [{ question: "Do I need a team?", answer: "No. Many people form teams at kick-off; use the Teams tab to find one." }, { question: "Is it free?", answer: "Yes, thanks to our sponsors." }],
    sponsors: [{ name: "Voltline Energy", tier: "Gold", url: "https://voltline.example.com" }, { name: "City of Amsterdam", tier: "Partner" }],
    resources: [{ label: "Open grid data", url: "https://data.example.org/grid" }],
  });
  await olivia.mutation(api.events.setImage, { eventId: aurora, which: "cover", name: "aurora.svg", contentType: "image/svg+xml", dataBase64: cover("Aurora Climate Jam", "#312e81", "#be185d", "aurora") });
  const gridTrack = await olivia.mutation(api.events.saveTrack, { eventId: aurora, name: "Energy", description: "Make electricity cleaner, cheaper and more reliable." });
  await olivia.mutation(api.events.saveTrack, { eventId: aurora, name: "Cities", description: "Heat, water and mobility in dense neighborhoods." });
  const gridCh = await olivia.mutation(api.challenges.save, { eventId: aurora, title: "Grid-aware computing", summary: "Shift flexible workloads to the hours when the grid is cleanest.", type: "sponsor", sponsor: "Voltline Energy", prize: "€3,000 and a pilot with Voltline", trackId: gridTrack, resources: [{ label: "Carbon intensity API", url: "https://api.example.com/carbon" }], desiredOutcomes: "A working prototype that schedules real jobs against a carbon forecast." });
  const heatCh = await olivia.mutation(api.challenges.save, { eventId: aurora, title: "Community heat maps", summary: "Help neighborhoods see and act on summer heat risk.", type: "social_impact", prize: "Showcase at the City Climate Forum", resources: [] });
  for (const c of [gridCh, heatCh]) await olivia.mutation(api.challenges.setStatus, { challengeId: c, status: "published" });
  await olivia.mutation(api.events.transition, { eventId: aurora, to: "published" });
  await olivia.mutation(api.events.transition, { eventId: aurora, to: "registration_open" });
  for (const u of ["pat", "quinn", "riley", "mina"]) await step(`register ${u}`, async () => (await as(u)).mutation(api.registration.register, { eventId: aurora, answers: [], ageConfirmed: true, acceptTerms: true, country: "NL" }));
  const pat = await as("pat"), quinn = await as("quinn"), riley = await as("riley"), mina = await as("mina");
  const lumen = await pat.mutation(api.teams.create, { eventId: aurora, name: "Team Lumen", description: "Scheduling compute for clean hours.", visibility: "public", lookingForMembers: true, desiredSkills: ["design"] });
  await pat.mutation(api.teams.setLogo, { teamId: lumen, name: "lumen.svg", contentType: "image/svg+xml", dataBase64: logo("L", "#f59e0b", "#ef4444") });
  await quinn.mutation(api.teams.respond, { invitationId: await pat.mutation(api.teams.invite, { teamId: lumen, inviteeId: "quinn", message: "We need your design brain!" }), accept: true });
  await pat.mutation(api.teams.setChallenge, { teamId: lumen, challengeId: gridCh });
  const river = await riley.mutation(api.teams.create, { eventId: aurora, name: "Riverbank", description: "Heat risk, street by street.", visibility: "public", lookingForMembers: true, desiredSkills: [] });
  const reqId = await mina.mutation(api.teams.requestJoin, { teamId: river, message: "I study urban heat islands." });
  await riley.mutation(api.teams.decideRequest, { requestId: reqId, approve: true });
  await riley.mutation(api.teams.setChallenge, { teamId: river, challengeId: heatCh });
  await olivia.mutation(api.events.transition, { eventId: aurora, to: "in_progress" });
  await olivia.mutation(api.announcements.create, { eventId: aurora, title: "Kick-off in the main hall", body: "Welcome! Kick-off starts at 10:00 in the main hall and on the stream. Coffee is on Voltline.", audience: "everyone", teamIds: [] });

  await pat.mutation(api.submissions.saveDraft, { teamId: lumen, name: "Lumen Scheduler", tagline: "Run your batch jobs when the grid is green.", description: "Lumen reads a 48-hour carbon forecast and reschedules flexible jobs (CI, backups, ML training) into the cleanest windows, within the deadlines you set.", problem: "Data centers run around the clock, but grid carbon intensity swings by 3× within a day.", solution: "A scheduler that treats carbon as a cost and deadlines as constraints.", innovation: "Deadline-aware shifting with a guarantee: no job misses its window.", technologies: ["TypeScript", "Kubernetes", "Carbon API"], challengeId: gridCh, repositoryUrl: "https://github.com/example/lumen", demoUrl: "https://lumen.example.org" });
  await pat.mutation(api.submissions.addArtifact, { teamId: lumen, kind: "screenshot", name: "lumen-dashboard.svg", contentType: "image/svg+xml", dataBase64: shot("Lumen · Carbon-aware schedule", "#f59e0b", "chart") });
  await pat.mutation(api.submissions.checkpoint, { teamId: lumen });
  await pat.mutation(api.submissions.submit, { teamId: lumen });
  await riley.mutation(api.submissions.saveDraft, { teamId: river, name: "HeatWise", tagline: "Street-level heat risk for every neighborhood.", description: "HeatWise combines satellite land-surface temperature with tree cover and building age to show which streets need shade first.", problem: "Heat kills more people in European cities than any other weather.", solution: "An open map and a ranked list of interventions per street.", innovation: "Blends three open datasets at 10 m resolution.", technologies: ["Python", "GeoPandas", "MapLibre"], challengeId: heatCh, demoUrl: "https://heatwise.example.org" });
  await riley.mutation(api.submissions.addArtifact, { teamId: river, kind: "screenshot", name: "heatwise-map.svg", contentType: "image/svg+xml", dataBase64: shot("HeatWise · Amsterdam Oost", "#ef4444", "map") });
  await riley.mutation(api.submissions.submit, { teamId: river });

  await olivia.mutation(api.judging.addJudge, { eventId: aurora, userId: "jules", trackIds: [], panel: "Main panel" });
  await olivia.mutation(api.judging.addJudge, { eventId: aurora, userId: "kai", trackIds: [], panel: "Main panel" });
  await olivia.mutation(api.judging.saveRubric, { eventId: aurora, name: "Aurora criteria", criteria: [
    { name: "Impact", description: "How much could this reduce emissions or harm?", weight: 40, min: 0, max: 10, required: true },
    { name: "Execution", description: "Does it work? How far did they get?", weight: 40, min: 0, max: 10, required: true },
    { name: "Presentation", weight: 20, min: 0, max: 10, required: true },
  ] });
  for (const to of ["submissions_closed", "judging"] as const) await olivia.mutation(api.events.transition, { eventId: aurora, to });
  const round = await olivia.mutation(api.judging.createRound, { eventId: aurora, name: "Final round", minJudgesPerSubmission: 2 });
  await olivia.mutation(api.judging.autoAssign, { roundId: round });
  await olivia.mutation(api.judging.setRoundStatus, { roundId: round, status: "open" });
  const rubric = (await olivia.query(api.judging.rubric, { eventId: aurora }))!;
  const scores: Record<string, Record<string, number[]>> = { jules: { "Lumen Scheduler": [9, 8, 8], HeatWise: [8.5, 7, 9] }, kai: { "Lumen Scheduler": [8, 9, 7], HeatWise: [8, 7.5, 8] } };
  for (const j of ["jules", "kai"]) {
    const c = await as(j);
    for (const a of await c.query(api.judging.myAssignments)) {
      const s = scores[j]![a.projectName]!;
      await step(`evaluate ${j}`, () => c.mutation(api.judging.saveEvaluation, { assignmentId: a.id, final: true, comment: j === "jules" ? "Clear problem, credible path to impact." : "Solid engineering; I'd love to see it at scale.", scores: rubric.criteria.map((cr, i) => ({ criterionId: cr.id, score: s[i]!, feedback: i === 0 ? "Strong framing." : "" })) }));
    }
  }
  await olivia.mutation(api.judging.setRoundStatus, { roundId: round, status: "closed" });
  await olivia.mutation(api.results.saveAward, { eventId: aurora, title: "Grand Prize", kind: "place", place: 1, prize: "€5,000", sponsor: "Voltline Energy" });
  await olivia.mutation(api.results.saveAward, { eventId: aurora, title: "Runner-up", kind: "place", place: 2, prize: "€2,000" });
  const impact = await olivia.mutation(api.results.saveAward, { eventId: aurora, title: "Best Social Impact", kind: "challenge", challengeId: heatCh, prize: "Showcase at the City Climate Forum" });
  await olivia.mutation(api.results.applyRanking, { eventId: aurora });
  await olivia.mutation(api.results.setWinner, { awardId: impact, teamId: river, note: "Unanimous among the jury." });
  await olivia.mutation(api.results.finalize, { eventId: aurora });
  await olivia.mutation(api.results.publish, { eventId: aurora });
  // Move its dates into the past, as it would have happened (an audited event update).
  await olivia.mutation(api.events.update, { eventId: aurora, startsAt: now - 40 * DAY, endsAt: now - 38 * DAY, submissionDeadline: now - 38 * DAY - 6 * HOUR, judgingEndsAt: now - 37 * DAY, winnersAnnouncedAt: now - 36 * DAY });

  // ------------------------------------------------------------ 2. a live event, mid-hack
  const sprint = await step("event sprint", () => olivia.mutation(api.events.create, {
    organizationId: northwind, name: "Open Data Sprint", slug: "open-data-sprint", tagline: "Turn public data into public good, in one weekend.", category: "Civic tech",
    format: "virtual", timezone: "Europe/Amsterdam", startsAt: now - 6 * HOUR, endsAt: now + 2 * DAY, submissionDeadline: now + 30 * HOUR,
  }));
  await olivia.mutation(api.events.update, {
    eventId: sprint, description: "A remote sprint on the city's newly opened datasets: transit, budgets, air quality and more.\n\nMentors are online all weekend in the #help channel.",
    tags: ["open data", "civic", "remote"], capacity: 200, minTeamSize: 2, maxTeamSize: 5, requiresApproval: true, teamFormationDeadline: now + 6 * HOUR,
    questions: [{ id: "q1", label: "What do you want to build?", required: true }, { id: "q2", label: "Anything we should know?", required: false }],
    sponsors: [{ name: "Civic Data Fund", tier: "Gold" }], accentColor: "#059669", blindJudging: true,
  });
  await olivia.mutation(api.events.setImage, { eventId: sprint, which: "cover", name: "sprint.svg", contentType: "image/svg+xml", dataBase64: cover("Open Data Sprint", "#064e3b", "#0d9488", "grid") });
  const transit = await olivia.mutation(api.challenges.save, { eventId: sprint, title: "Transit for everyone", summary: "Make the new real-time transit feed useful for people with reduced mobility.", type: "social_impact", prize: "€1,500", resources: [{ label: "GTFS-RT feed", url: "https://data.example.org/gtfs" }] });
  const budget = await olivia.mutation(api.challenges.save, { eventId: sprint, title: "Follow the budget", summary: "Explain the city budget so a 12-year-old can follow it.", type: "problem_statement", sponsor: "Civic Data Fund", prize: "€1,500", resources: [] });
  const air = await olivia.mutation(api.challenges.save, { eventId: sprint, title: "Clean air alerts", summary: "Warn people before bad-air days, not after.", type: "ai_agents", resources: [] });
  await olivia.mutation(api.challenges.setStatus, { challengeId: transit, status: "published" });
  await olivia.mutation(api.challenges.setStatus, { challengeId: budget, status: "published" });
  await olivia.mutation(api.challenges.setStatus, { challengeId: air, status: "published", publishAt: now + 20 * HOUR });
  await olivia.mutation(api.events.addMilestone, { eventId: sprint, title: "Mentor office hours", at: now + 4 * HOUR, description: "Drop in with questions." });
  await olivia.mutation(api.events.addMilestone, { eventId: sprint, title: "Demo rehearsal", at: now + 26 * HOUR });
  await olivia.mutation(api.events.addStaff, { eventId: sprint, userId: "jules", role: "mentor", note: "Impact & pitching" });
  await olivia.mutation(api.events.transition, { eventId: sprint, to: "published" });
  await olivia.mutation(api.events.transition, { eventId: sprint, to: "registration_open" });
  for (const u of ["riley", "mina", "pat", "quinn"]) await (await as(u)).mutation(api.registration.register, { eventId: sprint, answers: [{ questionId: "q1", answer: u === "riley" ? "Accessible transit routing" : "Something with maps" }], ageConfirmed: true, acceptTerms: true });
  const regs = await olivia.query(api.registration.list, { eventId: sprint });
  for (const r of regs.filter((x) => x.userId !== "quinn")) await olivia.mutation(api.registration.decide, { registrationId: r.id, decision: "approved" });
  await olivia.mutation(api.events.transition, { eventId: sprint, to: "in_progress" });
  const signal = await riley.mutation(api.teams.create, { eventId: sprint, name: "Signal & Noise", description: "Accessible routing on live transit data.", visibility: "public", lookingForMembers: true, desiredSkills: ["design", "accessibility"] });
  await mina.mutation(api.teams.respond, { invitationId: await riley.mutation(api.teams.invite, { teamId: signal, inviteeId: "mina" }), accept: true });
  await riley.mutation(api.teams.setChallenge, { teamId: signal, challengeId: transit });
  await riley.mutation(api.teams.invite, { teamId: signal, inviteeId: "pat", message: "Want to do the frontend with us?" });
  await riley.mutation(api.submissions.saveDraft, { teamId: signal, name: "StepFree", tagline: "Step-free routes, updated every 30 seconds.", description: "StepFree combines the live transit feed with elevator status to plan routes that actually work today.", technologies: ["Python", "FastAPI", "React"], challengeId: transit });
  await riley.mutation(api.submissions.addArtifact, { teamId: signal, kind: "screenshot", name: "stepfree.svg", contentType: "image/svg+xml", dataBase64: shot("StepFree · Route planner", "#059669", "list") });
  await riley.mutation(api.submissions.checkpoint, { teamId: signal });
  await olivia.mutation(api.announcements.create, { eventId: sprint, title: "Team formation closes in 6 hours", body: "Still looking? Check the Teams tab: three teams have open seats.", audience: "participants", teamIds: [] });
  await olivia.mutation(api.announcements.create, { eventId: sprint, title: "Halfway check-in", body: "Post a screenshot of your progress in the showcase channel.", audience: "participants", teamIds: [], publishAt: now + 12 * HOUR });
  await olivia.mutation(api.judging.addJudge, { eventId: sprint, userId: "kai", trackIds: [] });

  // ------------------------------------------------------------ 3. an upcoming event, and a private draft
  const lights = await step("event lights", () => otto.mutation(api.events.create, {
    organizationId: fjord, name: "Northern Lights Hack", slug: "northern-lights-hack", tagline: "Hardware, sensors and software for the long Arctic night.", category: "Hardware",
    format: "in_person", timezone: "Europe/Oslo", startsAt: now + 21 * DAY, endsAt: now + 23 * DAY, submissionDeadline: now + 22 * DAY + 18 * HOUR,
  }));
  await otto.mutation(api.events.update, { eventId: lights, description: "Two days in Tromsø with soldering irons, sensors and good coffee.", location: "Tromsø, Norway", tags: ["hardware", "iot", "arctic"], capacity: 60, waitlist: true, minAge: 18, registrationClosesAt: now + 18 * DAY, accentColor: "#0ea5e9" });
  await otto.mutation(api.events.setImage, { eventId: lights, which: "cover", name: "lights.svg", contentType: "image/svg+xml", dataBase64: cover("Northern Lights Hack", "#0c4a6e", "#1e3a8a", "waves") });
  await otto.mutation(api.events.transition, { eventId: lights, to: "published" });
  await otto.mutation(api.events.transition, { eventId: lights, to: "registration_open" });
  await (await as("quinn")).mutation(api.registration.register, { eventId: lights, answers: [], ageConfirmed: true, acceptTerms: true });
  await otto.mutation(api.events.create, { organizationId: fjord, name: "Fjord Internal Ideathon", slug: "fjord-ideathon", category: "Internal", format: "in_person", timezone: "Europe/Oslo", startsAt: now + 60 * DAY, endsAt: now + 61 * DAY, submissionDeadline: now + 61 * DAY - 2 * HOUR });

  console.log("Seeded: Aurora Climate Jam (winners published), Open Data Sprint (live), Northern Lights Hack (registration open), Fjord Internal Ideathon (draft).");
}

// Run directly (`node scripts/seed.ts [url]`): seed unconditionally, as before.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  seed(process.argv[2] ?? "http://localhost:3000", { force: true }).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
