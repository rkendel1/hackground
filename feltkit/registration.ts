import { fail, s } from "@feltdb/feltkit";
import type { MutationCtx } from "@feltdb/feltkit";
import { app, events, registrations, organizations, profiles } from "./app.js";
import { me, eventAccess, requireOrganizer, requireStaff, activeTeamOf } from "./_access.js";
import { clean, notify, record, sha256Hex } from "./_util.js";
import { ensureProfile, namesOf } from "./_people.js";
import { registrationClosedReason } from "../shared/lifecycle.js";

/** Seats held: approved and pending registrations (a pending one keeps its place while it is decided). */
async function seatsHeld(ctx: MutationCtx, eventId: string, except?: string) {
  const regs = await ctx.db.find(registrations, { eventId });
  return regs.filter((r) => r.id !== except && (r.status === "approved" || r.status === "pending")).length;
}

/** When a seat frees up, the longest-waiting person on the waitlist takes it. */
async function promoteWaitlist(ctx: MutationCtx, event: { id: string; name: string; capacity?: number; requiresApproval: boolean }) {
  const waiting = (await ctx.db.find(registrations, { eventId: event.id })).filter((r) => r.status === "waitlisted").sort((a, b) => a.createdAt - b.createdAt);
  let held = await seatsHeld(ctx, event.id);
  for (const r of waiting) {
    if (event.capacity !== undefined && held >= event.capacity) break;
    const status = event.requiresApproval ? "pending" : "approved";
    await ctx.db.patch(registrations, r.id, { status, updatedAt: Date.now() });
    await record(ctx, event.id, "registration.promoted", { registrationId: r.id, userId: r.userId, status });
    notify(ctx, [r.userId], { type: "registration.update", title: status === "approved" ? `A place opened up: you're in ${event.name}` : `You're off the waitlist for ${event.name}; your registration is being reviewed`, data: { eventId: event.id }, key: `promoted:${r.id}:${status}` });
    held++;
  }
}

export const register = app.mutation({
  access: "hackground.use",
  args: {
    eventId: s.string(),
    answers: s.array(s.object({ questionId: s.string(), answer: s.string({ maxLength: 2000 }) })),
    country: s.optional(s.string({ minLength: 2, maxLength: 2 })),
    ageConfirmed: s.boolean(),
    inviteCode: s.optional(s.string({ maxLength: 40 })),
    acceptTerms: s.boolean(),
  },
  // Invitation codes are short: limit guessing.
  quota: [{ per: "principal", limit: 10, windowMs: 60_000 }, { per: "principal+arg:eventId", limit: 5, windowMs: 60_000 }],
  handler: async (ctx, a) => {
    const userId = me(ctx);
    const event = await ctx.db.get(events, a.eventId);
    if (!event) fail("NOT_FOUND", "No such event.");
    const access = await eventAccess(ctx, event);
    const code = a.inviteCode?.trim().toUpperCase();
    const codeValid = Boolean(code && event.inviteCodeHash && (await sha256Hex(code)) === event.inviteCodeHash);
    // A private event is reachable for registration only with its code.
    if (!access.canView && !codeValid) fail("NOT_FOUND", "No such event.");
    if (code && !codeValid) fail("INVALID_ARGUMENT", "That invitation code is not valid for this event.");
    if (event.inviteOnly && !codeValid) fail("FAILED_PRECONDITION", "This event is by invitation: enter your invitation code.");
    const org = await ctx.db.get(organizations, event.organizationId);
    if (org?.status !== "active") fail("FAILED_PRECONDITION", "This event is not taking registrations.");
    const closed = registrationClosedReason(event, Date.now());
    if (closed) fail("FAILED_PRECONDITION", closed);
    if (access.staff || access.judge) fail("FAILED_PRECONDITION", "Organizers, staff and judges of an event cannot also compete in it.");
    if (!a.acceptTerms) fail("INVALID_ARGUMENT", "Accept the event's rules and terms to register.");
    if (event.minAge !== undefined && !a.ageConfirmed) fail("FAILED_PRECONDITION", `Participants must be at least ${event.minAge}.`);
    const country = a.country?.toUpperCase();
    if (event.allowedCountries.length && (!country || !event.allowedCountries.includes(country))) fail("FAILED_PRECONDITION", `This event is open to participants in ${event.allowedCountries.join(", ")}.`);
    const answers = event.questions.map((q) => ({ questionId: q.id, answer: a.answers.find((x) => x.questionId === q.id)?.answer.trim() ?? "" }));
    for (const q of event.questions) if (q.required && !answers.find((x) => x.questionId === q.id)?.answer) fail("INVALID_ARGUMENT", `Please answer: ${q.label}`);

    const [existing] = await ctx.db.find(registrations, { eventId: event.id, userId }, { limit: 1 });
    if (existing && existing.status !== "withdrawn") {
      fail("CONFLICT", existing.status === "rejected" ? "Your registration for this event was declined." : "You are already registered for this event.");
    }
    await ensureProfile(ctx);
    const full = event.capacity !== undefined && (await seatsHeld(ctx, event.id, existing?.id)) >= event.capacity;
    if (full && !event.waitlist) fail("FAILED_PRECONDITION", "This event is full.");
    const status: "waitlisted" | "pending" | "approved" = full ? "waitlisted" : event.requiresApproval ? "pending" : "approved";
    const now = Date.now();
    const fields = { status, answers, ...(country ? { country } : {}), ageConfirmed: a.ageConfirmed, via: codeValid ? ("invite_code" as const) : ("open" as const), updatedAt: now };
    let id: string;
    if (existing) {
      id = existing.id;
      await ctx.db.patch(registrations, id, { ...fields, withdrawnAt: undefined, decidedAt: undefined, decidedBy: undefined, decisionNote: undefined, createdAt: now });
    } else {
      id = await ctx.db.insert(registrations, { eventId: event.id, userId, ...fields, createdAt: now });
    }
    await record(ctx, event.id, "registration.created", { registrationId: id, userId, status });
    const title = status === "approved" ? `You're registered for ${event.name}` : status === "pending" ? `Registration received for ${event.name}: awaiting approval` : `You're on the waitlist for ${event.name}`;
    notify(ctx, [userId], { type: "registration.update", title, data: { eventId: event.id }, key: `registered:${id}:${now}` });
    return { registrationId: id, status };
  },
});

