# Hackground status

What works, what is partial, and what is not built. "Verified" means an automated test or the screenshot
walkthrough exercised it against the running app. A screen rendering is not counted as proof.

Evidence:
- `npm test`: 20 tests, 20 pass.
  - `tests/acceptance.test.ts`: the whole lifecycle as real people.
  - `tests/integrity.test.ts`: 14 security and integrity tests.
  - `tests/rules.test.ts`: the shared rules.
- `npm run dev` runs `scripts/dev.mjs`, which seeds an empty state on first start; `node scripts/seed.ts` builds the demo data through the HTTP API as the seeded people.
- `node scripts/screenshots.mjs`: 42 screens. Each asserts its expected content, no browser errors, and no
  horizontal overflow on a phone.

## Implemented and verified

| Area | What | Verified by |
|---|---|---|
| Roles | Platform admin, organizer (org- or event-level), staff, mentor, judge, participant, visitor; enforced in every handler | integrity: cross-team privacy, judge boundaries, cross-org isolation, "teams cannot act for each other" |
| Privacy | Private things answer `NOT_FOUND` to strangers; private teams, drafts and other teams' submissions hidden | integrity: cross-team privacy, visibility |
| Organizations | Create, members (owner/organizer/staff), branding, suspend/restore by platform admin with reason | integrity: suspension; screenshots 43, 50 |
| Event lifecycle | 8 states; only defined transitions; each transition audited | rules: transition matrix; integrity: lifecycle |
| Event configuration | Dates, time zone, format, capacity, waitlist, approval, invite code (stored hashed), min age (self-attested), allowed countries, eligibility text, questions, team size, blind judging, public leaderboard, accent, cover, logo | integrity: registration tests; screenshot 32 |
| Registration | Capacity, waitlist with promotion, approval queue, invite codes, eligibility, required questions, duplicates refused, concurrent sign-ups for the last seat (exactly one wins), rate-limited | integrity: "registration: duplicates, capacity, waitlist…", "eligibility, questions…" |
| Teams | Create, invite (3-day expiry), join requests, accept/decline, leadership transfer, remove, leave, disband (not after submitting), size limits, formation deadline | integrity: team size, membership, invitation expiry |
| Challenges | Types, tracks, sponsors, prizes, scheduled publication, bookmarks, team challenge choice | acceptance; screenshots 03, 13, 34 |
| Submissions | Field-level autosave, checkpoints, immutable numbered versions with sha256, final submission, deadline, organizer revision requests with per-team deadline, artifacts (≤1 MB), showcase visibility | integrity: "submission deadlines, versions, revisions" |
| Judging | Judges, panels, conflicts of interest (participants cannot judge; judges declare conflicts), rounds, manual and load-balanced automatic assignment, weighted rubric that locks on first use, blind judging, draft vs final evaluations | integrity: judge boundaries, blind judging, scoring |
| Score integrity | Final evaluations immutable; organizer correction keeps the superseded original; only the current evaluation counts | integrity: "scores cannot be changed by anyone else…" |
| Results | Standings (score, tie-break criterion, first places, name), awards of 8 kinds, winners chosen by people (ranking only suggests), finalize (freezes winners, corrections and judging setup), publish, reopen with reason | integrity: "results can be finalized and published only…" |
| Winners Circle | Published winners across all events, project pages, leaderboard only if enabled | screenshots 05, 06, 62 |
| Command center | Live phase, countdown to the next deadline, your next step | screenshots 02, 04, 61 |
| Announcements | Audiences (everyone, participants, chosen teams, judges, mentors, staff), scheduled release by a FeltKit job, cancel | integrity: "announcements reach only their audience; scheduled ones wait" |
| Notifications | In-app inbox through the FeltKit Notifications service, unread count, mark read | acceptance; screenshot 16 |
| Dashboards | Participant home (events, deadlines, announcements, achievements), organizer overview with attention items, event analytics, platform admin | screenshots 10, 31, 38, 50 |
| Audit | Every state change recorded with actor and details; Studio → History | acceptance asserts the audit trail |
| Design | stack-ui shell, light/dark/system theme, per-event and per-org accent colors, phone layout | screenshots 60–65 |

## Partial

- **Track-scoped judges.** The API and automatic assignment honor a judge's `trackIds`. The Studio form adds
  judges to all tracks; there is no track picker yet.
- **People's choice.** "People's choice" exists as an award kind that an organizer awards by hand. There is
  no public voting.
- **Age.** Minimum age is a self-attestation checkbox, not a verified check.
- **Files.** Uploads are capped at 1 MB and stored in FeltDB (see `feltkit-gaps.md`, G1). There are no
  resumable uploads, image variants or virus scanning.
- **Scheduled challenges.** These are hidden from participants until their time, computed when they are read.
  No job runs and no notification is sent when one appears.
- **Accessibility.** The app uses stack-ui's labelled controls and keyboard-reachable navigation. No formal
  audit has been done.

## Not implemented

- **AI features.** There is no AI anywhere in the app: no summaries, no judging assistance, no
  recommendations. The FeltKit intelligence service was removed from the app configuration so that nothing
  suggests otherwise. If AI is added, it must stay advisory: it must never pick winners or change scores.
- **E-mail, SMS and push delivery.** Nothing is sent outside the app, and the inbox says so. Password-reset
  e-mail needs FeltKit's `auth.accounts.email` plus a Mailerport service, which are not configured.
- **Payments**, ticketing and prize payout.
- **Public voting**, live demo-day streaming, chat.
- **Data export** (CSV) of registrations or results.
- **Sign-in with external identity providers**: only e-mail/password accounts, plus development users in dev.
- **A platform admin in production.** Accounts sign up as `member`. In FeltKit 0.6.6, `feltkit session create`
  issues user sessions with roles only in development. Granting `admin` to a production account needs an
  `auth.authenticate` hook (your own login) or AppBoundry operators, and Hackground can't run on AppBoundry
  because it uses `ctx.afterCommit`. Organizers, judges and participants need no admin, so the hackathon itself
  runs without one.

## Known risks

- **Platform admins** hold organizer rights on every event, for support. Their actions are audited under
  their own name, but this is a lot of power for one role.
- **Uploaded SVGs.** These are served only as `data:` URLs or forced downloads, so they cannot run script in
  the app's origin. A future change that serves blobs from an app URL must add a content-type allowlist or a
  sandbox.
- **Editing dates after results.** `events.update` accepts date changes after results (the change is audited).
  Fields that affect integrity (blind judging, team size) are frozen once results are finalized.
