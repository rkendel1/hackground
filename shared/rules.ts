/**
 * What the screens decide, shared by the web app (src/) and the server (feltkit/): no UI, no platform. The server
 * enforces all of it on every call; this is only what a screen shows and how it words a refusal.
 */

/** Same matching rule as AppPort: exact, "ns.*", or "*". */
export function can(granted: string[], permission: string): boolean {
  return granted.some((g) => g === "*" || g === permission || (g.endsWith(".*") && permission.startsWith(g.slice(0, -1))));
}

/** A failed call, as a sentence for the person. */
export function describe(error: unknown): string {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === "FORBIDDEN") return e.message ? `Not allowed: ${e.message}` : "You are not allowed to do that.";
  if (e?.code === "UNAUTHORIZED") return "Sign in to continue.";
  if (e?.code === "NOT_FOUND") return e.message ?? "Not found.";
  if (e?.code === "RESOURCE_EXHAUSTED") return "Too many attempts. Wait a minute and try again.";
  if (e?.code === "CONFLICT") return e.message ?? "That changed elsewhere.";
  return e?.message ?? String(error);
}
