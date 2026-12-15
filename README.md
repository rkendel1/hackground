# Hackground

**Make something worth showing.** Hackground is a FeltKit application for running hackathons, from the first
registration to the Winners Circle:
- Organizations host events.
- People register, form teams and take on challenges.
- Teams submit versioned projects.
- Judges score them against a weighted rubric.
- Organizers choose, finalize and publish the winners.

![Discover](docs/screenshots/01-visitor-discover.png)

- **What works, what is partial, what is missing:** [`docs/status.md`](docs/status.md)
- **How it is built and why:** [`docs/architecture.md`](docs/architecture.md)
- **Where FeltKit did not fit:** [`docs/feltkit-gaps.md`](docs/feltkit-gaps.md)
- **The whole experience, screen by screen:** [`docs/screenshots/`](docs/screenshots)

## Run it

Requires Node 26 or newer (FeltKit 0.6.6 declares `node >=26`).

```bash
npm install
```

```bash
npm run dev
```

The app is at <http://localhost:3000> (the next free port if 3000 is taken; the output says which).
Development state lives in `.feltkit/development/` (ignored by git). Delete it to start over.

In development, the header has a person picker: act as any seeded person, or as a signed-out visitor.

| Person | Plays |
|---|---|
| Olivia Okafor | Owner of Northwind Labs: organizer of its events |
| Kai Tanaka | Northwind staff; judge |
| Jules Moreau | Judge; mentor |
| Pat Nguyen, Quinn Alvarez | Team Lumen |
| Riley Chen, Mina Haddad | Riverbank / Signal & Noise |
| Otto Lindqvist | Owner of Fjord Collective (a separate organization) |
| Ada Admin | Platform administrator |

### Demo data

`npm run dev` loads the demo data automatically the first time it starts on an empty state, and leaves existing
state alone on later starts. It acts through the app's HTTP API as the people above, so every rule applies to it.
It creates:
- **Aurora Climate Jam**: finished, winners published.
- **Open Data Sprint**: live, with teams, a draft, a pending registration and a scheduled announcement.
- **Northern Lights Hack**: registration open.
- **Fjord Internal Ideathon**: a draft.

To start empty, set `HACKGROUND_NO_SEED=1`. To reset, delete `.feltkit/development/` and start again. To seed a
server that is already running (any address), use `node scripts/seed.ts [http://host:port]`; run directly it does not
check for existing data, so use it on a fresh state.

### Deploying the demo

The public demo runs the same thing as `npm run dev`: FeltKit's development environment, with the person picker and
the demo data, on all interfaces. `npm run demo` does that (it honours `PORT`), and the [Dockerfile](Dockerfile) wraps it.

```bash
docker build -t hackground-demo .
docker run -p 3000:3000 -v hackground-state:/app/.feltkit hackground-demo
```

On Fly.io, run `fly deploy` (uses [fly.toml](fly.toml)). Do not use `feltkit fly deploy`: it builds FeltKit's production
artifact, which has no demo people and no demo data.

This is a demo, not a production configuration. FeltKit's development mode has no real sign-in: **anyone with the URL can
act as any demo person, including the platform administrator**, and the data is throwaway. Do not put real data in it.
Terminate HTTPS in front of it, and do not publish the dashboard admin token (`.feltkit/development/admin-token`).

### Screenshots

With the app running and seeded:

```bash
node scripts/screenshots.mjs
```

The script walks every role through the app with Playwright, desktop and phone. It writes
`docs/screenshots/NN-name.png` and fails if a screen does not show what it should, logs a browser error, or
overflows on a phone. Playwright must be resolvable: install it, or point `NODE_PATH` at a global install.

## Test

```bash
npm test
```

```bash
npm run typecheck
```

- `tests/acceptance.test.ts`: one event's whole lifecycle, as the people who would do it.
- `tests/integrity.test.ts`: security and integrity:
  - cross-team privacy, judge boundaries, blind judging, impersonation, cross-organization isolation;
  - score immutability and corrections, results authority;
  - registration races and limits, team size and invitation expiry, deadlines and versions;
  - visibility, suspension, announcement audiences and scheduling.
- `tests/rules.test.ts`: the shared scoring, ranking, lifecycle and window rules.

## Deploy

Hackground deploys through FeltKit's deploy workflow; it has no other backend.

```bash
npx feltkit readiness --env production
```

```bash
npm run deploy
```

`npm run deploy` builds the app and boots the production build against throwaway state to prove it serves. It
then writes `.feltkit/deploy/`, which holds:
- a `Dockerfile` and `docker-compose.yml`;
- `.env.example`, listing exactly the variables production needs;
- `DEPLOY.md`, for the target you chose.

| Target | Data |
|---|---|
| `container` (default) | FeltDB state on a volume, everything in one container |
| `hosted` | Managed FeltDB: `FELTDB_URL`, `FELTDB_APPLICATION_ID`, `FELTDB_TOKEN` |
| `self-hosted` | Your FeltDB server: `FELTDB_URL`, `FELTDB_TOKEN` |
| `vercel` | Managed FeltDB (or your server) |

For one container:

```bash
docker compose -f .feltkit/deploy/docker-compose.yml up --build
```

Secrets come from your secret manager, never the repository.

**In production:**
- There are no development people. Everyone creates an e-mail/password account, and every account is a
  `member`.
- Anyone can create an organization and becomes its owner. Judges, mentors and staff are added by user id.
- Production has no way yet to make an account a platform admin (see `docs/status.md`).
- `ALLOW_HTTP_SIGN_IN=1` lets the session cookie work over plain http, for testing on a local network only.

Hackground cannot be built for AppBoundry (`--target appboundry`), because it uses `ctx.afterCommit` for
notifications and scheduled jobs.

## Project layout

```
feltkit/      backend: collections (app.ts), authorization (_access.ts), one module per domain
shared/       rules used by server and client: lifecycle, windows, scoring, ranking, catalog
src/          React frontend on stack-ui; pages/ has one module per area
tests/        integration and unit tests
scripts/      seed.ts, screenshots.mjs
docs/         architecture, status, FeltKit gaps, screenshots
```

After changing functions, `npx feltkit codegen` regenerates `feltkit/_generated/api.ts` (`npm run dev` does
it for you). When something is wrong: `npx feltkit doctor`, then `npx feltkit inspect`.

The FeltKit skills for coding agents are installed with `npx feltkit skills install`. FeltKit's own docs:
`npx feltkit docs`.
