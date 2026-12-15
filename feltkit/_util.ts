/** Helpers shared by function modules. Not loaded as functions (the file name starts with "_"). */
import { fail } from "@feltdb/feltkit";
import type { MutationCtx } from "@feltdb/feltkit";
import { audit, blobs } from "./app.js";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const MAX_BLOB_BYTES = 1024 * 1024;

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Trim; empty becomes undefined (so optional fields are omitted rather than stored blank). */
export function clean(v: string | undefined | null): string | undefined {
  const t = v?.trim();
  return t ? t : undefined;
}

export function cleanList(values: string[] | undefined, max = 30): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values ?? []) {
    const t = v.trim();
    if (t && !seen.has(t.toLowerCase())) (seen.add(t.toLowerCase()), out.push(t));
  }
  return out.slice(0, max);
}

/** Only http(s) URLs are stored, so a javascript: link can never reach a page. */
export function safeUrl(v: string | undefined, field: string): string | undefined {
  const t = clean(v);
  if (!t) return undefined;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    fail("INVALID_ARGUMENT", `${field} must be a full web address (https://…).`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") fail("INVALID_ARGUMENT", `${field} must start with https:// or http://.`);
  return u.toString();
}

/** Drop undefined values so `patch` does not clear fields the caller did not send. */
export function defined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Tell people, after the mutation commits. Sent as the application: the function decided who is told, so the
 * caller needs no permission to send notifications to others (and holds none).
 */
export function notify(
  ctx: MutationCtx,
  recipients: Iterable<string>,
  n: { type: string; title: string; body?: string; data?: Record<string, unknown>; key: string },
): void {
  for (const recipient of new Set(recipients)) {
    ctx.afterCommit.notifications.send(
      { recipient, type: n.type, title: n.title, ...(n.body ? { body: n.body } : {}), data: n.data ?? {}, idempotencyKey: `${n.key}:${recipient}` },
      { as: "application" },
    );
  }
}

/** Record an event-scoped fact in the business audit trail, committed with the change. */
export async function record(ctx: MutationCtx, eventId: string, type: string, data: Record<string, unknown> = {}): Promise<void> {
  await audit.record(ctx, { subject: "event", id: eventId, type, data });
}

/** Decode and store an upload. Returns the blob id. */
export async function storeBlob(
  ctx: MutationCtx,
  input: { purpose: "avatar" | "org_logo" | "event_cover" | "event_logo" | "team_logo" | "artifact" | "challenge_doc"; scope: string; name: string; contentType: string; dataBase64: string; imageOnly?: boolean },
): Promise<{ id: string; size: number; sha256: string }> {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(input.dataBase64), (c) => c.charCodeAt(0));
  } catch {
    fail("INVALID_ARGUMENT", "The file could not be read (expected base64).");
  }
  if (bytes.byteLength === 0) fail("INVALID_ARGUMENT", "The file is empty.");
  if (bytes.byteLength > MAX_BLOB_BYTES) fail("PAYLOAD_TOO_LARGE", `Files are limited to 1 MB (this one is ${(bytes.byteLength / 1048576).toFixed(1)} MB).`);
  const contentType = input.contentType.toLowerCase().slice(0, 120) || "application/octet-stream";
  if (input.imageOnly && !/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(contentType)) fail("INVALID_ARGUMENT", "Choose a PNG, JPEG, GIF, WebP or SVG image.");
  const sha256 = await sha256Hex(bytes);
  const id = await ctx.db.insert(blobs, {
    ownerId: ctx.auth.requirePrincipal().id, purpose: input.purpose, scope: input.scope, name: input.name.slice(0, 200) || "file",
    contentType, size: bytes.byteLength, sha256, data: input.dataBase64, createdAt: Date.now(),
  });
  return { id, size: bytes.byteLength, sha256 };
}
