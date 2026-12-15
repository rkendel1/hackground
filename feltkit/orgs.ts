import { fail, s } from "@feltdb/feltkit";
import { app, organizations, orgMemberships, events, audit } from "./app.js";
import { me, orgRole, requireOrg, isPlatformAdmin, requirePlatformAdmin } from "./_access.js";
import { clean, safeUrl, storeBlob, defined } from "./_util.js";
import { namesOf, ensureProfile } from "./_people.js";

const SLUG = "^[a-z0-9]+(?:-[a-z0-9]+)*$";

/** Organizations the caller belongs to, with their role. */
export const mine = app.query({
  access: "hackground.use",
  handler: async (ctx) => {
    const userId = me(ctx);
    const ms = (await ctx.db.find(orgMemberships, { userId })).filter((m) => m.status === "active");
    const out = [];
    for (const m of ms) {
      const org = await ctx.db.get(organizations, m.organizationId);
      if (org) out.push({ ...org, role: m.role, eventCount: await ctx.db.count(events, { organizationId: org.id }) });
    }
    return out;
  },
});

export const create = app.mutation({
  access: "hackground.use",
  args: {
    name: s.string({ minLength: 2, maxLength: 80 }),
    slug: s.string({ minLength: 2, maxLength: 60, pattern: SLUG }),
    description: s.optional(s.string({ maxLength: 2000 })),
    website: s.optional(s.string({ maxLength: 500 })),
    accentColor: s.optional(s.string({ pattern: "^#[0-9a-fA-F]{6}$" })),
  },
  quota: { per: "principal", limit: 10, windowMs: 3_600_000 },
  handler: async (ctx, a) => {
    const userId = me(ctx);
    await ensureProfile(ctx);
    if ((await ctx.db.find(organizations, { slug: a.slug }, { limit: 1 })).length) fail("CONFLICT", "That address is taken; choose another.");
    const now = Date.now();
    const id = await ctx.db.insert(organizations, {
      name: a.name.trim(), slug: a.slug, ...defined({ description: clean(a.description), website: safeUrl(a.website, "Website"), accentColor: a.accentColor }),
      status: "active", createdBy: userId, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert(orgMemberships, { organizationId: id, userId, role: "owner", status: "active", addedBy: userId, createdAt: now });
    await audit.record(ctx, { subject: "organization", id, type: "organization.created", data: { name: a.name } });
    return id;
  },
});

export const update = app.mutation({
  access: "hackground.use",
  args: {
    organizationId: s.string(),
    name: s.optional(s.string({ minLength: 2, maxLength: 80 })),
    description: s.optional(s.string({ maxLength: 2000 })),
    website: s.optional(s.string({ maxLength: 500 })),
    accentColor: s.optional(s.string({ pattern: "^#[0-9a-fA-F]{6}$" })),
  },
  handler: async (ctx, a) => {
    await requireOrg(ctx, a.organizationId, ["owner", "organizer"]);
    await ctx.db.patch(organizations, a.organizationId, defined({
      name: a.name?.trim(), description: a.description === undefined ? undefined : a.description.trim(),
      website: a.website === undefined ? undefined : safeUrl(a.website, "Website") ?? "", accentColor: a.accentColor, updatedAt: Date.now(),
    }));
  },
});

export const setLogo = app.mutation({
  access: "hackground.use",
  args: { organizationId: s.string(), name: s.string({ maxLength: 200 }), contentType: s.string(), dataBase64: s.string() },
  quota: { per: "principal", limit: 20, windowMs: 60_000 },
  handler: async (ctx, { organizationId, ...file }) => {
    await requireOrg(ctx, organizationId, ["owner", "organizer"]);
    const blob = await storeBlob(ctx, { purpose: "org_logo", scope: `org:${organizationId}`, imageOnly: true, ...file });
    await ctx.db.patch(organizations, organizationId, { logoBlobId: blob.id, updatedAt: Date.now() });
    return blob.id;
  },
});

/** Public face of an organization: its profile and its listed events. */
export const get = app.query({
  access: "public",
  args: { slug: s.string() },
  handler: async (ctx, { slug }) => {
    const [org] = await ctx.db.find(organizations, { slug }, { limit: 1 });
    if (!org) fail("NOT_FOUND", "No such organization.");
    const role = await orgRole(ctx, org.id);
    if (org.status === "suspended" && !role && !isPlatformAdmin(ctx)) fail("NOT_FOUND", "No such organization.");
    const evs = (await ctx.db.find(events, { organizationId: org.id })).filter((e) => role || (e.status !== "draft" && e.visibility === "public"));
    return {
      org: { id: org.id, name: org.name, slug: org.slug, description: org.description ?? null, website: org.website ?? null, logoBlobId: org.logoBlobId ?? null, accentColor: org.accentColor ?? null, status: org.status },
      role,
      events: evs.map((e) => ({ id: e.id, slug: e.slug, name: e.name, status: e.status, startsAt: e.startsAt, visibility: e.visibility })),
    };
  },
});

export const members = app.query({
  access: "hackground.use",
  args: { organizationId: s.string() },
  handler: async (ctx, { organizationId }) => {
    await requireOrg(ctx, organizationId, ["owner", "organizer", "staff"]);
    const ms = (await ctx.db.find(orgMemberships, { organizationId })).filter((m) => m.status === "active");
    const names = await namesOf(ctx, ms.map((m) => m.userId));
    return ms.map((m) => ({ id: m.id, userId: m.userId, name: names[m.userId]!, role: m.role, since: m.createdAt }));
  },
});

/** Owners add people (organizers, staff) and change their role. Only an owner makes another owner. */
export const setMember = app.mutation({
  access: "hackground.use",
  args: { organizationId: s.string(), userId: s.string({ minLength: 1 }), role: s.enum(["owner", "organizer", "staff"]) },
  handler: async (ctx, { organizationId, userId, role }) => {
    await requireOrg(ctx, organizationId, ["owner"]);
    const by = me(ctx);
    const [m] = await ctx.db.find(orgMemberships, { organizationId, userId }, { limit: 1 });
    if (m?.role === "owner" && role !== "owner") await keepAnOwner(ctx, organizationId, userId);
    if (m) await ctx.db.patch(orgMemberships, m.id, { role, status: "active", endedAt: undefined });
    else await ctx.db.insert(orgMemberships, { organizationId, userId, role, status: "active", addedBy: by, createdAt: Date.now() });
    await audit.record(ctx, { subject: "organization", id: organizationId, type: "member.set", data: { userId, role } });
  },
});

export const removeMember = app.mutation({
  access: "hackground.use",
  args: { organizationId: s.string(), userId: s.string() },
  handler: async (ctx, { organizationId, userId }) => {
    const by = me(ctx);
    if (userId !== by) await requireOrg(ctx, organizationId, ["owner"]);
    const [m] = await ctx.db.find(orgMemberships, { organizationId, userId }, { limit: 1 });
    if (!m || m.status !== "active") fail("NOT_FOUND", "Not a member.");
    if (m.role === "owner") await keepAnOwner(ctx, organizationId, userId);
    await ctx.db.patch(orgMemberships, m.id, { status: "removed", endedAt: Date.now() });
    await audit.record(ctx, { subject: "organization", id: organizationId, type: "member.removed", data: { userId } });
  },
});

async function keepAnOwner(ctx: Parameters<typeof requireOrg>[0], organizationId: string, leaving: string) {
  const owners = (await ctx.db.find(orgMemberships, { organizationId })).filter((m) => m.status === "active" && m.role === "owner" && m.userId !== leaving);
  if (!owners.length) fail("FAILED_PRECONDITION", "An organization must keep at least one owner.");
}

/** Platform moderation: suspend an organization (its events leave Discover and stop taking registrations) or restore it. */
export const setStatus = app.mutation({
  access: "platform.admin",
  args: { organizationId: s.string(), status: s.enum(["active", "suspended"]), reason: s.string({ minLength: 3, maxLength: 500 }) },
  handler: async (ctx, { organizationId, status, reason }) => {
    requirePlatformAdmin(ctx);
    if (!(await ctx.db.get(organizations, organizationId))) fail("NOT_FOUND", "No such organization.");
    await ctx.db.patch(organizations, organizationId, { status, updatedAt: Date.now() });
    await audit.record(ctx, { subject: "organization", id: organizationId, type: `organization.${status}`, data: { reason } });
  },
});
