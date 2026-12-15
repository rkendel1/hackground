/** Names and profiles for display, read from profiles (a person's own record). */
import type { MutationCtx } from "@feltdb/feltkit";
import { profiles } from "./app.js";
import type { Ctx } from "./_access.js";

export async function namesOf(ctx: Ctx, ids: Iterable<string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const id of new Set(ids)) {
    const [p] = await ctx.db.find(profiles, { userId: id }, { limit: 1 });
    out[id] = p?.displayName ?? id;
  }
  return out;
}

export async function profilesOf(ctx: Ctx, ids: Iterable<string>) {
  const out = new Map<string, Awaited<ReturnType<typeof ctx.db.find<typeof profiles>>>[number]>();
  for (const id of new Set(ids)) {
    const [p] = await ctx.db.find(profiles, { userId: id }, { limit: 1 });
    if (p) out.set(id, p);
  }
  return out;
}

/** A person who acts before writing a profile gets one with the name their account carries. */
export async function ensureProfile(ctx: MutationCtx): Promise<void> {
  const principal = ctx.auth.requirePrincipal();
  const [p] = await ctx.db.find(profiles, { userId: principal.id }, { limit: 1 });
  if (p) return;
  const now = Date.now();
  const name = (principal as { displayName?: string }).displayName?.trim() || principal.id;
  await ctx.db.insert(profiles, { userId: principal.id, displayName: name.slice(0, 80), skills: [], interests: [], experience: "intermediate", createdAt: now, updatedAt: now });
}
