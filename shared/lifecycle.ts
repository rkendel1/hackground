/**
 * The event lifecycle: which status may follow which, and what each status allows. Pure: the server enforces it
 * (feltkit/events.ts, registration.ts, submissions.ts, results.ts) and the UI shows it. No I/O, no clock.
 */
export type EventStatus =
  | "draft" | "published" | "registration_open" | "in_progress" | "submissions_closed" | "judging" | "results_published" | "archived";

export const STATUS_ORDER: EventStatus[] = [
  "draft", "published", "registration_open", "in_progress", "submissions_closed", "judging", "results_published", "archived",
];

export const STATUS_LABEL: Record<EventStatus, string> = {
  draft: "Draft",
  published: "Published",
  registration_open: "Registration open",
  in_progress: "In progress",
  submissions_closed: "Submissions closed",
  judging: "Judging",
  results_published: "Results published",
  archived: "Archived",
};

/**
 * Transitions an organizer may make with events:transition. `results_published` is deliberately absent: it is
 * reached only through results:publish, after results are finalized.
 */
export const TRANSITIONS: Record<EventStatus, EventStatus[]> = {
  draft: ["published"],
  published: ["draft", "registration_open"],
  registration_open: ["published", "in_progress"],
  in_progress: ["submissions_closed"],
  submissions_closed: ["in_progress", "judging"],
  judging: [],
  results_published: ["archived"],
  archived: [],
};

export function canTransition(from: EventStatus, to: EventStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Visible to people who are not on the event's staff (subject to its visibility). */
export function isListed(status: EventStatus): boolean {
  return status !== "draft";
}

export type Window = { opensAt?: number; closesAt?: number };

/** Why registration is closed, or null when it is open. */
export function registrationClosedReason(
  e: { status: EventStatus; registrationOpensAt?: number; registrationClosesAt?: number },
  now: number,
): string | null {
  if (e.status !== "registration_open" && e.status !== "in_progress") return "Registration is not open for this event.";
  if (e.registrationOpensAt !== undefined && now < e.registrationOpensAt) return "Registration has not opened yet.";
  if (e.registrationClosesAt !== undefined && now >= e.registrationClosesAt) return "Registration has closed.";
  return null;
}

/** Why a team cannot change its line-up, or null. */
export function teamChangesClosedReason(
  e: { status: EventStatus; teamFormationDeadline?: number },
  now: number,
): string | null {
  if (!["published", "registration_open", "in_progress"].includes(e.status)) return "Teams are locked for this event.";
  if (e.teamFormationDeadline !== undefined && now >= e.teamFormationDeadline) return "The team formation deadline has passed.";
  return null;
}

/**
 * Why a final submission is refused, or null. A team with a revision request may resubmit until its own
 * revision deadline even after the general deadline.
 */
export function submissionClosedReason(
  e: { status: EventStatus; submissionDeadline: number },
  sub: { status: string; revisionDeadline?: number } | null,
  now: number,
): string | null {
  if (sub?.status === "revision_requested" && sub.revisionDeadline !== undefined) {
    return now < sub.revisionDeadline ? null : "The revision deadline has passed.";
  }
  if (e.status !== "registration_open" && e.status !== "in_progress") return "Submissions are not open for this event.";
  if (now >= e.submissionDeadline) return "The submission deadline has passed.";
  return null;
}

/** The phase a participant sees, with the next deadline to count down to. */
export function currentPhase(
  e: {
    status: EventStatus; registrationClosesAt?: number; startsAt: number; endsAt: number; submissionDeadline: number;
    teamFormationDeadline?: number; judgingEndsAt?: number; winnersAnnouncedAt?: number;
  },
  now: number,
): { label: string; next?: { label: string; at: number } } {
  const upcoming = (items: Array<[string, number | undefined]>) => {
    const future = items.filter(([, at]) => at !== undefined && at > now) as Array<[string, number]>;
    future.sort((a, b) => a[1] - b[1]);
    return future[0] ? { label: future[0][0], at: future[0][1] } : undefined;
  };
  switch (e.status) {
    case "registration_open":
      return { label: now < e.startsAt ? "Registration open" : "Hacking", next: upcoming([["Registration closes", e.registrationClosesAt], ["Kick-off", e.startsAt], ["Submissions due", e.submissionDeadline]]) };
    case "in_progress":
      return { label: "Hacking", next: upcoming([["Team formation closes", e.teamFormationDeadline], ["Submissions due", e.submissionDeadline], ["Event ends", e.endsAt]]) };
    case "submissions_closed":
      return { label: "Submissions closed", next: upcoming([["Judging ends", e.judgingEndsAt], ["Winners announced", e.winnersAnnouncedAt]]) };
    case "judging":
      return { label: "Judging", next: upcoming([["Judging ends", e.judgingEndsAt], ["Winners announced", e.winnersAnnouncedAt]]) };
    case "results_published":
      return { label: "Winners announced" };
    case "archived":
      return { label: "Archived" };
    case "published":
      return { label: "Coming soon", next: upcoming([["Registration opens", (e as { registrationOpensAt?: number }).registrationOpensAt], ["Kick-off", e.startsAt]]) };
    default:
      return { label: "Draft" };
  }
}

/** Schedule consistency, as messages (empty: consistent). */
export function scheduleProblems(e: {
  registrationOpensAt?: number; registrationClosesAt?: number; startsAt: number; endsAt: number; teamFormationDeadline?: number;
  submissionDeadline: number; judgingEndsAt?: number; winnersAnnouncedAt?: number; minTeamSize: number; maxTeamSize: number;
}): string[] {
  const p: string[] = [];
  if (e.endsAt <= e.startsAt) p.push("The event must end after it starts.");
  if (e.registrationOpensAt !== undefined && e.registrationClosesAt !== undefined && e.registrationClosesAt <= e.registrationOpensAt) p.push("Registration must close after it opens.");
  if (e.submissionDeadline <= e.startsAt) p.push("The submission deadline must be after the event starts.");
  if (e.judgingEndsAt !== undefined && e.judgingEndsAt < e.submissionDeadline) p.push("Judging cannot end before submissions are due.");
  if (e.winnersAnnouncedAt !== undefined && e.winnersAnnouncedAt < e.submissionDeadline) p.push("Winners cannot be announced before submissions are due.");
  if (e.minTeamSize > e.maxTeamSize) p.push("The minimum team size cannot exceed the maximum.");
  return p;
}