export const withdraw = app.mutation({
  access: "hackground.use",
  args: { eventId: s.string() },
  handler: async (ctx, { eventId }) => {
    const userId = me(ctx);
    const event = await ctx.db.get(events, eventId);
    if (!event) fail("NOT_FOUND", "No such event.");
    const [r] = await ctx.db.find(registrations, { eventId, userId }, { limit: 1 });
    if (!r || r.status === "withdrawn" || r.status === "rejected") fail("NOT_FOUND", "You are not registered for this event.");
    if (!["published", "registration_open", "in_progress"].includes(event.status)) fail("FAILED_PRECONDITION", "Withdrawal is closed: submissions are already in.");
    if (await activeTeamOf(ctx, eventId, userId)) fail("FAILED_PRECONDITION", "Leave your team before withdrawing.");
    const now = Date.now();
    await ctx.db.patch(registrations, r.id, { status: "withdrawn", withdrawnAt: now, updatedAt: now });
    await record(ctx, eventId, "registration.withdrawn", { registrationId: r.id, userId });
    if (r.status === "approved" || r.status === "pending") await promoteWaitlist(ctx, event);
  },
});

/** An organizer approves, declines, or waitlists a registration. Approval respects capacity. */
export const decide = app.mutation({
  access: "hackground.use",
  args: { registrationId: s.string(), decision: s.enum(["approved", "rejected", "waitlisted"]), note: s.optional(s.string({ maxLength: 500 })) },
  handler: async (ctx, { registrationId, decision, note }) => {
    const r = await ctx.db.get(registrations, registrationId);
    if (!r) fail("NOT_FOUND", "No such registration.");
    const { event } = await requireOrganizer(ctx, r.eventId);
    if (r.status === "withdrawn") fail("FAILED_PRECONDITION", "This person withdrew.");
    if (r.status === decision) return;
    if (decision === "approved" && event.capacity !== undefined && (await seatsHeld(ctx, event.id, r.id)) >= event.capacity) {
      fail("FAILED_PRECONDITION", `The event is at capacity (${event.capacity}). Raise the capacity or decline someone first.`);
    }
    if (decision !== "approved" && (await activeTeamOf(ctx, r.eventId, r.userId))) fail("FAILED_PRECONDITION", "This person is on a team; they must leave it first.");
    const now = Date.now();
    await ctx.db.patch(registrations, r.id, { status: decision, decidedAt: now, decidedBy: me(ctx), decisionNote: clean(note), updatedAt: now });
    await record(ctx, r.eventId, "registration.decided", { registrationId: r.id, userId: r.userId, from: r.status, to: decision });
    const words = { approved: `You're in: your registration for ${event.name} was approved`, rejected: `Your registration for ${event.name} was declined`, waitlisted: `You're on the waitlist for ${event.name}` };
    notify(ctx, [r.userId], { type: "registration.update", title: words[decision], ...(clean(note) ? { body: clean(note) } : {}), data: { eventId: event.id }, key: `decided:${r.id}:${decision}:${now}` });
    if (r.status === "approved" || r.status === "pending") await promoteWaitlist(ctx, event);
  },
});

export const list = app.query({
  access: "hackground.use",
  args: { eventId: s.string(), status: s.optional(s.enum(["pending", "approved", "waitlisted", "rejected", "withdrawn"])) },
  handler: async (ctx, { eventId, status }) => {
    const { event } = await requireStaff(ctx, eventId);
    const regs = (await ctx.db.find(registrations, { eventId })).filter((r) => !status || r.status === status).sort((a, b) => a.createdAt - b.createdAt);
    const names = await namesOf(ctx, regs.map((r) => r.userId));
    const out = [];
    for (const r of regs) {
      const [p] = await ctx.db.find(profiles, { userId: r.userId }, { limit: 1 });
      const tm = await activeTeamOf(ctx, eventId, r.userId);
      out.push({
        id: r.id, userId: r.userId, name: names[r.userId]!, status: r.status, createdAt: r.createdAt, via: r.via, country: r.country ?? null,
        answers: r.answers.map((x) => ({ ...x, label: event.questions.find((q) => q.id === x.questionId)?.label ?? x.questionId })),
        skills: p?.skills ?? [], experience: p?.experience ?? null, teamId: tm?.teamId ?? null, decisionNote: r.decisionNote ?? null,
      });
    }
    return out;
  },
});
