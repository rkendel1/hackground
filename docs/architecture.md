# Hackground architecture

Hackground is one FeltKit application: backend functions and collections in `feltkit/`, a React frontend in
`src/`, and pure rules shared by both in `shared/`. All state lives in the app's FeltDB instance. There is no
other backend, queue or database.

```
src/            React + stack-ui. Hash routes, one page module per area. Talks only to FeltKit functions.
shared/         Pure TypeScript used by server and client: lifecycle, windows, scoring, ranking, catalog.
feltkit/        Collections (app.ts) and functions, one module per domain. _access.ts holds every
                resource-level authorization rule.
tests/          createTestApp integration tests (acceptance, integrity/security) and unit tests of shared rules.
scripts/        dev.mjs (npm run dev: starts FeltKit, seeds an empty state), seed.ts (drives the real HTTP API), screenshots.mjs (Playwright walkthrough).
```

## Authorization: two layers, both on the server

1. **FeltKit roles** (`feltkit/app.ts`) decide whether a principal may reach a function at all. Every account
   holds `member` (`hackground.use`). Platform administrators also hold `admin` (`platform.*`).
2. **Resource rules** (`feltkit/_access.ts`) decide what that member may do to this organization, event, team,
   submission or evaluation, derived from stored memberships. Every handler calls them before it reads or writes.

The UI hides actions a person cannot take, but nothing depends on that. The tests call functions directly as
the wrong person and assert the refusal (`tests/integrity.test.ts`).

| Role | Where it comes from | What it grants |
|---|---|---|
| Platform admin | FeltKit role `admin` | Platform totals, suspend/restore organizations (with a recorded reason), and organizer rights on every event (support access; every action is audited under the admin's name) |
| Organizer | `orgMembers` row, role `owner` or `organizer` | Everything about the organization's events |
| Event organizer | `eventStaff` role `organizer` | Organizer rights for that one event |
| Staff | `orgMembers` role `staff`, or `eventStaff` role `staff` | Read the event's operations; no lifecycle, results or settings |
| Mentor | `eventStaff` role `mentor` | Listed on the event; sees teams |
| Judge | `judges` row (active) | Their own assignments only; never other judges' scores |
| Participant | `registrations` row | Their own registration, team, submission |
| Visitor | No session | Public events, public teams, published results, showcase |

**Existence is private.** A caller with no part in an event gets `NOT_FOUND`, not `FORBIDDEN`, for its private
things: draft events, private teams, another team's submission, evaluations. A refusal therefore never confirms
that something exists. People who do take part (a participant, a judge) are told why they are refused.

**Conflicts.** A registered participant cannot be added as a judge of the same event. Judges can declare a
conflict on an assignment, which removes them from it.

## Why not FeltKit workspaces

FeltKit workspaces scope a session to one workspace, and workspace-scoped data is invisible outside it. A
hackathon does not fit that shape:
- Its events are public across organizations.
- Judges, mentors and participants belong to an event, not to the organizer's workspace.
- One person is an organizer in one organization and a participant in another at the same time.

So organizations are app collections (`organizations`, `orgMembers`) and isolation between them is enforced in
`_access.ts`. The integrity tests cover it ("organizations are isolated from each other").

## Files

Uploaded images and project artifacts are stored in the app's own `blobs` collection: base64, at most 1 MB,
sha256 recorded. They are read only through functions that authorize against the thing the blob is attached
to (`submissions.blob`). The FeltKit Files service is deliberately not used; see `docs/feltkit-gaps.md`, G1.

The client renders blobs as `data:` URLs. A `data:` URL has an opaque origin, and browsers refuse to open one as
a top-level page, so an uploaded SVG cannot run script in the app's origin. Downloads use the `download`
attribute.

## Lifecycle and windows

`shared/lifecycle.ts` defines the event states and the only transitions allowed between them:

`draft → published → registration_open → in_progress → submissions_closed → judging → results_published → archived`

It also defines one "why is this refused" function per window: registration, team changes, submission
(including per-team revision windows). The server calls these functions to refuse. The UI calls the same
functions to decide what to offer, so the two cannot disagree.

## Submissions

- A submission has one draft (autosaved by field) plus immutable numbered versions.
- A **checkpoint** freezes the draft as a version.
- **Submitting** freezes it as the final version and records its sha256 digest.
- After the deadline only teams the organizer has asked for a revision may resubmit, until their own deadline.
- Judges always see a frozen version, never the live draft.

## Judging and results

- The rubric is weighted. Each score is scaled to its criterion's range, then weighted, giving a total out of
  100 (`shared/scoring.ts`).
- The rubric locks once any evaluation uses it.
- A submitted evaluation is final. Only an organizer can request a correction: the original stays (marked
  superseded) and the judge completes a new one.
- Rankings order by score, then a tie-break criterion, then judges' first places, then name. A ranking only
  suggests placings. People choose winners: "apply ranking" fills placing awards as a visible, editable step.
- **Finalizing** freezes winners, corrections and the judging setup.
- **Publishing** makes the results public and moves the event to Results Published.

## Communication

- Announcements target everyone, participants, chosen teams, judges, mentors or staff.
- A scheduled announcement is released by a FeltKit job at its time.
- Notifications go to the in-app inbox through the FeltKit Notifications service. Nothing is sent by e-mail,
  SMS or push; the inbox says so.

## Audit

Every state change an organizer, judge or participant makes is recorded in `auditEvents` with actor, time and
details. Organizers see it in Studio → History.
