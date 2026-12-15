import { useEffect, useState } from "react";
import { useMutation, useQueryState, useSession } from "@feltdb/feltkit/react";
import { Button, EmptyState, PageHeader, Select, TextField } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { Avatar, Chips, EventStatusBadge, MAX_UPLOAD, Prose, Q, Section, fileToBase64, fmtDate, href, humanize, splitList, useRun, useToast } from "../lib";
import type { EventStatus } from "../../shared/lifecycle";

export function MyProfile() {
  const { session } = useSession();
  const state = useQueryState(api.profiles.mine, {});
  const save = useMutation(api.profiles.save);
  const setAvatar = useMutation(api.profiles.setAvatar);
  const { run, busy } = useRun();
  const toast = useToast();
  const p = state.data?.profile ?? null;
  const [f, setF] = useState({ displayName: "", bio: "", skills: "", interests: "", experience: "intermediate", portfolioUrl: "", githubUrl: "", linkedinUrl: "" });
  useEffect(() => {
    if (!state.data) return;
    setF({
      displayName: p?.displayName ?? session?.principal?.displayName ?? "", bio: p?.bio ?? "", skills: (p?.skills ?? []).join(", "), interests: (p?.interests ?? []).join(", "),
      experience: p?.experience ?? "intermediate", portfolioUrl: p?.portfolioUrl ?? "", githubUrl: p?.githubUrl ?? "", linkedinUrl: p?.linkedinUrl ?? "",
    });
  }, [state.data?.profile?.updatedAt, state.data === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  return (
    <>
      <PageHeader eyebrow="Profile" title="Your builder profile" description="Organizers and teams see this when you register and look for teammates." actions={state.data ? <Button variant="secondary" label="View public profile" onClick={() => (window.location.hash = href("u", state.data!.userId).slice(1))} /> : undefined} />
      <Q state={state} what="your profile">
        {() => (
          <div className="two-col">
            <form className="stack" onSubmit={(e) => {
              e.preventDefault();
              void run(() => save({
                displayName: f.displayName, bio: f.bio, skills: splitList(f.skills), interests: splitList(f.interests), experience: f.experience as "beginner",
                ...(f.portfolioUrl ? { portfolioUrl: f.portfolioUrl } : {}), ...(f.githubUrl ? { githubUrl: f.githubUrl } : {}), ...(f.linkedinUrl ? { linkedinUrl: f.linkedinUrl } : {}),
              }), "Profile saved.");
            }}>
              <TextField label="Display name" value={f.displayName} onChange={set("displayName")} required />
              <TextField label="About you" value={f.bio} onChange={set("bio")} multiline rows={4} />
              <TextField label="Skills" value={f.skills} onChange={set("skills")} hint="Separate with commas: what you can bring to a team." />
              <TextField label="Interests" value={f.interests} onChange={set("interests")} hint="Separate with commas." />
              <Select label="Experience" value={f.experience} onChange={set("experience")} options={["beginner", "intermediate", "advanced", "expert"].map((v) => ({ value: v, label: humanize(v) }))} />
              <TextField label="Portfolio" type="url" value={f.portfolioUrl} onChange={set("portfolioUrl")} placeholder="https://" />
              <TextField label="GitHub" type="url" value={f.githubUrl} onChange={set("githubUrl")} placeholder="https://github.com/…" />
              <TextField label="LinkedIn" type="url" value={f.linkedinUrl} onChange={set("linkedinUrl")} placeholder="https://linkedin.com/in/…" />
              <div><Button type="submit" variant="primary" label="Save profile" busy={busy} /></div>
            </form>
            <aside className="card stack">
              <Avatar name={f.displayName || "?"} blobId={p?.avatarBlobId} size={96} />
              <label className="file-input">Profile picture (up to 1 MB) <input type="file" accept="image/*" onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > MAX_UPLOAD) return void toast({ tone: "critical", text: "Pictures can be at most 1 MB." });
                void run(async () => setAvatar({ name: file.name, contentType: file.type, dataBase64: await fileToBase64(file) }), "Picture updated.");
              }} /></label>
            </aside>
          </div>
        )}
      </Q>
    </>
  );
}

export function ProfilePage({ userId }: { userId: string }) {
  const state = useQueryState(api.profiles.get, { userId });
  return (
    <Q state={state} what="the profile">
      {(d) => !d.profile ? <EmptyState title="No profile yet" body="This person has not set up a profile." /> : (
        <>
          <div className="profile-head">
            <Avatar name={d.profile.displayName} blobId={d.profile.avatarBlobId} size={88} />
            <div>
              <h1>{d.profile.displayName}</h1>
              <p className="muted">{humanize(d.profile.experience)} builder · <span className="mono">{userId}</span></p>
              <div className="row wrap">
                {d.profile.githubUrl && <a href={d.profile.githubUrl} target="_blank" rel="noreferrer">GitHub</a>}
                {d.profile.portfolioUrl && <a href={d.profile.portfolioUrl} target="_blank" rel="noreferrer">Portfolio</a>}
                {d.profile.linkedinUrl && <a href={d.profile.linkedinUrl} target="_blank" rel="noreferrer">LinkedIn</a>}
              </div>
            </div>
          </div>
          <div className="two-col">
            <div className="stack-lg">
              <Prose text={d.profile.bio} />
              <Section title="Skills"><Chips items={d.profile.skills} tone="accent" /></Section>
              {d.profile.interests.length > 0 && <Section title="Interests"><Chips items={d.profile.interests} /></Section>}
            </div>
            <aside className="stack-lg">
              <Section title="Awards">
                {d.awards.length === 0 ? <p className="muted">None yet.</p> : <ul className="achievements">{d.awards.map((a, i) => <li key={i}><span aria-hidden>🏆</span><div><strong>{a.award}</strong><div className="small">{a.projectName} · <a href={href("e", a.slug, "results")}>{a.eventName}</a></div></div></li>)}</ul>}
              </Section>
              <Section title="Events">
                {d.history.length === 0 ? <p className="muted">No public event history.</p> : <ul className="plain">{d.history.map((h) => <li key={h.eventId} className="row between"><span><a href={href("e", h.slug)}>{h.name}</a>{h.teamName && <span className="muted"> · {h.teamName}</span>}</span><span className="small"><EventStatusBadge status={h.status as EventStatus} /> {fmtDate(h.startsAt)}</span></li>)}</ul>}
              </Section>
            </aside>
          </div>
        </>
      )}
    </Q>
  );
}
