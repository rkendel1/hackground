/**
 * Hackground: the application's server side. Who may call what (roles), and every durable entity (collections).
 *
 * Authorization has two layers, both on the server:
 *   1. FeltKit roles (below) decide whether a caller may reach a function at all. Every account is a `member`;
 *      platform administrators also hold `admin`.
 *   2. Resource rules (feltkit/_access.ts) decide what a caller may do to *this* organization, event, team,
 *      submission or evaluation, from the stored memberships. Every handler calls them; nothing relies on the UI.
 *
 * Organizations are modelled here rather than with FeltKit workspaces: a session works in one workspace at a time and
 * workspace-scoped data is invisible to everyone else, but a hackathon is public across organizations, and judges and
 * mentors belong to events, not to the organizing workspace (docs/architecture.md, "Why not FeltKit workspaces").
 */
import { feltkit, s } from "@feltdb/feltkit";

export const app = feltkit({
  name: "hackground",
  description: "Hackground: host, run and remember hackathons, from registration to the Winners Circle.",
  roles: {
    // Every account. Fine-grained rights come from memberships (feltkit/_access.ts), checked in every handler.
    // notifications.read/update: the caller's own inbox only (the Notifications service enforces ownership).
    // jobs.create/execute: an organizer's scheduled announcement is released by a job that runs as them.
    member: ["hackground.use", "notifications.read", "notifications.update", "jobs.create", "jobs.execute"],
    // Platform administrators: moderation and platform analytics, plus Studio's service configuration.
    admin: ["platform.*", "configuration.*", "intelligence.*", "credential.*", "feltkit.operations.*", "jobs.*"],
  },
  auth: {
    accounts: { roles: ["member"] },
    // ALLOW_HTTP_SIGN_IN=1 lets the session cookie travel over plain http (local network testing only).
    session: { cookie: process.env.ALLOW_HTTP_SIGN_IN === "1" ? "insecure" : "auto" },
  },
  dev: {
    users: [
      { id: "olivia", name: "Olivia Okafor", roles: ["member"] },
      { id: "pat", name: "Pat Nguyen", roles: ["member"] },
      { id: "quinn", name: "Quinn Alvarez", roles: ["member"] },
      { id: "riley", name: "Riley Chen", roles: ["member"] },
      { id: "jules", name: "Jules Moreau", roles: ["member"] },
      { id: "kai", name: "Kai Tanaka", roles: ["member"] },
      { id: "mina", name: "Mina Haddad", roles: ["member"] },
      { id: "otto", name: "Otto Lindqvist", roles: ["member"] },
      { id: "ada", name: "Ada Admin", roles: ["member", "admin"] },
    ],
  },
  services: {
    notifications: {
      types: [
        "registration.update", "team.invitation", "team.request", "team.update", "submission.confirmed",
        "submission.revision", "judging.assigned", "announcement", "results.published",
      ],
    },
    configuration: true,
    jobs: { handlers: { "announcement.release": "announcements:release" } },
    intelligence: true,
  },
});

const url = () => s.optional(s.string({ maxLength: 500 }));
const text = (max: number) => s.optional(s.string({ maxLength: max }));
const link = s.object({ label: s.string({ minLength: 1, maxLength: 120 }), url: s.string({ minLength: 1, maxLength: 500 }) });

// ---------------------------------------------------------------- people

/**
 * ParticipantProfile. The User is the FeltKit account (its principal id is `userId` everywhere); the profile is
 * what the person shows of themselves.
 */
