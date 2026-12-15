/** Shared setup for the integration tests: a real FeltDB instance per test (createTestApp), driven through the API. */
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";

export { api };
export type T = Awaited<ReturnType<typeof createTestApp>>;

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** A person who is a plain member (signed in, no admin). */
export const person = (t: T, id: string) => t.as({ id, type: "user", roles: ["member"], displayName: id[0]!.toUpperCase() + id.slice(1) } as never);

export async function withApp(fn: (t: T) => Promise<void>) {
  const t = await createTestApp();
  try {
    await fn(t);
  } finally {
    await t.close();
  }
}

export async function rejects(p: Promise<unknown>, code: string, message?: RegExp) {
  await assert.rejects(p, (e: { code?: string; message?: string }) => {
    assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`);
    if (message) assert.match(e.message ?? "", message);
    return true;
  });
}

/**
 * An organization owned by `owner`, with one event open for registration: kicks off in an hour, submissions due in
 * two days. Returns ids.
 */
export async function openEvent(t: T, owner = "olivia", opts: { slug?: string; org?: string; capacity?: number; requiresApproval?: boolean; minTeamSize?: number; maxTeamSize?: number } = {}) {
  const o = person(t, owner);
  const orgSlug = opts.org ?? `${owner}-org`;
  const organizationId = await o.mutation(api.orgs.create, { name: `${owner} Labs`, slug: orgSlug });
  const now = Date.now();
  const eventId = await o.mutation(api.events.create, {
    organizationId, name: "Build Night", slug: opts.slug ?? `${owner}-build-night`, format: "hybrid", timezone: "UTC",
    startsAt: now + HOUR, endsAt: now + 3 * DAY, submissionDeadline: now + 2 * DAY,
  });
  await o.mutation(api.events.update, {
    eventId, description: "A weekend of building.", ...(opts.capacity ? { capacity: opts.capacity } : {}),
    ...(opts.requiresApproval ? { requiresApproval: true } : {}), minTeamSize: opts.minTeamSize ?? 1, maxTeamSize: opts.maxTeamSize ?? 4,
  });
  await o.mutation(api.events.transition, { eventId, to: "published" });
  await o.mutation(api.events.transition, { eventId, to: "registration_open" });
  return { organizationId, eventId, organizer: o };
}

export const reg = (t: T, who: string, eventId: string, extra: Record<string, unknown> = {}) =>
  person(t, who).mutation(api.registration.register, { eventId, answers: [], ageConfirmed: true, acceptTerms: true, ...extra } as never);
