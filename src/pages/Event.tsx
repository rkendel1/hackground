import { useState } from "react";
import { useMutation, useQuery, useQueryState, useSession } from "@feltdb/feltkit/react";
import { Alert, Button, Checkbox, Dialog, EmptyState, MetadataList, Select, StatusIndicator, Tabs, TextField } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { currentPhase, type EventStatus } from "../../shared/lifecycle";
import { Avatar, BlobDownload, BlobImage, Chips, Countdown, EventStatusBadge, FORMAT_LABEL, Prose, Q, Section, fmtDate, fmtDateTime, fmtRange, fmtSize, go, href, humanize, splitList, useNow, useRun, ago } from "../lib";
import { AwardList } from "./Winners";

type EventData = NonNullable<ReturnType<typeof useEventQuery>["data"]>;
const useEventQuery = (slug: string) => useQueryState(api.events.get, { slug });

export function EventPage({ slug, tab }: { slug: string; tab: string }) {
  const state = useEventQuery(slug);
  return <Q state={state} what="the event">{(d) => <EventView d={d} tab={tab} />}</Q>;
}

function EventView({ d, tab }: { d: EventData; tab: string }) {
  const e = d.event;
  const accent = e.accentColor ?? d.organization.accentColor ?? null;
  const resultsOut = e.status === "results_published" || e.status === "archived";
  const tabs = [
    { id: "overview", label: "Overview" },
    { id: "challenges", label: "Challenges", badge: d.counts.challenges || undefined },
    ...(e.participation !== "individual" ? [{ id: "teams", label: "Teams", badge: d.counts.teams || undefined }] : []),
    { id: "schedule", label: "Schedule" },
    ...(d.access.signedIn ? [{ id: "updates", label: "Announcements" }] : []),
    { id: "projects", label: "Projects" },
    ...(resultsOut || d.access.organizer ? [{ id: "results", label: resultsOut ? "Winners" : "Results (preview)" }] : []),
  ];
  const active = tabs.some((t) => t.id === tab) ? tab : "overview";
  return (
    <div className="event-page" style={accent ? ({ "--event-accent": accent } as React.CSSProperties) : undefined}>
      <header className="event-hero">
        <div className="event-hero-cover"><BlobImage blobId={e.coverBlobId} alt="" fallback={<div className="cover-fallback big" />} /></div>
        <div className="event-hero-body">
          <div className="event-hero-org">
            <BlobImage blobId={e.logoBlobId ?? d.organization.logoBlobId} alt="" className="event-logo" />
            <span>{d.organization.name}</span>
            <EventStatusBadge status={e.status as EventStatus} />
            {e.visibility !== "public" && <span className="chip">{humanize(e.visibility)}</span>}
          </div>
          <h1>{e.name}</h1>
          {e.tagline && <p className="event-tagline">{e.tagline}</p>}
          <p className="event-facts">{fmtRange(e.startsAt, e.endsAt)} · {FORMAT_LABEL[e.format]}{e.location ? ` · ${e.location}` : ""} · {d.counts.participants} builders{e.capacity ? ` of ${e.capacity}` : ""}</p>
          {(d.access.organizer || d.access.staff) && <Button variant="secondary" size="sm" label="Open in Organizer Studio" onClick={() => go(href("studio", e.id))} />}
        </div>
      </header>
      <CommandCenter d={d} />
      <Tabs tabs={tabs} active={active} onSelect={(id) => go(href("e", e.slug, id))} label="Event sections" />
      <div className="tab-body">
        {active === "overview" && <Overview d={d} />}
        {active === "challenges" && <ChallengeList eventId={e.id} signedIn={d.access.signedIn} />}
        {active === "teams" && <TeamList d={d} />}
        {active === "schedule" && <Schedule d={d} />}
        {active === "updates" && <Announcements eventId={e.id} />}
        {active === "projects" && <Showcase eventId={e.id} />}
        {active === "results" && <Results eventId={e.id} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the live command center

function CommandCenter({ d }: { d: EventData }) {
  const e = d.event;
  const now = useNow(1000);
  const phase = currentPhase({ ...e, registrationClosesAt: e.registrationClosesAt, teamFormationDeadline: e.teamFormationDeadline, judgingEndsAt: e.judgingEndsAt, winnersAnnouncedAt: e.winnersAnnouncedAt }, now);
  const mine = useQuery(api.dashboard.mine, d.access.signedIn ? {} : "skip")?.events.find((x) => x.id === e.id);
  return (
    <section className="command-center" aria-label="Where things stand">
      <div className="cc-phase">
        <span className="cc-label">Now</span>
        <strong>{phase.label}</strong>
        {phase.next && <Countdown to={phase.next.at} label={phase.next.label} />}
      </div>
      <div className="cc-you">
        <span className="cc-label">You</span>
        <YourPlace d={d} mine={mine} />
      </div>
    </section>
  );
}

type Mine = NonNullable<ReturnType<typeof useQuery<typeof api.dashboard.mine>>>["events"][number] | undefined;

function YourPlace({ d, mine }: { d: EventData; mine: Mine }) {
  const e = d.event;
  const [open, setOpen] = useState(false);
  const withdraw = useMutation(api.registration.withdraw);
  const { run, busy } = useRun();
  if (!d.access.signedIn) return <div className="cc-actions"><p>Sign in to register and build.</p><Button variant="primary" label="Sign in" onClick={() => go("#/signin")} /></div>;
  if (d.access.organizer || d.access.staff) return <p>You help run this event.</p>;
  if (d.access.judge) return <div className="cc-actions"><p>You are a judge here.</p><Button variant="primary" label="Open judging" onClick={() => go("#/judging")} /></div>;
  const r = d.access.registration;
  const status = r?.status;
  if (!r || status === "withdrawn" || status === "rejected") {
    const regOpen = (e.status === "registration_open" || e.status === "in_progress") && !(e.registrationClosesAt && Date.now() >= e.registrationClosesAt) && !(e.registrationOpensAt && Date.now() < e.registrationOpensAt);
    return (
      <div className="cc-actions">
        {status === "rejected" ? <p>Your registration was not accepted.</p> : <p>{regOpen ? "Registration is open." : "Registration is closed."}</p>}
        {regOpen && status !== "rejected" && <Button variant="primary" label={e.inviteOnly ? "Register with a code" : "Register"} onClick={() => setOpen(true)} />}
        {open && <RegisterDialog d={d} onClose={() => setOpen(false)} />}
      </div>
    );
  }
  return (
    <div className="cc-actions">
      <StatusIndicator tone={status === "approved" ? "positive" : status === "pending" ? "progress" : "attention"} label={status === "approved" ? "Registered" : status === "pending" ? "Registration pending approval" : "On the waitlist"} />
      {status === "approved" && e.participation !== "individual" && !mine?.team && <Button size="sm" label="Find or create a team" onClick={() => go(href("e", e.slug, "teams"))} />}
      {mine?.team && <Button size="sm" variant="secondary" label={`Team: ${mine.team.name}`} onClick={() => go(href("e", e.slug, "team", mine.team!.id))} />}
      {mine?.team && <Button variant="primary" size="sm" label={mine.submission?.status === "submitted" ? "Your submission" : "Work on your project"} onClick={() => go(href("submit", mine.team!.id))} />}
      {!mine?.team && <Button size="sm" variant="ghost" label="Withdraw" busy={busy} onClick={() => void run(() => withdraw({ eventId: e.id }), "You withdrew from this event.")} />}
    </div>
  );
}

function RegisterDialog({ d, onClose }: { d: EventData; onClose: () => void }) {
  const e = d.event;
  const register = useMutation(api.registration.register);
  const { run, busy } = useRun();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [country, setCountry] = useState("");
  const [age, setAge] = useState(false);
  const [terms, setTerms] = useState(false);
  const [code, setCode] = useState("");
  const submit = async () => {
    const r = await run(() => register({
      eventId: e.id, answers: e.questions.map((q) => ({ questionId: q.id, answer: answers[q.id] ?? "" })).filter((a) => a.answer.trim()),
      ageConfirmed: age, acceptTerms: terms, ...(country ? { country: country.toUpperCase() } : {}), ...(code ? { inviteCode: code } : {}),
    }));
    if (r) {
      onClose();
    }
  };
  return (
    <Dialog open title={`Register for ${e.name}`} onClose={onClose} actions={<><Button variant="ghost" label="Cancel" onClick={onClose} /><Button variant="primary" label="Register" busy={busy} onClick={() => void submit()} /></>}>
      <div className="stack">
        {e.eligibility && <Alert tone="info" title="Eligibility">{e.eligibility}</Alert>}
        {(e.inviteOnly || e.hasInviteCode) && <TextField label="Invitation code" value={code} onChange={setCode} required={e.inviteOnly} hint={e.inviteOnly ? "This event is by invitation." : "If you have one."} />}
        {e.allowedCountries.length > 0 && <TextField label="Country (two-letter code)" value={country} onChange={setCountry} maxlength={2} hint={`Open to ${e.allowedCountries.join(", ")}.`} required />}
        {e.questions.map((q) => <TextField key={q.id} label={q.label} required={q.required} multiline rows={2} value={answers[q.id] ?? ""} onChange={(v) => setAnswers({ ...answers, [q.id]: v })} />)}
        <Checkbox label={e.minAge ? `I am at least ${e.minAge} years old` : "I meet the eligibility requirements"} checked={age} onChange={setAge} />
        <Checkbox label="I accept the rules and terms of this event" checked={terms} onChange={setTerms} />
        {e.requiresApproval && <p className="muted small">The organizers review each registration.</p>}
        {e.capacity && <p className="muted small">{d.counts.participants} of {e.capacity} places taken{e.waitlist ? "; a waitlist opens when full." : "."}</p>}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- overview and schedule

function Overview({ d }: { d: EventData }) {
  const e = d.event;
  return (
    <div className="two-col">
      <div>
        <Section title="About"><Prose text={e.description} /></Section>
        {d.tracks.length > 0 && (
          <Section title="Tracks">
            <div className="card-grid">{d.tracks.map((t) => <div key={t.id} className="card"><h3>{t.name}</h3><Prose text={t.description} /></div>)}</div>
          </Section>
        )}
        {e.rules && <Section title="Rules"><Prose text={e.rules} /></Section>}
        {e.faqs.length > 0 && (
          <Section title="Questions">
            {e.faqs.map((f, i) => <details key={i} className="faq"><summary>{f.question}</summary><Prose text={f.answer} /></details>)}
          </Section>
        )}
      </div>
      <aside>
        <MetadataList items={[
          { label: "Dates", value: fmtRange(e.startsAt, e.endsAt) },
          { label: "Submissions due", value: fmtDateTime(e.submissionDeadline) },
          { label: "Format", value: FORMAT_LABEL[e.format] },
          { label: "Teams", value: e.participation === "individual" ? "Individual" : `${e.minTeamSize}–${e.maxTeamSize} people` },
          { label: "Time zone", value: e.timezone },
          ...(e.website ? [{ label: "Website", value: <a href={e.website} target="_blank" rel="noreferrer">{new URL(e.website).host}</a> }] : []),
        ]} />
        {e.sponsors.length > 0 && <div className="side-block"><h3>Sponsors</h3><ul className="plain">{e.sponsors.map((s) => <li key={s.name}>{s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.name}</a> : s.name}{s.tier && <span className="muted"> · {s.tier}</span>}</li>)}</ul></div>}
        {d.mentors.length > 0 && <div className="side-block"><h3>Mentors</h3><ul className="plain">{d.mentors.map((m) => <li key={m.userId} className="person-line"><Avatar name={m.name} size={24} /><a href={href("u", m.userId)}>{m.name}</a>{m.note && <span className="muted"> · {m.note}</span>}</li>)}</ul></div>}
        {e.resources.length > 0 && <div className="side-block"><h3>Resources</h3><ul className="plain">{e.resources.map((r) => <li key={r.url}><a href={r.url} target="_blank" rel="noreferrer">{r.label}</a></li>)}</ul></div>}
        {e.tags.length > 0 && <div className="side-block"><Chips items={e.tags} /></div>}
      </aside>
    </div>
  );
}

function Schedule({ d }: { d: EventData }) {
  const e = d.event;
  const now = useNow(30_000);
  const items = [
    ...(e.registrationOpensAt ? [{ id: "ro", title: "Registration opens", at: e.registrationOpensAt }] : []),
    ...(e.registrationClosesAt ? [{ id: "rc", title: "Registration closes", at: e.registrationClosesAt }] : []),
    { id: "start", title: "Kick-off", at: e.startsAt },
    ...(e.teamFormationDeadline ? [{ id: "tf", title: "Team formation closes", at: e.teamFormationDeadline }] : []),
    { id: "sub", title: "Submissions due", at: e.submissionDeadline },
    { id: "end", title: "Event ends", at: e.endsAt },
    ...(e.judgingEndsAt ? [{ id: "je", title: "Judging ends", at: e.judgingEndsAt }] : []),
    ...(e.winnersAnnouncedAt ? [{ id: "wa", title: "Winners announced", at: e.winnersAnnouncedAt }] : []),
    ...d.milestones.map((m) => ({ id: m.id, title: m.title, at: m.at, description: m.description })),
  ].sort((a, b) => a.at - b.at);
  return (
    <ol className="timeline">
      {items.map((m) => (
        <li key={m.id} className={m.at <= now ? "past" : ""}>
          <span className="timeline-dot" />
          <div><strong>{m.title}</strong><span className="muted"> · {fmtDateTime(m.at)} ({ago(m.at, now)})</span>{"description" in m && m.description && <p className="muted">{m.description}</p>}</div>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- challenges

export function ChallengeList({ eventId, signedIn }: { eventId: string; signedIn: boolean }) {
  const state = useQueryState(api.challenges.list, { eventId });
  const bookmark = useMutation(api.challenges.bookmark);
  const { run } = useRun();
  return (
    <Q state={state} what="challenges">
      {(list) => list.length === 0 ? <EmptyState title="No challenges yet" body="The organizers publish challenges before or at kick-off." /> : (
        <div className="challenge-list">
          {list.map((c) => (
            <article key={c.id} className="card challenge">
              <header>
                <div className="challenge-kicker"><span className="chip accent">{humanize(c.type)}</span>{c.trackName && <span className="chip">{c.trackName}</span>}{c.sponsor && <span className="muted">Sponsored by {c.sponsor}</span>}{!c.visibleNow && <span className="chip warn">{c.status === "draft" ? "Draft" : `Publishes ${fmtDateTime(c.publishAt)}`}</span>}</div>
                <h3>{c.title}</h3>
                <p>{c.summary}</p>
              </header>
              <details>
                <summary>Details</summary>
                {([["Background", c.background], ["Who it is for", c.targetAudience], ["Desired outcomes", c.desiredOutcomes], ["Technical requirements", c.technicalRequirements], ["Constraints", c.constraints], ["How it is judged", c.evaluationCriteria], ["Eligibility", c.eligibility]] as const).map(([k, v]) => v ? <div key={k}><h4>{k}</h4><Prose text={v} /></div> : null)}
                {c.resources.length > 0 && <><h4>Resources</h4><ul>{c.resources.map((r) => <li key={r.url}><a href={r.url} target="_blank" rel="noreferrer">{r.label}</a></li>)}</ul></>}
                {c.documents.length > 0 && <><h4>Documents</h4><ul>{c.documents.map((doc) => <li key={doc.id}><BlobDownload blobId={doc.blobId} name={doc.name} /> <span className="muted">{fmtSize(doc.size)}</span></li>)}</ul></>}
              </details>
              <footer>
                {c.prize && <span className="prize">🏆 {c.prize}</span>}
                <span className="muted">{c.teams} team{c.teams === 1 ? "" : "s"} · {c.bookmarks} saved</span>
                {signedIn && <Button size="sm" variant={c.bookmarked ? "secondary" : "ghost"} label={c.bookmarked ? "Saved" : "Save"} onClick={() => void run(() => bookmark({ challengeId: c.id, on: !c.bookmarked }))} />}
              </footer>
            </article>
          ))}
        </div>
      )}
    </Q>
  );
}

// ---------------------------------------------------------------- teams

function TeamList({ d }: { d: EventData }) {
  const e = d.event;
  const [skill, setSkill] = useState("");
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const state = useQueryState(api.teams.discover, { eventId: e.id, ...(skill.trim() ? { skill: skill.trim() } : {}), ...(open ? { open: true } : {}) });
  const people = useQuery(api.profiles.available, d.access.approved ? { eventId: e.id, ...(skill.trim() ? { skill: skill.trim() } : {}) } : "skip");
  const hasTeam = state.data?.teams.some((t) => t.mine);
  return (
    <div className="stack-lg">
      <div className="row wrap">
        <TextField label="Skill" value={skill} onChange={setSkill} placeholder="e.g. design, rust, ML" />
        <Checkbox label="Only teams with open seats" checked={open} onChange={setOpen} />
        {d.access.approved && !hasTeam && <Button variant="primary" label="Create a team" onClick={() => setCreating(true)} />}
      </div>
      {creating && <CreateTeamDialog eventId={e.id} slug={e.slug} onClose={() => setCreating(false)} />}
      <Q state={state} what="teams">
        {(r) => r.teams.length === 0 ? <EmptyState variant={skill || open ? "no-match" : "empty"} title="No teams yet" body="Be the first to start one." /> : (
          <div className="card-grid">
            {r.teams.map((t) => (
              <a key={t.id} className={`card team-card ${t.mine ? "mine" : ""}`} href={href("e", e.slug, "team", t.id)}>
                <div className="row"><BlobImage blobId={t.logoBlobId} alt="" className="team-logo" fallback={<Avatar name={t.name} size={40} />} /><div><h3>{t.name}</h3><span className="muted small">{t.members.length} / {r.maxTeamSize} members{t.mine ? " · your team" : ""}</span></div></div>
                {t.description && <p className="muted clamp">{t.description}</p>}
                {t.challenge && <p className="small">Working on <strong>{t.challenge.title}</strong></p>}
                {t.lookingForMembers && t.openSeats > 0 && <p className="small accent-text">Looking for: {t.desiredSkills.join(", ") || "anyone"}</p>}
                <div className="avatars">{t.members.map((m) => <Avatar key={m.userId} name={m.name} size={26} />)}</div>
              </a>
            ))}
          </div>
        )}
      </Q>
      {people && people.length > 0 && !hasTeam && (
        <Section title="People looking for a team">
          <div className="card-grid">
            {people.slice(0, 12).map((p) => (
              <a key={p.userId} className="card person-card" href={href("u", p.userId)}>
                <div className="row"><Avatar name={p.displayName} blobId={p.avatarBlobId} size={36} /><div><strong>{p.displayName}</strong>{p.experience && <span className="muted small"> · {humanize(p.experience)}</span>}</div></div>
                <Chips items={p.skills.slice(0, 5)} />
              </a>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

function CreateTeamDialog({ eventId, slug, onClose }: { eventId: string; slug: string; onClose: () => void }) {
  const create = useMutation(api.teams.create);
  const { run, busy } = useRun();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState("public");
  const [looking, setLooking] = useState(true);
  const [skills, setSkills] = useState("");
  const submit = async () => {
    const id = await run(() => create({ eventId, name, description, visibility: visibility as "public" | "private", lookingForMembers: looking, desiredSkills: splitList(skills) }), "Team created.");
    if (id) go(href("e", slug, "team", id));
  };
  return (
    <Dialog open title="Create a team" onClose={onClose} actions={<><Button variant="ghost" label="Cancel" onClick={onClose} /><Button variant="primary" label="Create team" busy={busy} onClick={() => void submit()} /></>}>
      <div className="stack">
        <TextField label="Team name" value={name} onChange={setName} required />
        <TextField label="What you want to build" value={description} onChange={setDescription} multiline rows={3} />
        <Select label="Who can see the team" value={visibility} onChange={setVisibility} options={[{ value: "public", label: "Public: anyone at the event" }, { value: "private", label: "Private: members and organizers" }]} />
        <Checkbox label="We are looking for members" checked={looking} onChange={setLooking} />
        <TextField label="Skills you need" value={skills} onChange={setSkills} hint="Separate with commas." />
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- announcements, projects, results

function Announcements({ eventId }: { eventId: string }) {
  const state = useQueryState(api.announcements.forEvent, { eventId });
  return (
    <Q state={state} what="announcements">
      {(list) => list.filter((a) => a.status === "published").length === 0 ? <EmptyState title="No announcements" body="Updates from the organizers appear here and in your notifications." /> : (
        <div className="stack">
          {list.filter((a) => a.status === "published").map((a) => (
            <article key={a.id} className="card announcement"><header><h3>{a.title}</h3><span className="muted small">{a.by} · {fmtDateTime(a.publishedAt)}</span></header><Prose text={a.body} /></article>
          ))}
        </div>
      )}
    </Q>
  );
}

function Showcase({ eventId }: { eventId: string }) {
  const state = useQueryState(api.submissions.showcase, { eventId });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Q state={state} what="projects">
      {(list) => list.length === 0 ? <EmptyState title="No public projects yet" body="Projects appear here when the organizers make them public or after the winners are announced." /> : (
        <>
          <div className="card-grid">
            {list.map((p) => (
              <button key={p.submissionId} type="button" className="card project-card" onClick={() => setOpen(p.versionId)}>
                <BlobImage blobId={p.imageBlobId} alt="" className="project-shot" fallback={<div className="project-shot placeholder">{p.name.slice(0, 1)}</div>} />
                <div className="project-card-body">
                  {p.winner && <span className="chip gold">Winner</span>}
                  <h3>{p.name}</h3>
                  <p className="muted">{p.tagline}</p>
                  <span className="small">by {p.teamName}</span>
                  <Chips items={p.technologies.slice(0, 4)} />
                </div>
              </button>
            ))}
          </div>
          {open && <ProjectDialog versionId={open} onClose={() => setOpen(null)} />}
        </>
      )}
    </Q>
  );
}

export function ProjectDialog({ versionId, onClose }: { versionId: string; onClose: () => void }) {
  const state = useQueryState(api.submissions.version, { versionId });
  return (
    <Dialog open title={state.data?.name ?? "Project"} onClose={onClose} actions={<Button variant="ghost" label="Close" onClick={onClose} />}>
      <Q state={state} what="the project">{(v) => <ProjectView v={v} />}</Q>
    </Dialog>
  );
}

export function ProjectView({ v }: { v: NonNullable<ReturnType<typeof useQuery<typeof api.submissions.version>>> }) {
  const shots = v.artifacts.filter((a) => a.kind === "screenshot" || a.kind === "image");
  const files = v.artifacts.filter((a) => a.kind !== "screenshot" && a.kind !== "image");
  return (
    <div className="project-view stack">
      <p className="lede">{v.tagline}</p>
      {v.team && <p className="muted">By {v.team.name}: {v.team.members.map((m) => m.name).join(", ")}</p>}
      {v.challenge && <p>Challenge: <strong>{v.challenge.title}</strong></p>}
      {shots.length > 0 && <div className="shots">{shots.map((a) => <BlobImage key={a.id} blobId={a.blobId} alt={a.name} />)}</div>}
      <div className="row wrap">
        {v.demoUrl && <a className="button-link" href={v.demoUrl} target="_blank" rel="noreferrer">Live demo</a>}
        {v.repositoryUrl && <a className="button-link secondary" href={v.repositoryUrl} target="_blank" rel="noreferrer">Source</a>}
        {v.videoUrl && <a className="button-link secondary" href={v.videoUrl} target="_blank" rel="noreferrer">Video</a>}
      </div>
      <Prose text={v.description} />
      {([["Problem", v.problem], ["Solution", v.solution], ["What is new", v.innovation]] as const).map(([k, t]) => t ? <div key={k}><h4>{k}</h4><Prose text={t} /></div> : null)}
      <Chips items={v.technologies} />
      {files.length > 0 && <><h4>Files</h4><ul>{files.map((a) => <li key={a.id}><BlobDownload blobId={a.blobId} name={a.name} /> <span className="muted">{humanize(a.kind)} · {fmtSize(a.size)}</span></li>)}</ul></>}
      <p className="muted small mono">Version {v.number} · {v.kind === "final" ? "final submission" : "checkpoint"} · {fmtDate(v.createdAt)} · sha256 {v.digest.slice(0, 12)}…</p>
    </div>
  );
}

function Results({ eventId }: { eventId: string }) {
  const state = useQueryState(api.results.forEvent, { eventId });
  return (
    <Q state={state} what="results">
      {(r) => (
        <div className="stack-lg">
          {r.preview && <Alert tone="attention" title="Preview">Only organizers see this until the results are published.</Alert>}
          {!r.published && !r.preview && <EmptyState title="Not announced yet" body="Winners appear here when the organizers publish the results." />}
          {r.awards.length > 0 && <AwardList awards={r.awards} />}
          {r.leaderboard && r.leaderboard.length > 0 && (
            <Section title="Leaderboard">
              <ol className="leaderboard">{r.leaderboard.map((row) => <li key={row.rank + row.teamName}><span className="rank">{row.rank}</span><span><strong>{row.projectName}</strong> <span className="muted">by {row.teamName}</span></span><span className="score">{row.score.toFixed(1)}</span></li>)}</ol>
            </Section>
          )}
        </div>
      )}
    </Q>
  );
}

export function useSignedIn() {
  return Boolean(useSession().session?.principal);
}