export const profiles = app.collection(
  "profiles",
  {
    userId: s.string({ minLength: 1 }),
    displayName: s.string({ minLength: 1, maxLength: 80 }),
    avatarBlobId: s.optional(s.string()),
    bio: text(2000),
    skills: s.array(s.string({ maxLength: 40 })),
    interests: s.array(s.string({ maxLength: 40 })),
    experience: s.enum(["beginner", "intermediate", "advanced", "expert"]),
    portfolioUrl: url(),
    githubUrl: url(),
    linkedinUrl: url(),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { unique: [["userId"]] },
);

// ---------------------------------------------------------------- organizations (the tenant boundary)

export const organizations = app.collection(
  "organizations",
  {
    name: s.string({ minLength: 2, maxLength: 80 }),
    slug: s.string({ minLength: 2, maxLength: 60, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" }),
    description: text(2000),
    website: url(),
    logoBlobId: s.optional(s.string()),
    accentColor: s.optional(s.string({ pattern: "^#[0-9a-fA-F]{6}$" })),
    status: s.enum(["active", "suspended"]),
    createdBy: s.string(),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { unique: [["slug"]] },
);

export const orgMemberships = app.collection(
  "orgMemberships",
  {
    organizationId: s.ref("organizations"),
    userId: s.string(),
    role: s.enum(["owner", "organizer", "staff"]),
    status: s.enum(["active", "removed"]),
    addedBy: s.string(),
    createdAt: s.number(),
    endedAt: s.optional(s.number()),
  },
  { unique: [["organizationId", "userId"]], indexes: [{ fields: ["userId"] }] },
);

// ---------------------------------------------------------------- events

export const EVENT_STATUSES = [
  "draft", "published", "registration_open", "in_progress", "submissions_closed", "judging", "results_published", "archived",
] as const;

export const events = app.collection(
  "events",
  {
    organizationId: s.ref("organizations"),
    slug: s.string({ minLength: 2, maxLength: 60, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" }),
    name: s.string({ minLength: 2, maxLength: 120 }),
    tagline: text(200),
    description: text(10000),
    category: s.string({ maxLength: 40 }),
    tags: s.array(s.string({ maxLength: 30 })),
    visibility: s.enum(["public", "unlisted", "private"]),
    format: s.enum(["in_person", "virtual", "hybrid"]),
    location: text(200),
    website: url(),
    links: s.array(link),
    coverBlobId: s.optional(s.string()),
    logoBlobId: s.optional(s.string()),
    accentColor: s.optional(s.string({ pattern: "^#[0-9a-fA-F]{6}$" })),
    status: s.enum(EVENT_STATUSES),
    timezone: s.string({ minLength: 1, maxLength: 60 }),
    // Schedule (epoch ms). Enforcement reads these together with `status`.
    registrationOpensAt: s.optional(s.number()),
    registrationClosesAt: s.optional(s.number()),
    startsAt: s.number(),
    endsAt: s.number(),
    teamFormationDeadline: s.optional(s.number()),
    submissionDeadline: s.number(),
    judgingEndsAt: s.optional(s.number()),
    winnersAnnouncedAt: s.optional(s.number()),
    // Participation
    participation: s.enum(["individual", "team", "either"]),
    minTeamSize: s.integer({ minimum: 1, maximum: 50 }),
    maxTeamSize: s.integer({ minimum: 1, maximum: 50 }),
    requiresApproval: s.boolean(),
    capacity: s.optional(s.integer({ minimum: 1 })),
    waitlist: s.boolean(),
    /** SHA-256 of the invitation code; the code itself is shown once to the organizer. */
    inviteCodeHash: s.optional(s.string()),
    inviteOnly: s.boolean(),
    eligibility: text(2000),
    minAge: s.optional(s.integer({ minimum: 0, maximum: 120 })),
    allowedCountries: s.array(s.string({ minLength: 2, maxLength: 2 })),
    questions: s.array(s.object({ id: s.string({ minLength: 1, maxLength: 40 }), label: s.string({ minLength: 1, maxLength: 300 }), required: s.boolean() })),
    // Content
    rules: text(20000),
    terms: text(20000),
    faqs: s.array(s.object({ question: s.string({ maxLength: 300 }), answer: s.string({ maxLength: 4000 }) })),
    resources: s.array(link),
    sponsors: s.array(s.object({ name: s.string({ minLength: 1, maxLength: 80 }), url: url(), tier: s.optional(s.string({ maxLength: 30 })) })),
    // Competition settings
    allowRevisions: s.boolean(),
    blindJudging: s.boolean(),
    publicLeaderboard: s.boolean(),
    projectsPublic: s.boolean(),
    // Results (set only through results:finalize / results:publish)
    resultsFinalizedAt: s.optional(s.number()),
    resultsFinalizedBy: s.optional(s.string()),
    resultsPublishedAt: s.optional(s.number()),
    createdBy: s.string(),
    createdAt: s.number(),
    updatedAt: s.number(),
    publishedAt: s.optional(s.number()),
  },
  { unique: [["slug"]], indexes: [{ fields: ["organizationId"] }, { fields: ["status"] }] },
);

/** Event-scoped staff: organizers added to one event, operations staff, and mentors. Judges are `judges`. */
export const eventMemberships = app.collection(
  "eventMemberships",
  {
    eventId: s.ref("events"),
    userId: s.string(),
    role: s.enum(["organizer", "staff", "mentor"]),
    status: s.enum(["active", "removed"]),
    note: text(300),
    addedBy: s.string(),
    createdAt: s.number(),
    endedAt: s.optional(s.number()),
  },
  { unique: [["eventId", "userId", "role"]], indexes: [{ fields: ["userId"] }] },
);

export const registrations = app.collection(
  "registrations",
  {
    eventId: s.ref("events"),
    userId: s.string(),
    status: s.enum(["pending", "approved", "waitlisted", "rejected", "withdrawn"]),
    answers: s.array(s.object({ questionId: s.string(), answer: s.string({ maxLength: 2000 }) })),
    country: s.optional(s.string({ minLength: 2, maxLength: 2 })),
    ageConfirmed: s.boolean(),
    via: s.enum(["open", "invite_code"]),
    createdAt: s.number(),
    updatedAt: s.number(),
    decidedAt: s.optional(s.number()),
    decidedBy: s.optional(s.string()),
    decisionNote: text(500),
    withdrawnAt: s.optional(s.number()),
  },
  { unique: [["eventId", "userId"]], indexes: [{ fields: ["userId"] }, { fields: ["eventId", "status"] }] },
);

export const milestones = app.collection(
  "milestones",
  {
    eventId: s.ref("events"),
    title: s.string({ minLength: 1, maxLength: 120 }),
    description: text(1000),
    at: s.number(),
    createdAt: s.number(),
  },
  { indexes: [{ fields: ["eventId"] }] },
);

export const tracks = app.collection(
  "tracks",
  {
    eventId: s.ref("events"),
    name: s.string({ minLength: 1, maxLength: 80 }),
    description: text(2000),
    order: s.integer({ minimum: 0 }),
    createdAt: s.number(),
  },
  { unique: [["eventId", "name"]] },
);

export const CHALLENGE_TYPES = ["open_innovation", "problem_statement", "sponsor", "technical", "ai_agents", "social_impact", "industry"] as const;

export const challenges = app.collection(
  "challenges",
  {
    eventId: s.ref("events"),
    trackId: s.optional(s.string()),
    title: s.string({ minLength: 2, maxLength: 140 }),
    summary: s.string({ maxLength: 400 }),
    type: s.enum(CHALLENGE_TYPES),
    problemStatement: text(10000),
    background: text(10000),
    targetAudience: text(2000),
    desiredOutcomes: text(4000),
    technicalRequirements: text(4000),
    constraints: text(4000),
    evaluationCriteria: text(4000),
    eligibility: text(2000),
    prize: text(500),
    sponsor: text(120),
    resources: s.array(link),
    status: s.enum(["draft", "published"]),
    /** Shown to participants from this time; null or past: as soon as it is published. */
    publishAt: s.optional(s.number()),
    createdBy: s.string(),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { indexes: [{ fields: ["eventId"] }] },
);

export const challengeBookmarks = app.collection(
  "challengeBookmarks",
  { challengeId: s.ref("challenges"), eventId: s.string(), userId: s.string(), createdAt: s.number() },
  { unique: [["challengeId", "userId"]], indexes: [{ fields: ["userId"] }] },
);

// ---------------------------------------------------------------- teams

export const teams = app.collection(
  "teams",
  {
    eventId: s.ref("events"),
    name: s.string({ minLength: 2, maxLength: 60 }),
    description: text(2000),
    logoBlobId: s.optional(s.string()),
    visibility: s.enum(["public", "private"]),
    lookingForMembers: s.boolean(),
    desiredSkills: s.array(s.string({ maxLength: 40 })),
    challengeId: s.optional(s.string()),
    trackId: s.optional(s.string()),
    leaderId: s.string(),
    solo: s.boolean(),
    status: s.enum(["active", "disbanded"]),
    createdAt: s.number(),
    updatedAt: s.number(),
    disbandedAt: s.optional(s.number()),
  },
  { unique: [["eventId", "name"]], indexes: [{ fields: ["eventId"] }] },
);

/** One person's time on a team. Never deleted: leaving or removal ends it (status, endedAt). */
export const teamMemberships = app.collection(
  "teamMemberships",
  {
    teamId: s.ref("teams"),
    eventId: s.string(),
    userId: s.string(),
    role: s.enum(["leader", "member"]),
    status: s.enum(["active", "left", "removed"]),
    via: s.enum(["created", "invitation", "request"]),
    joinedAt: s.number(),
    endedAt: s.optional(s.number()),
    endedBy: s.optional(s.string()),
  },
  { indexes: [{ fields: ["teamId"] }, { fields: ["eventId", "userId"] }, { fields: ["userId"] }] },
);

export const teamInvitations = app.collection(
  "teamInvitations",
  {
    teamId: s.ref("teams"),
    eventId: s.string(),
    inviteeId: s.string(),
    invitedBy: s.string(),
    message: text(500),
    status: s.enum(["pending", "accepted", "declined", "revoked"]),
    expiresAt: s.number(),
    createdAt: s.number(),
    respondedAt: s.optional(s.number()),
  },
  { indexes: [{ fields: ["teamId"] }, { fields: ["inviteeId"] }] },
);

export const teamJoinRequests = app.collection(
  "teamJoinRequests",
  {
    teamId: s.ref("teams"),
    eventId: s.string(),
    requesterId: s.string(),
    message: text(500),
    status: s.enum(["pending", "approved", "rejected", "withdrawn"]),
    createdAt: s.number(),
    decidedAt: s.optional(s.number()),
    decidedBy: s.optional(s.string()),
  },
  { indexes: [{ fields: ["teamId"] }, { fields: ["requesterId"] }] },
);

// ---------------------------------------------------------------- projects and submissions

/** The project's content fields, shared by the working copy (projects) and every snapshot (submissionVersions). */
export const projectContent = {
  name: s.string({ maxLength: 120 }),
  tagline: s.string({ maxLength: 200 }),
  description: s.string({ maxLength: 20000 }),
  problem: s.string({ maxLength: 8000 }),
  solution: s.string({ maxLength: 8000 }),
  innovation: s.string({ maxLength: 8000 }),
  technologies: s.array(s.string({ maxLength: 40 })),
  challengeId: s.optional(s.string()),
  repositoryUrl: url(),
  demoUrl: url(),
  videoUrl: url(),
};

/** The team's working copy, autosaved as they type. One per team. */
export const projects = app.collection(
  "projects",
  {
    eventId: s.ref("events"),
    teamId: s.ref("teams"),
    ...projectContent,
    updatedAt: s.number(),
    updatedBy: s.string(),
    createdAt: s.number(),
  },
  { unique: [["teamId"]], indexes: [{ fields: ["eventId"] }] },
);

/** The team's entry in the competition: its state and the version judges see. One per team. */
export const submissions = app.collection(
  "submissions",
  {
    eventId: s.ref("events"),
    teamId: s.ref("teams"),
    projectId: s.ref("projects"),
    status: s.enum(["draft", "submitted", "revision_requested", "withdrawn"]),
    /** The latest final (submitted) version: what judges evaluate. */
    finalVersionId: s.optional(s.string()),
    versionCount: s.integer({ minimum: 0 }),
    firstSubmittedAt: s.optional(s.number()),
    lastSubmittedAt: s.optional(s.number()),
    revisionNote: text(2000),
    revisionDeadline: s.optional(s.number()),
    revisionRequestedBy: s.optional(s.string()),
    visibility: s.enum(["public", "private"]),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { unique: [["teamId"]], indexes: [{ fields: ["eventId"] }] },
);

/** An immutable snapshot of the project. Never patched or deleted after it is written. */
export const submissionVersions = app.collection(
  "submissionVersions",
  {
    submissionId: s.ref("submissions"),
    eventId: s.string(),
    teamId: s.string(),
    number: s.integer({ minimum: 1 }),
    kind: s.enum(["checkpoint", "final"]),
    ...projectContent,
    artifactIds: s.array(s.string()),
    memberIds: s.array(s.string()),
    createdBy: s.string(),
    createdAt: s.number(),
    /** SHA-256 over the snapshot's content, so a copy can be checked against it. */
    digest: s.string(),
  },
  { unique: [["submissionId", "number"]], indexes: [{ fields: ["submissionId"] }] },
);

export const submissionArtifacts = app.collection(
  "submissionArtifacts",
  {
    eventId: s.string(),
    teamId: s.ref("teams"),
    projectId: s.ref("projects"),
    blobId: s.ref("blobs"),
    kind: s.enum(["screenshot", "image", "document", "deck", "source", "other"]),
    name: s.string({ minLength: 1, maxLength: 200 }),
    contentType: s.string({ maxLength: 120 }),
    size: s.integer({ minimum: 0 }),
    uploadedBy: s.string(),
    createdAt: s.number(),
    /** Removed from the working copy. Still served to anyone who may see a version that includes it. */
    removedAt: s.optional(s.number()),
  },
  { indexes: [{ fields: ["projectId"] }] },
);

/**
 * Stored bytes (base64), readable only through functions that authorize against what the blob is attached to
 * (see docs/feltkit-gaps.md G1 for why the Files service is not used for private artifacts).
 */
export const blobs = app.collection(
  "blobs",
  {
    ownerId: s.string(),
    purpose: s.enum(["avatar", "org_logo", "event_cover", "event_logo", "team_logo", "artifact", "challenge_doc"]),
    /** What it was uploaded for: "event:<id>", "team:<id>", "user:<id>", "org:<id>", "challenge:<id>". */
    scope: s.string(),
    name: s.string({ maxLength: 200 }),
    contentType: s.string({ maxLength: 120 }),
    size: s.integer({ minimum: 0 }),
    sha256: s.string(),
    data: s.string(),
    createdAt: s.number(),
  },
  { indexes: [{ fields: ["scope"] }] },
);

/** Supporting documents organizers attach to a challenge (public with the challenge). */
export const challengeDocuments = app.collection(
  "challengeDocuments",
  { challengeId: s.ref("challenges"), eventId: s.string(), blobId: s.ref("blobs"), name: s.string(), contentType: s.string(), size: s.integer(), createdAt: s.number(), createdBy: s.string() },
  { indexes: [{ fields: ["challengeId"] }] },
);

// ---------------------------------------------------------------- judging

export const judges = app.collection(
  "judges",
  {
    eventId: s.ref("events"),
    userId: s.string(),
    panel: s.optional(s.string({ maxLength: 80 })),
    /** Tracks this judge covers; empty means every track. */
    trackIds: s.array(s.string()),
    status: s.enum(["active", "removed"]),
    addedBy: s.string(),
    createdAt: s.number(),
  },
  { unique: [["eventId", "userId"]], indexes: [{ fields: ["userId"] }] },
);

export const rubrics = app.collection(
  "rubrics",
  {
    eventId: s.ref("events"),
    name: s.string({ minLength: 1, maxLength: 80 }),
    /** Set when the first evaluation is submitted against it; criteria cannot change after that. */
    lockedAt: s.optional(s.number()),
    createdAt: s.number(),
  },
  { indexes: [{ fields: ["eventId"] }] },
);

export const rubricCriteria = app.collection(
  "rubricCriteria",
  {
    rubricId: s.ref("rubrics"),
    eventId: s.string(),
    name: s.string({ minLength: 1, maxLength: 80 }),
    description: text(1000),
    weight: s.number({ minimum: 0, maximum: 100 }),
    min: s.integer({ minimum: 0, maximum: 100 }),
    max: s.integer({ minimum: 1, maximum: 100 }),
    required: s.boolean(),
    order: s.integer({ minimum: 0 }),
  },
  { indexes: [{ fields: ["rubricId"] }] },
);

export const judgingRounds = app.collection(
  "judgingRounds",
  {
    eventId: s.ref("events"),
    rubricId: s.ref("rubrics"),
    name: s.string({ minLength: 1, maxLength: 80 }),
    order: s.integer({ minimum: 1 }),
    status: s.enum(["setup", "open", "closed"]),
    minJudgesPerSubmission: s.integer({ minimum: 1, maximum: 20 }),
    /** How equal totals are ordered: a criterion's average, then the number of judges' first places, then name. */
    tieBreakCriterionId: s.optional(s.string()),
    /** Every required criterion must reach this score from each judge for a project to be eligible for awards. */
    minimumScore: s.optional(s.number()),
    createdAt: s.number(),
    openedAt: s.optional(s.number()),
    closedAt: s.optional(s.number()),
  },
  { indexes: [{ fields: ["eventId"] }] },
);

export const judgeAssignments = app.collection(
  "judgeAssignments",
  {
    eventId: s.string(),
    roundId: s.ref("judgingRounds"),
    judgeId: s.ref("judges"),
    judgeUserId: s.string(),
    submissionId: s.ref("submissions"),
    teamId: s.string(),
    status: s.enum(["assigned", "in_progress", "submitted", "conflict", "removed"]),
    conflictNote: text(500),
    assignedBy: s.string(),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { unique: [["roundId", "judgeUserId", "submissionId"]], indexes: [{ fields: ["judgeUserId"] }, { fields: ["roundId"] }, { fields: ["submissionId"] }] },
);

/**
 * A judge's evaluation of one submission version. Final once submitted: a correction supersedes it with a new
 * evaluation (supersedesId) and keeps the old one as it was.
 */
export const evaluations = app.collection(
  "evaluations",
  {
    eventId: s.string(),
    roundId: s.ref("judgingRounds"),
    assignmentId: s.ref("judgeAssignments"),
    submissionId: s.string(),
    submissionVersionId: s.string(),
    teamId: s.string(),
    judgeUserId: s.string(),
    status: s.enum(["draft", "submitted", "superseded"]),
    comment: text(8000),
    /** Weighted total on a 0-100 scale, computed by the server at submission. */
    total: s.optional(s.number()),
    submittedAt: s.optional(s.number()),
    supersedesId: s.optional(s.string()),
    correctionReason: text(1000),
    correctionRequestedBy: s.optional(s.string()),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { indexes: [{ fields: ["assignmentId"] }, { fields: ["roundId"] }, { fields: ["judgeUserId"] }] },
);

export const evaluationScores = app.collection(
  "evaluationScores",
  {
    evaluationId: s.ref("evaluations"),
    criterionId: s.string(),
    score: s.number(),
    feedback: text(4000),
  },
  { unique: [["evaluationId", "criterionId"]] },
);

// ---------------------------------------------------------------- results

export const AWARD_KINDS = ["overall", "place", "track", "challenge", "sponsor", "peoples_choice", "honorable_mention", "special"] as const;

export const awards = app.collection(
  "awards",
  {
    eventId: s.ref("events"),
    title: s.string({ minLength: 1, maxLength: 120 }),
    kind: s.enum(AWARD_KINDS),
    place: s.optional(s.integer({ minimum: 1, maximum: 10 })),
    trackId: s.optional(s.string()),
    challengeId: s.optional(s.string()),
    sponsor: text(120),
    prize: text(300),
    description: text(2000),
    order: s.integer({ minimum: 0 }),
    createdAt: s.number(),
  },
  { indexes: [{ fields: ["eventId"] }] },
);

/** A team named for an award, with what was known when it was decided (provenance survives later edits). */
export const winners = app.collection(
  "winners",
  {
    awardId: s.ref("awards"),
    eventId: s.string(),
    teamId: s.ref("teams"),
    submissionId: s.string(),
    submissionVersionId: s.string(),
    teamName: s.string(),
    projectName: s.string(),
    memberIds: s.array(s.string()),
    basis: s.enum(["ranking", "organizer"]),
    rank: s.optional(s.integer({ minimum: 1 })),
    score: s.optional(s.number()),
    note: text(1000),
    decidedBy: s.string(),
    decidedAt: s.number(),
  },
  { unique: [["awardId", "teamId"]], indexes: [{ fields: ["eventId"] }] },
);

// ---------------------------------------------------------------- communication

export const announcements = app.collection(
  "announcements",
  {
    eventId: s.ref("events"),
    title: s.string({ minLength: 1, maxLength: 140 }),
    body: s.string({ maxLength: 8000 }),
    audience: s.enum(["everyone", "participants", "teams", "judges", "mentors", "staff"]),
    teamIds: s.array(s.string()),
    status: s.enum(["scheduled", "published", "cancelled"]),
    publishAt: s.number(),
    publishedAt: s.optional(s.number()),
    createdBy: s.string(),
    createdAt: s.number(),
  },
  { indexes: [{ fields: ["eventId"] }] },
);

// ---------------------------------------------------------------- audit

/** Business history: who did what to which subject, in order, committed with the change itself. */
export const audit = app.auditTrail("audit", {
  subjects: ["organization", "event", "registration", "team", "submission", "evaluation", "results", "announcement"] as const,
});
