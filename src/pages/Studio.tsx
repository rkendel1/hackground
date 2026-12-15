import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryState, useSession } from "@feltdb/feltkit/react";
import { Alert, Button, Checkbox, ConfirmAction, DataTable, Dialog, EmptyState, FieldGroup, PageHeader, Select, StatusIndicator, Tabs, TextField } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { STATUS_LABEL, STATUS_ORDER, TRANSITIONS, type EventStatus } from "../../shared/lifecycle";
import { BlobImage, EventStatusBadge, FORMAT_LABEL, MAX_UPLOAD, Q, Section, fileToBase64, fmtDate, fmtDateTime, fromLocalInput, go, href, humanize, splitList, toLocalInput, useRun, useToast } from "../lib";
import { Announcements, Analytics, History, JudgingAdmin, Program, Registrations, ResultsAdmin, Staff, SubmissionsAdmin } from "./StudioOps";

// ---------------------------------------------------------------- home: organizations and their events

export function StudioHome() {
  const orgs = useQueryState(api.orgs.mine, {});
  const assigned = useQuery(api.events.studio, {});
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader eyebrow="Organizer Studio" title="Host hackathons" description="Your organizations and every event you run." actions={<Button label="New organization" onClick={() => setCreating(true)} />} />
      {creating && <CreateOrg onClose={() => setCreating(false)} />}
      <Q state={orgs} what="your organizations">
        {(list) => (
          <div className="stack-lg">
            {list.length === 0 && <EmptyState title="No organizations yet" body="Create an organization to host your first hackathon. You become its owner." action={<Button variant="primary" label="Create an organization" onClick={() => setCreating(true)} />} />}
            {list.map((o) => <OrgEvents key={o.id} org={o} />)}
            {assigned && assigned.filter((e) => !list.length || true).length > 0 && (
              <Section title="Events you help run">
                <ul className="plain">{assigned.map((e) => <li key={e.id} className="row between"><a href={href("studio", e.id)}>{e.name}</a><span className="small"><EventStatusBadge status={e.status as EventStatus} /> {fmtDate(e.startsAt)}</span></li>)}</ul>
              </Section>
            )}
          </div>
        )}
      </Q>
    </>
  );
}

function OrgEvents({ org }: { org: { id: string; name: string; slug: string; role: string; status: string; logoBlobId?: string } }) {
  const events = useQueryState(api.events.forOrganization, { organizationId: org.id });
  const [creating, setCreating] = useState(false);
  const canCreate = org.role === "owner" || org.role === "organizer";
  return (
    <section className="card stack">
      <div className="row between wrap">
        <div className="row"><BlobImage blobId={org.logoBlobId} alt="" className="team-logo" /><div><h2>{org.name}</h2><span className="muted small">{humanize(org.role)}{org.status === "suspended" ? " · suspended by the platform" : ""}</span></div></div>
        <div className="row">
          <Button variant="secondary" size="sm" label="Organization settings" onClick={() => go(href("studio", "org", org.id))} />
          {canCreate && <Button size="sm" label="New event" onClick={() => setCreating(true)} />}
        </div>
      </div>
      {creating && <CreateEvent organizationId={org.id} onClose={() => setCreating(false)} />}
      <Q state={events} what="events">
        {(list) => list.length === 0 ? <p className="muted">No events yet.</p> : (
          <DataTable
            label={`${org.name} events`}
            columns={[{ id: "name", header: "Event" }, { id: "status", header: "Status" }, { id: "when", header: "Starts" }, { id: "people", header: "Builders", align: "end" }, { id: "pending", header: "Pending", align: "end" }]}
            rows={list.map((e) => ({ key: e.id, onSelect: () => go(href("studio", e.id)), cells: { name: <strong>{e.name}</strong>, status: <EventStatusBadge status={e.status as EventStatus} />, when: fmtDate(e.startsAt), people: e.participants, pending: e.pending || "" } }))}
          />
        )}
      </Q>
    </section>
  );
}

const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

