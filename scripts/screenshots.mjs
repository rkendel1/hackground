/**
 * Walk the whole Hackground experience in a real browser, as each role, and save a screenshot of every screen to
 * docs/screenshots/ (desktop, and phone for the participant journey). Each step also asserts the page shows what it
 * should and that the browser logged no errors, so this doubles as an end-to-end check of the seeded app.
 *
 *   npm run dev            # in another terminal, on a fresh state
 *   node scripts/seed.ts
 *   node scripts/screenshots.mjs [http://localhost:3000]
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";

// Playwright is resolved like `require` does (a project install, or the machine's global one via NODE_PATH).
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const BASE = process.argv[2] ?? "http://localhost:3000";
const OUT = new URL("../docs/screenshots/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const failures = [];
const shots = [];

async function session(browser, viewport) {
  const context = await browser.newContext(viewport === "phone" ? { ...devices["iPhone 13"] } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  return { context, page, errors };
}

async function actAs(page, userId) {
  await page.goto(`${BASE}/#/home`);
  await page.waitForSelector(".dev-switch select");
  await page.selectOption(".dev-switch select", userId);
  // The shell shows the person once the session switched.
  await page.waitForFunction((id) => document.querySelector(".dev-switch select")?.value === id, userId);
  await page.waitForTimeout(400);
}

async function shot(s, name, hash, expect, opts = {}) {
  const { page, errors } = s;
  errors.length = 0;
  await page.goto(`${BASE}/${hash}`);
  try {
    for (const text of [].concat(expect)) await page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 8000 });
  } catch {
    failures.push(`${name}: expected ${JSON.stringify(expect)} on ${hash}`);
  }
  if (opts.action) {
    try {
      await opts.action(page);
    } catch (e) {
      failures.push(`${name}: ${String(e).split("\n")[0]}`);
    }
  }
  await page.waitForTimeout(500);
  // Images arrive through live queries: wait until each visible <img> finished loading.
  await page.evaluate(() => Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => (i.onload = i.onerror = r))))));
  await page.screenshot({ path: `${OUT}${name}.png`, fullPage: opts.full ?? true });
  // A refused read (404) is the expected answer on pages that check hiding; the page itself must still render.
  const bad = errors.filter((e) => !/favicon|Download the React DevTools/.test(e) && !(opts.allow404 && /status of 404/.test(e)));
  if (bad.length) failures.push(`${name}: console errors: ${bad.join(" | ")}`);
  shots.push(name);
}

const browser = await chromium.launch();
try {
  // ------------------------------------------------ visitor (signed out)
  {
    const s = await session(browser, "desktop");
    await s.page.goto(`${BASE}/#/discover`);
    await s.page.waitForSelector(".dev-switch select");
    await s.page.selectOption(".dev-switch select", "");
    await shot(s, "01-visitor-discover", "#/discover", ["Make something worth showing.", "Open Data Sprint", "Northern Lights Hack"]);
    await shot(s, "02-visitor-event-live", "#/e/open-data-sprint", ["Open Data Sprint", "Hacking", "Sign in to register"]);
    await shot(s, "03-visitor-event-challenges", "#/e/open-data-sprint/challenges", ["Transit for everyone", "Follow the budget"]);
    await shot(s, "04-visitor-event-upcoming", "#/e/northern-lights-hack", ["Northern Lights Hack", "Registration open"]);
    await shot(s, "05-visitor-event-winners", "#/e/aurora-climate-jam/results", ["Grand Prize", "Lumen Scheduler", "Leaderboard"]);
    await shot(s, "06-visitor-winners-circle", "#/winners", ["Work worth showing.", "Aurora Climate Jam", "HeatWise"]);
    await shot(s, "07-visitor-schedule", "#/e/open-data-sprint/schedule", ["Mentor office hours", "Submissions due"]);
    await shot(s, "08-visitor-signin", "#/signin", ["Development people"]);
    await shot(s, "09-visitor-draft-hidden", "#/e/fjord-ideathon", ["Not found"], { allow404: true });
    await s.context.close();
  }

  // ------------------------------------------------ participants
  {
    const s = await session(browser, "desktop");
    await actAs(s.page, "pat");
    await shot(s, "10-participant-home", "#/home", ["Welcome back, Pat", "Open Data Sprint", "Grand Prize"]);
    await shot(s, "11-participant-teams-invitation", "#/teams", ["Invitations", "Signal & Noise", "Team Lumen"]);
    await shot(s, "12-participant-event-teams", "#/e/open-data-sprint/teams", ["Signal & Noise", "Create a team"]);
    await shot(s, "13-participant-challenges", "#/challenges", ["Challenges in your events", "Transit for everyone"]);
    await shot(s, "14-participant-submissions", "#/submissions", ["Your projects", "Team Lumen"]);
    const lumen = await s.page.evaluate(async () => location.hash);
    void lumen;
    await shot(s, "15-participant-feedback-team", "#/teams", ["Team Lumen"], { action: async (p) => { await p.getByRole("link", { name: /Team Lumen/ }).first().click(); await p.getByText("Judges' feedback").waitFor({ timeout: 8000 }); await p.getByText("Membership can no longer change").waitFor({ timeout: 8000 }); if (await p.getByRole("button", { name: "Disband team" }).count()) throw new Error("Disband offered on a locked team"); } });
    await shot(s, "16-participant-inbox", "#/inbox", ["Inbox", "delivered in the app only"]);
    await shot(s, "17-participant-profile", "#/profile", ["Your builder profile", "Skills"]);
    await s.context.close();
  }
  {
    const s = await session(browser, "desktop");
    await actAs(s.page, "riley");
    await shot(s, "18-participant-submission-editor", "#/submissions", ["Signal & Noise"], { action: async (p) => { await p.getByText("Signal & Noise").first().click(); await p.getByText("Submissions close").waitFor({ timeout: 8000 }); } });
    await shot(s, "19-participant-team-leader", "#/home", ["Signal & Noise"], { action: async (p) => { await p.getByRole("link", { name: "Signal & Noise" }).first().click(); await p.getByText("Invite someone").waitFor({ timeout: 8000 }); } });
    await s.context.close();
  }

  // ------------------------------------------------ judge
  {
    const s = await session(browser, "desktop");
    await actAs(s.page, "jules");
    await shot(s, "20-judge-assignments", "#/judging", ["Your assignments", "Lumen Scheduler"]);
    await shot(s, "21-judge-scorecard-final", "#/judging", ["Lumen Scheduler"], { action: async (p) => { await p.getByText("Lumen Scheduler").first().click(); await p.getByText("Your evaluation is final").waitFor({ timeout: 8000 }); } });
    await s.context.close();
  }

  // ------------------------------------------------ organizer
  {
    const s = await session(browser, "desktop");
    await actAs(s.page, "olivia");
    await shot(s, "30-organizer-studio", "#/studio", ["Northwind Labs", "Open Data Sprint", "Aurora Climate Jam"]);
    const ids = await s.page.evaluate(() => [...document.querySelectorAll("tr")].map((r) => r.textContent));
    void ids;
    const open = async (p, name, tab) => {
      await p.goto(`${BASE}/#/studio`);
      await p.getByText(name).first().click();
      await p.waitForURL(/#\/studio\/[^/]+$/);
      if (tab) await p.getByRole("tab", { name: tab }).click();
      await p.waitForTimeout(300);
    };
    const tabShot = async (name, event, tab, expect) => {
      await open(s.page, event, tab);
      const hash = await s.page.evaluate(() => location.hash);
      await shot(s, name, hash, expect);
    };
    await tabShot("31-organizer-overview-live", "Open Data Sprint", null, ["Needs attention", "Approved"]);
    await tabShot("32-organizer-settings", "Open Data Sprint", "Settings", ["Identity", "Participation", "Registration questions"]);
    await tabShot("33-organizer-registrations", "Open Data Sprint", "Registrations", ["Quinn Alvarez", "Approve"]);
    await tabShot("34-organizer-program", "Open Data Sprint", "Program", ["Clean air alerts", "Publishes"]);
    await tabShot("35-organizer-submissions", "Open Data Sprint", "Submissions", ["Signal & Noise"]);
    await tabShot("36-organizer-announcements", "Open Data Sprint", "Announcements", ["Halfway check-in", "Scheduled"]);
    await tabShot("37-organizer-staff", "Open Data Sprint", "Staff", ["Jules Moreau", "Mentor"]);
    await tabShot("38-organizer-analytics", "Open Data Sprint", "Analytics", ["Registrations over time", "Top skills"]);
    await tabShot("39-organizer-judging", "Aurora Climate Jam", "Judging", ["Final round", "Results are finalized"]);
    await tabShot("40-organizer-results", "Aurora Climate Jam", "Results", ["Results are published.", "Standings", "Grand Prize"]);
    await tabShot("41-organizer-history", "Aurora Climate Jam", "History", ["Results published"]);
    await tabShot("42-organizer-overview-completed", "Aurora Climate Jam", null, ["Results Published"]);
    await shot(s, "43-organizer-org-settings", "#/studio", ["Northwind Labs"], { action: async (p) => { await p.getByRole("button", { name: "Organization settings" }).first().click(); await p.getByRole("heading", { name: "People" }).waitFor(); } });
    await s.context.close();
  }

  // ------------------------------------------------ platform admin
  {
    const s = await session(browser, "desktop");
    await actAs(s.page, "ada");
    await shot(s, "50-admin-platform", "#/admin", ["Hackground platform", "Northwind Labs", "Fjord Collective"]);
    await s.context.close();
  }

  // ------------------------------------------------ phone: the participant journey and the public pages
  {
    const s = await session(browser, "phone");
    await s.page.goto(`${BASE}/#/discover`);
    await s.page.waitForSelector(".dev-switch select");
    await s.page.selectOption(".dev-switch select", "");
    await shot(s, "60-phone-discover", "#/discover", ["Make something worth showing."]);
    await shot(s, "61-phone-event-live", "#/e/open-data-sprint", ["Open Data Sprint"]);
    await shot(s, "62-phone-winners-circle", "#/winners", ["Work worth showing."]);
    await actAs(s.page, "riley");
    await shot(s, "63-phone-home", "#/home", ["Welcome back, Riley"]);
    await shot(s, "64-phone-submission-editor", "#/submissions", ["Signal & Noise"], { action: async (p) => { await p.getByText("Signal & Noise").first().click(); await p.getByText("Submissions close").waitFor({ timeout: 8000 }); } });
    await shot(s, "65-phone-navigation", "#/home", ["Welcome back, Riley"], { full: false, action: async (p) => { await p.getByRole("button", { name: /menu/i }).first().click(); await p.waitForTimeout(300); } });
    // No horizontal scrolling on a phone.
    for (const h of ["#/discover", "#/e/open-data-sprint", "#/home", "#/winners"]) {
      await s.page.goto(`${BASE}/${h}`);
      await s.page.waitForTimeout(600);
      const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 1) failures.push(`phone ${h}: page is ${overflow}px wider than the screen`);
    }
    await s.context.close();
  }
} finally {
  await browser.close();
}

console.log(`${shots.length} screenshots in docs/screenshots/`);
if (failures.length) {
  console.error(`${failures.length} problem(s):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("All screens rendered what they should, with no browser errors.");
