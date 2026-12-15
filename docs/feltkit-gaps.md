# FeltKit gaps found while building Hackground

These are places where the platform did not fit what a multi-party application needs, and what Hackground did
instead. Each was checked against the installed FeltKit (0.6.6), not assumed.

## G1. The Files service scopes files by workspace, not by owner

**Evidence.** In `node_modules/@feltdb/feltkit/dist/runtime/services.js`, the Files reader's `list`, `get` and
`read` filter with:

```js
const visible = (record) => (fileTenant(record) ?? null) === callerTenant;
```

That is the caller's workspace and nothing else. There is no owner or resource check.

**Why it matters here.** Hackground does not use workspaces (see `architecture.md`). Every file would sit in
the "no workspace" scope. Handlers call the service as the calling principal, so members would need
`files.read` for the app to read files on their behalf. But a member holding `files.read` can list and read
every file in that scope, which includes other teams' private draft artifacts.

**What Hackground does.** It stores uploads in its own `blobs` collection, at most 1 MB. Blobs are readable
only through functions that authorize against what they are attached to. Members are not granted any `files.*`
permission.

**Cost.**
- Files are stored as base64 inside FeltDB documents, so the 1 MB cap matters.
- There are no download links, image variants or streaming.

**What would remove it.** Per-file authorization in the service, either a resource check callback or
owner/ACL scoping.

## G2. No injectable clock in handler context

Deadlines read `Date.now()`. Tests that need time to pass (invitation expiry, scheduled announcement release)
use Node's `mock.timers` for `Date`, which reaches handlers because they run in-process. This works, but it is
global and coarse. A `ctx.now()` that `createTestApp({ clock })` controls would make time-dependent rules
directly testable.

## G3. Workspaces model one-tenant-at-a-time products

This is a design mismatch rather than a defect; see "Why not FeltKit workspaces" in `architecture.md`. Apps
where one person holds different roles in several organizations at once need app-level tenancy, and its
isolation then has to be tested by the app (as `tests/integrity.test.ts` does).