function CreateOrg({ onClose }: { onClose: () => void }) {
  const create = useMutation(api.orgs.create);
  const { run, busy } = useRun();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  return (
    <Dialog open title="New organization" onClose={onClose} actions={<><Button variant="ghost" label="Cancel" onClick={onClose} /><Button label="Create" busy={busy} onClick={() => void run(() => create({ name, slug: slug || slugify(name), ...(description ? { description } : {}) }), "Organization created.").then((id) => id && onClose())} /></>}>
      <div className="stack">
        <TextField label="Name" value={name} onChange={setName} required />
        <TextField label="Address name" value={slug || slugify(name)} onChange={setSlug} hint="Lowercase letters, digits and dashes." />
        <TextField label="Description" value={description} onChange={setDescription} multiline rows={3} />
      </div>
    </Dialog>
  );
}

function CreateEvent({ organizationId, onClose }: { organizationId: string; onClose: () => void }) {
  const create = useMutation(api.events.create);
  const { run, busy } = useRun();
  const day = 86_400_000;
  const base = Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 14 * day;
  const [f, setF] = useState({ name: "", slug: "", tagline: "", category: "General", format: "hybrid", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, startsAt: toLocalInput(base), endsAt: toLocalInput(base + 2 * day), submissionDeadline: toLocalInput(base + 2 * day - 4 * 3_600_000) });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const submit = () => run(() => create({
    organizationId, name: f.name, slug: f.slug || slugify(f.name), format: f.format as "hybrid", timezone: f.timezone, ...(f.tagline ? { tagline: f.tagline } : {}), ...(f.category ? { category: f.category } : {}),
    startsAt: fromLocalInput(f.startsAt)!, endsAt: fromLocalInput(f.endsAt)!, submissionDeadline: fromLocalInput(f.submissionDeadline)!,
  }), "Draft event created.").then((id) => id && go(href("studio", id, "settings")));
  return (
    <Dialog open title="New event" description="It starts as a private draft: configure it, then publish." onClose={onClose} actions={<><Button variant="ghost" label="Cancel" onClick={onClose} /><Button label="Create draft" busy={busy} onClick={() => void submit()} /></>}>
      <div className="stack">
        <TextField label="Name" value={f.name} onChange={set("name")} required />
        <TextField label="Address name" value={f.slug || slugify(f.name)} onChange={set("slug")} hint="Used in the event's link." />
        <TextField label="Tagline" value={f.tagline} onChange={set("tagline")} />
        <div className="grid-2">
          <TextField label="Category" value={f.category} onChange={set("category")} />
          <Select label="Format" value={f.format} onChange={set("format")} options={Object.entries(FORMAT_LABEL).map(([value, label]) => ({ value, label }))} />
          <TextField label="Starts" type="datetime-local" value={f.startsAt} onChange={set("startsAt")} required />
          <TextField label="Ends" type="datetime-local" value={f.endsAt} onChange={set("endsAt")} required />
          <TextField label="Submissions due" type="datetime-local" value={f.submissionDeadline} onChange={set("submissionDeadline")} required />
          <TextField label="Time zone" value={f.timezone} onChange={set("timezone")} />
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- organization settings

export function StudioOrg({ organizationId }: { organizationId: string }) {
  const { session } = useSession();
  const orgs = useQueryState(api.orgs.mine, {});
  const members = useQueryState(api.orgs.members, { organizationId });
  const m = { update: useMutation(api.orgs.update), setLogo: useMutation(api.orgs.setLogo), setMember: useMutation(api.orgs.setMember), removeMember: useMutation(api.orgs.removeMember) };
  const { run, busy } = useRun();
  const toast = useToast();
  const org = orgs.data?.find((o) => o.id === organizationId);
  const [f, setF] = useState({ name: "", description: "", website: "", accentColor: "#6d28d9" });
  const [who, setWho] = useState("");
  const [role, setRole] = useState("organizer");
  useEffect(() => { if (org) setF({ name: org.name, description: org.description ?? "", website: org.website ?? "", accentColor: org.accentColor ?? "#6d28d9" }); }, [org?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!orgs.data) return <Q state={orgs} what="the organization">{() => null}</Q>;
  if (!org) return <EmptyState title="Not found" body="You are not a member of this organization." />;
  const owner = org.role === "owner";
  return (
    <>
      <PageHeader eyebrow={<a href="#/studio">Organizer Studio</a>} title={org.name} description={`Your role: ${humanize(org.role)}`} />
      <div className="two-col">
        <form className="stack card" onSubmit={(e) => (e.preventDefault(), void run(() => m.update({ organizationId, name: f.name, description: f.description, ...(f.website ? { website: f.website } : {}), accentColor: f.accentColor }), "Saved."))}>
          <h2>Identity</h2>
          <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} readOnly={!owner} />
          <TextField label="Description" value={f.description} onChange={(v) => setF({ ...f, description: v })} multiline rows={3} readOnly={!owner} />
          <TextField label="Website" type="url" value={f.website} onChange={(v) => setF({ ...f, website: v })} readOnly={!owner} />
          <label className="color-input">Accent color <input type="color" value={f.accentColor} disabled={!owner} onChange={(e) => setF({ ...f, accentColor: e.target.value })} /></label>
          <BlobImage blobId={org.logoBlobId} alt="Logo" className="org-logo-preview" />
          {owner && <label className="file-input">Logo (up to 1 MB) <input type="file" accept="image/*" onChange={(e) => { const file = e.target.files?.[0]; if (!file) return; if (file.size > MAX_UPLOAD) return void toast({ tone: "critical", text: "Logos can be at most 1 MB." }); void run(async () => m.setLogo({ organizationId, name: file.name, contentType: file.type, dataBase64: await fileToBase64(file) }), "Logo updated."); }} /></label>}
          {owner && <div><Button type="submit" variant="primary" label="Save" busy={busy} /></div>}
        </form>
        <div className="stack card">
          <h2>People</h2>
          <Q state={members} what="members">
            {(list) => (
              <ul className="member-list">
                {list.map((mm) => (
                  <li key={mm.id}><div><strong>{mm.name}</strong> <span className="muted small">{mm.userId}</span><div className="small">{humanize(mm.role)}</div></div>
                    {owner && mm.userId !== session?.principal?.id && <Button size="sm" variant="ghost" label="Remove" onClick={() => void run(() => m.removeMember({ organizationId, userId: mm.userId }))} />}
                  </li>
                ))}
              </ul>
            )}
          </Q>
          {owner && (
            <div className="stack">
              <h3>Add or change a member</h3>
              <TextField label="User id" value={who} onChange={setWho} />
              <Select label="Role" value={role} onChange={setRole} options={[{ value: "owner", label: "Owner: everything, including people" }, { value: "organizer", label: "Organizer: runs events" }, { value: "staff", label: "Staff: sees and helps, decides nothing" }]} />
              <Button label="Save member" onClick={() => void run(() => m.setMember({ organizationId, userId: who.trim(), role: role as "owner" }), "Member saved.").then((r) => r !== undefined && setWho(""))} />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- one event

type Manage = NonNullable<ReturnType<typeof useQuery<typeof api.events.manage>>>;
const TABS = ["overview", "settings", "registrations", "program", "submissions", "judging", "results", "announcements", "staff", "analytics", "history"] as const;

export function StudioEvent({ eventId, tab }: { eventId: string; tab: string }) {
  const state = useQueryState(api.events.manage, { eventId });
  return (
    <Q state={state} what="the event">
      {(d) => {
        const tabs = TABS.filter((t) => d.organizer || !["settings", "results", "history", "judging", "staff"].includes(t));
        const active = (tabs as readonly string[]).includes(tab) ? tab : "overview";
        return (
          <>
            <PageHeader
              eyebrow={<a href="#/studio">{d.organization.name}</a>}
              title={d.event.name}
              status={<EventStatusBadge status={d.event.status as EventStatus} />}
              actions={<Button variant="secondary" label="View event page" onClick={() => go(href("e", d.event.slug))} />}
            />
            <Tabs tabs={tabs.map((t) => ({ id: t, label: humanize(t) }))} active={active} onSelect={(id) => go(href("studio", eventId, id))} label="Event management" />
            <div className="tab-body">
              {active === "overview" && <Overview d={d} />}
              {active === "settings" && <Settings d={d} />}
              {active === "registrations" && <Registrations eventId={eventId} organizer={d.organizer} />}
              {active === "program" && <Program d={d} />}
              {active === "submissions" && <SubmissionsAdmin d={d} />}
              {active === "judging" && <JudgingAdmin d={d} />}
              {active === "results" && <ResultsAdmin d={d} />}
              {active === "announcements" && <Announcements d={d} />}
              {active === "staff" && <Staff eventId={eventId} />}
              {active === "analytics" && <Analytics eventId={eventId} />}
              {active === "history" && <History eventId={eventId} />}
            </div>
          </>
        );
      }}
    </Q>
  );
}

const TRANSITION_WORDS: Partial<Record<EventStatus, string>> = {
  published: "Publish", registration_open: "Open registration", in_progress: "Start hacking", submissions_closed: "Close submissions",
  judging: "Start judging", draft: "Back to draft", archived: "Archive",
};

function Overview({ d }: { d: Manage }) {
  const ops = useQueryState(api.events.operations, { eventId: d.event.id });
  const transition = useMutation(api.events.transition);
  const { run, busy } = useRun();
  const [to, setTo] = useState<EventStatus | null>(null);
  const status = d.event.status as EventStatus;
  const next = TRANSITIONS[status];
  return (
    <div className="stack-lg">
      <section className="card lifecycle">
        <ol className="lifecycle-steps">{STATUS_ORDER.map((s) => <li key={s} className={s === status ? "current" : STATUS_ORDER.indexOf(s) < STATUS_ORDER.indexOf(status) ? "done" : ""}>{STATUS_LABEL[s]}</li>)}</ol>
        {d.organizer && (
          <div className="row wrap">
            {next.map((s) => <Button key={s} variant={s === "draft" || s === "published" && status === "registration_open" || s === "in_progress" && status === "submissions_closed" ? "secondary" : "primary"} label={s === "in_progress" && status === "submissions_closed" ? "Reopen submissions" : s === "published" && status === "registration_open" ? "Pause registration" : TRANSITION_WORDS[s] ?? STATUS_LABEL[s]} onClick={() => setTo(s)} />)}
            {status === "judging" && <span className="muted">Publish the results from the Results tab.</span>}
          </div>
        )}
      </section>
      <Q state={ops} what="operations">
        {(o) => (
          <>
            {o.issues.length > 0 && <Alert tone="attention" title="Needs attention"><ul>{o.issues.map((i) => <li key={i}>{i}</li>)}</ul></Alert>}
            <div className="stat-row">
              <Stat label="Approved" value={o.registrations.approved} sub={o.capacity ? `of ${o.capacity}` : undefined} />
              <Stat label="Pending" value={o.registrations.pending} />
              <Stat label="Waitlisted" value={o.registrations.waitlisted} />
              <Stat label="Teams" value={o.teams.active} sub={`${o.teams.members} members`} />
              <Stat label="Without a team" value={o.teams.unteamed} />
              <Stat label="Submitted" value={o.submissions.submitted} sub={`${o.submissions.drafts} drafts`} />
              <Stat label="Evaluations" value={`${o.judging.submitted}/${o.judging.assignments}`} sub={`${o.judging.judges} judges`} />
            </div>
            {o.challenges.length > 0 && (
              <DataTable label="Challenges" columns={[{ id: "t", header: "Challenge" }, { id: "s", header: "Status" }, { id: "n", header: "Teams", align: "end" }]} rows={o.challenges.map((c) => ({ key: c.id, cells: { t: c.title, s: humanize(c.status), n: c.teams } }))} />
            )}
          </>
        )}
      </Q>
      <ConfirmAction
        open={to !== null}
        title={`${to ? TRANSITION_WORDS[to] ?? STATUS_LABEL[to] : ""}?`}
        description={`The event moves from ${STATUS_LABEL[status]} to ${to ? STATUS_LABEL[to] : ""}.`}
        consequences={to === "submissions_closed" ? ["Teams can no longer submit or edit (except revisions you request)."] : to === "judging" ? ["Judges can score once you open a round."] : to === "registration_open" ? ["People can register now."] : to === "published" && status === "draft" ? ["The event page becomes visible (per its visibility setting)."] : []}
        confirmLabel="Confirm"
        busy={busy}
        onCancel={() => setTo(null)}
        onConfirm={() => void run(() => transition({ eventId: d.event.id, to: to! }), `Now ${STATUS_LABEL[to!]}.`).then(() => setTo(null))}
      />
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return <div className="stat"><span className="stat-value">{value}</span><span className="stat-label">{label}</span>{sub && <span className="muted small">{sub}</span>}</div>;
}

// ---------------------------------------------------------------- settings

type Ev = Manage["event"];

function Settings({ d }: { d: Manage }) {
  const e = d.event;
  const update = useMutation(api.events.update);
  const setImage = useMutation(api.events.setImage);
  const setInviteCode = useMutation(api.events.setInviteCode);
  const { run, busy } = useRun();
  const toast = useToast();
  const [code, setCode] = useState<string | null>(null);
  const init = (x: Ev) => ({
    name: x.name, tagline: x.tagline ?? "", description: x.description ?? "", category: x.category, tags: x.tags.join(", "), visibility: x.visibility, format: x.format,
    location: x.location ?? "", website: x.website ?? "", accentColor: x.accentColor ?? "#6d28d9", timezone: x.timezone,
    registrationOpensAt: toLocalInput(x.registrationOpensAt), registrationClosesAt: toLocalInput(x.registrationClosesAt), startsAt: toLocalInput(x.startsAt), endsAt: toLocalInput(x.endsAt),
    teamFormationDeadline: toLocalInput(x.teamFormationDeadline), submissionDeadline: toLocalInput(x.submissionDeadline), judgingEndsAt: toLocalInput(x.judgingEndsAt), winnersAnnouncedAt: toLocalInput(x.winnersAnnouncedAt),
    participation: x.participation, minTeamSize: String(x.minTeamSize), maxTeamSize: String(x.maxTeamSize), requiresApproval: x.requiresApproval, capacity: x.capacity ? String(x.capacity) : "",
    waitlist: x.waitlist, inviteOnly: x.inviteOnly, eligibility: x.eligibility ?? "", minAge: x.minAge ? String(x.minAge) : "", allowedCountries: x.allowedCountries.join(", "),
    questions: x.questions.map((q) => `${q.required ? "*" : ""}${q.label}`).join("\n"), rules: x.rules ?? "", terms: x.terms ?? "",
    faqs: x.faqs.map((f) => `${f.question}\n${f.answer}`).join("\n\n"), resources: x.resources.map((r) => `${r.label} | ${r.url}`).join("\n"), sponsors: x.sponsors.map((s) => `${s.name} | ${s.tier ?? ""} | ${s.url ?? ""}`).join("\n"),
    allowRevisions: x.allowRevisions, blindJudging: x.blindJudging, publicLeaderboard: x.publicLeaderboard, projectsPublic: x.projectsPublic,
  });
  const [f, setF] = useState(() => init(e));
  useEffect(() => setF(init(e)), [e.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = <K extends keyof typeof f>(k: K) => (v: (typeof f)[K]) => setF({ ...f, [k]: v });
  const txt = (k: keyof typeof f) => set(k) as (v: string) => void;
  const bool = (k: keyof typeof f) => set(k) as (v: boolean) => void;

  const save = () => {
    const optionalDates = ["registrationOpensAt", "registrationClosesAt", "teamFormationDeadline", "judgingEndsAt", "winnersAnnouncedAt"] as const;
    const clear: string[] = [];
    const dates: Record<string, number> = {};
    for (const k of optionalDates) { const v = fromLocalInput(f[k]); if (v === undefined) clear.push(k); else dates[k] = v; }
    if (!f.capacity) clear.push("capacity");
    if (!f.minAge) clear.push("minAge");
    if (!f.location) clear.push("location");
    if (!f.website) clear.push("website");
    const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
    return run(() => update({
      eventId: e.id, name: f.name, tagline: f.tagline, description: f.description, category: f.category, tags: splitList(f.tags), visibility: f.visibility, format: f.format,
      ...(f.location ? { location: f.location } : {}), ...(f.website ? { website: f.website } : {}), accentColor: f.accentColor, timezone: f.timezone,
      startsAt: fromLocalInput(f.startsAt)!, endsAt: fromLocalInput(f.endsAt)!, submissionDeadline: fromLocalInput(f.submissionDeadline)!, ...dates,
      participation: f.participation, minTeamSize: Number(f.minTeamSize), maxTeamSize: Number(f.maxTeamSize), requiresApproval: f.requiresApproval,
      ...(f.capacity ? { capacity: Number(f.capacity) } : {}), waitlist: f.waitlist, inviteOnly: f.inviteOnly, eligibility: f.eligibility, ...(f.minAge ? { minAge: Number(f.minAge) } : {}),
      allowedCountries: splitList(f.allowedCountries).map((c) => c.toUpperCase()),
      questions: lines(f.questions).map((l, i) => ({ id: `q${i + 1}`, label: l.replace(/^\*/, "").trim(), required: l.startsWith("*") })),
      rules: f.rules, terms: f.terms,
      faqs: f.faqs.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean).map((b) => { const [q, ...a] = b.split("\n"); return { question: q!.trim(), answer: a.join("\n").trim() }; }),
      resources: lines(f.resources).map((l) => { const [label, url] = l.split("|").map((x) => x.trim()); return { label: label!, url: url ?? "" }; }),
      sponsors: lines(f.sponsors).map((l) => { const [name, tier, url] = l.split("|").map((x) => x.trim()); return { name: name!, ...(tier ? { tier } : {}), ...(url ? { url } : {}) }; }),
      allowRevisions: f.allowRevisions, blindJudging: f.blindJudging, publicLeaderboard: f.publicLeaderboard, projectsPublic: f.projectsPublic,
      clear: clear as never,
    }), "Event saved.");
  };
  const image = (which: "cover" | "logo") => (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_UPLOAD) return void toast({ tone: "critical", text: "Images can be at most 1 MB." });
    void run(async () => setImage({ eventId: e.id, which, name: file.name, contentType: file.type, dataBase64: await fileToBase64(file) }), "Image updated.");
  };
  return (
    <form className="stack-lg settings" onSubmit={(ev) => (ev.preventDefault(), void save())}>
      <div className="sticky-save"><span className="muted small">Last saved {fmtDateTime(e.updatedAt)}</span><Button type="submit" variant="primary" label="Save changes" busy={busy} /></div>
      <FieldGroup legend="Identity">
        <div className="grid-2">
          <TextField label="Name" value={f.name} onChange={txt("name")} required />
          <TextField label="Tagline" value={f.tagline} onChange={txt("tagline")} />
          <TextField label="Category" value={f.category} onChange={txt("category")} />
          <TextField label="Tags" value={f.tags} onChange={txt("tags")} hint="Separate with commas." />
        </div>
        <TextField label="Description" value={f.description} onChange={txt("description")} multiline rows={6} />
        <div className="grid-2">
          <Select label="Visibility" value={f.visibility} onChange={txt("visibility")} options={[{ value: "public", label: "Public: listed in Discover" }, { value: "unlisted", label: "Unlisted: anyone with the link" }, { value: "private", label: "Private: invited people only" }]} />
          <Select label="Format" value={f.format} onChange={txt("format")} options={Object.entries(FORMAT_LABEL).map(([value, label]) => ({ value, label }))} />
          <TextField label="Location" value={f.location} onChange={txt("location")} />
          <TextField label="Website" type="url" value={f.website} onChange={txt("website")} />
        </div>
        <div className="row wrap">
          <label className="color-input">Accent color <input type="color" value={f.accentColor} onChange={(ev) => setF({ ...f, accentColor: ev.target.value })} /></label>
          <label className="file-input">Cover image <input type="file" accept="image/*" onChange={(ev) => image("cover")(ev.target.files?.[0])} /></label>
          <label className="file-input">Logo <input type="file" accept="image/*" onChange={(ev) => image("logo")(ev.target.files?.[0])} /></label>
          <BlobImage blobId={e.coverBlobId} alt="Cover" className="cover-preview" />
        </div>
      </FieldGroup>
      <FieldGroup legend="Schedule" hint={`Times in your browser's zone; the event's zone is ${e.timezone}.`}>
        <div className="grid-3">
          <TextField label="Registration opens" type="datetime-local" value={f.registrationOpensAt} onChange={txt("registrationOpensAt")} />
          <TextField label="Registration closes" type="datetime-local" value={f.registrationClosesAt} onChange={txt("registrationClosesAt")} />
          <TextField label="Time zone" value={f.timezone} onChange={txt("timezone")} />
          <TextField label="Starts" type="datetime-local" value={f.startsAt} onChange={txt("startsAt")} required />
          <TextField label="Team formation closes" type="datetime-local" value={f.teamFormationDeadline} onChange={txt("teamFormationDeadline")} />
          <TextField label="Submissions due" type="datetime-local" value={f.submissionDeadline} onChange={txt("submissionDeadline")} required />
          <TextField label="Ends" type="datetime-local" value={f.endsAt} onChange={txt("endsAt")} required />
          <TextField label="Judging ends" type="datetime-local" value={f.judgingEndsAt} onChange={txt("judgingEndsAt")} />
          <TextField label="Winners announced" type="datetime-local" value={f.winnersAnnouncedAt} onChange={txt("winnersAnnouncedAt")} />
        </div>
      </FieldGroup>
      <FieldGroup legend="Participation">
        <div className="grid-3">
          <Select label="Who builds" value={f.participation} onChange={txt("participation")} options={[{ value: "team", label: "Teams" }, { value: "individual", label: "Individuals" }, { value: "either", label: "Teams or solo" }]} />
          <TextField label="Minimum team size" type="number" min={1} max={50} value={f.minTeamSize} onChange={txt("minTeamSize")} />
          <TextField label="Maximum team size" type="number" min={1} max={50} value={f.maxTeamSize} onChange={txt("maxTeamSize")} />
          <TextField label="Capacity" type="number" min={1} value={f.capacity} onChange={txt("capacity")} hint="Empty: unlimited." />
          <TextField label="Minimum age" type="number" min={0} value={f.minAge} onChange={txt("minAge")} />
          <TextField label="Countries" value={f.allowedCountries} onChange={txt("allowedCountries")} hint="Two-letter codes, commas. Empty: anywhere." />
        </div>
        <div className="row wrap">
          <Checkbox label="Approve each registration" checked={f.requiresApproval} onChange={bool("requiresApproval")} />
          <Checkbox label="Waitlist when full" checked={f.waitlist} onChange={bool("waitlist")} />
          <Checkbox label="By invitation code only" checked={f.inviteOnly} onChange={bool("inviteOnly")} />
        </div>
        <TextField label="Eligibility" value={f.eligibility} onChange={txt("eligibility")} multiline rows={2} />
        <TextField label="Registration questions" value={f.questions} onChange={txt("questions")} multiline rows={3} hint="One per line. Start a line with * to make it required." />
        <div className="row wrap">
          <Button variant="secondary" label={e.hasInviteCode ? "New invitation code" : "Create invitation code"} onClick={() => void run(() => setInviteCode({ eventId: e.id, enabled: true })).then((c) => c && setCode(c))} />
          {e.hasInviteCode && <Button variant="ghost" label="Remove code" onClick={() => void run(() => setInviteCode({ eventId: e.id, enabled: false }), "Code removed.")} />}
          {code && <Alert tone="info" title="Invitation code">Share <strong className="mono">{code}</strong>. It is shown only now: Hackground keeps only its fingerprint.</Alert>}
        </div>
      </FieldGroup>
      <FieldGroup legend="Content">
        <TextField label="Rules" value={f.rules} onChange={txt("rules")} multiline rows={5} />
        <TextField label="Terms" value={f.terms} onChange={txt("terms")} multiline rows={3} />
        <TextField label="Questions and answers" value={f.faqs} onChange={txt("faqs")} multiline rows={5} hint="A question on one line, its answer below; a blank line between pairs." />
        <TextField label="Resources" value={f.resources} onChange={txt("resources")} multiline rows={3} hint="One per line: Label | https://…" />
        <TextField label="Sponsors" value={f.sponsors} onChange={txt("sponsors")} multiline rows={3} hint="One per line: Name | Tier | https://…" />
      </FieldGroup>
      <FieldGroup legend="Judging and results">
        <Checkbox label="Allow revision requests after submission" checked={f.allowRevisions} onChange={bool("allowRevisions")} />
        <Checkbox label="Blind judging: judges do not see team names" checked={f.blindJudging} onChange={bool("blindJudging")} hint="Locked once the first evaluation is in." />
        <Checkbox label="Show a public leaderboard with the results" checked={f.publicLeaderboard} onChange={bool("publicLeaderboard")} />
        <Checkbox label="Show public projects before results are published" checked={f.projectsPublic} onChange={bool("projectsPublic")} />
      </FieldGroup>
      <div className="row"><Button type="submit" variant="primary" label="Save changes" busy={busy} /><StatusIndicator tone="neutral" label={`Status: ${STATUS_LABEL[e.status as EventStatus]}`} /></div>
    </form>
  );
}
