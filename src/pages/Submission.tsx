import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryState } from "@feltdb/feltkit/react";
import { Alert, Button, ConfirmAction, DataTable, EmptyState, PageHeader, Select, StatusIndicator, TextField } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { BlobDownload, BlobImage, Countdown, MAX_UPLOAD, Q, Section, ago, fileToBase64, fmtDateTime, fmtSize, go, href, humanize, splitList, useRun, useToast } from "../lib";
import { ProjectDialog } from "./Event";

/** Every team the caller is on, with where its submission stands. */
export function MySubmissions() {
  const state = useQueryState(api.teams.mine, {});
  return (
    <>
      <PageHeader eyebrow="Submissions" title="Your projects" description="One project per team. Drafts save as you type; a submission is a fixed, timestamped version the judges see." />
      <Q state={state} what="your projects">
        {(d) => d.teams.length === 0 ? <EmptyState title="No projects yet" body="Join or create a team in an event to start a project." action={<Button label="Discover events" onClick={() => go("#/discover")} />} /> : (
          <DataTable
            label="Your projects"
            columns={[{ id: "event", header: "Event" }, { id: "team", header: "Team" }, { id: "status", header: "Submission" }, { id: "due", header: "Due" }]}
            rows={d.teams.map((t) => ({
              key: t.id, onSelect: () => go(href("submit", t.id)),
              cells: { event: t.event.name, team: t.name, status: <StatusIndicator tone={t.submissionStatus === "submitted" ? "positive" : t.submissionStatus === "revision_requested" ? "attention" : "progress"} label={t.submissionStatus === "none" ? "Not started" : humanize(t.submissionStatus)} />, due: fmtDateTime(t.event.submissionDeadline) },
            }))}
          />
        )}
      </Q>
    </>
  );
}

export function SubmissionEditor({ teamId }: { teamId: string }) {
  const state = useQueryState(api.submissions.workspace, { teamId });
  return <Q state={state} what="the project">{(w) => <Editor w={w} />}</Q>;
}

type Workspace = NonNullable<ReturnType<typeof useQuery<typeof api.submissions.workspace>>>;
type Form = { name: string; tagline: string; description: string; problem: string; solution: string; innovation: string; technologies: string; challengeId: string; repositoryUrl: string; demoUrl: string; videoUrl: string };

const fromProject = (p: Workspace["project"], fallbackChallenge: string | null): Form => ({
  name: p?.name ?? "", tagline: p?.tagline ?? "", description: p?.description ?? "", problem: p?.problem ?? "", solution: p?.solution ?? "", innovation: p?.innovation ?? "",
  technologies: (p?.technologies ?? []).join(", "), challengeId: p?.challengeId ?? fallbackChallenge ?? "", repositoryUrl: p?.repositoryUrl ?? "", demoUrl: p?.demoUrl ?? "", videoUrl: p?.videoUrl ?? "",
});

function Editor({ w }: { w: Workspace }) {
  const teamId = w.team.id;
  const saveDraft = useMutation(api.submissions.saveDraft);
  const checkpoint = useMutation(api.submissions.checkpoint);
  const submit = useMutation(api.submissions.submit);
  const addArtifact = useMutation(api.submissions.addArtifact);
  const removeArtifact = useMutation(api.submissions.removeArtifact);
  const setVisibility = useMutation(api.submissions.setVisibility);
  const { run, busy } = useRun();
  const toast = useToast();
  const [form, setForm] = useState<Form>(() => fromProject(w.project, w.team.challengeId));
  const formRef = useRef(form);
  const pending = useRef(new Set<keyof Form>());
  const saving = useRef(false);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error" | "idle">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [kind, setKind] = useState("screenshot");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closed = w.editClosed;

  // A teammate's saves arrive live; take them when this person has nothing unsaved.
  const remoteAt = w.project?.updatedAt ?? 0;
  useEffect(() => {
    if (pending.current.size === 0 && !saving.current) {
      formRef.current = fromProject(w.project, w.team.challengeId);
      setForm(formRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteAt]);

  /** Send the fields changed since the last save (autosave): only what this person edited, so teammates' edits survive. */
  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    if (pending.current.size === 0 || saving.current) return;
    const fields = pending.current;
    pending.current = new Set();
    const values = formRef.current;
    const patch: Record<string, unknown> = {};
    for (const f of fields) patch[f] = f === "technologies" ? splitList(values.technologies) : values[f];
    saving.current = true;
    setSaveState("saving");
    let ok = false;
    try {
      await saveDraft({ teamId, ...patch });
      setSaveState("saved");
      setSaveError(null);
      ok = true;
    } catch (e) {
      for (const f of fields) pending.current.add(f);
      setSaveState("error");
      setSaveError((e as Error).message);
    } finally {
      saving.current = false;
    }
    // Edits typed while this save was in flight go next; after a refusal, wait for the next keystroke.
    if (ok && pending.current.size) timer.current = setTimeout(() => void flush(), 900);
  };

  const set = (k: keyof Form) => (v: string) => {
    formRef.current = { ...formRef.current, [k]: v };
    setForm(formRef.current);
    pending.current.add(k);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 900);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const saveNow = flush;

  const upload = async (file: File) => {
    if (file.size > MAX_UPLOAD) return void toast({ tone: "critical", text: `${file.name} is larger than 1 MB. Link to large files (video, repository) instead.` });
    await run(async () => addArtifact({ teamId, kind: kind as "screenshot", name: file.name, contentType: file.type || "application/octet-stream", dataBase64: await fileToBase64(file) }), `${file.name} added.`);
  };

  const sub = w.submission;
  const missing = (["name", "tagline", "description"] as const).filter((k) => !form[k].trim());
  const tooSmall = w.team.members.length < w.event.minTeamSize;
  return (
    <>
      <PageHeader
        eyebrow={<a href={href("e", w.event.slug)}>{w.event.name}</a>}
        title={form.name || "Untitled project"}
        description={`Team ${w.team.name}`}
        status={sub ? <StatusIndicator tone={sub.status === "submitted" ? "positive" : sub.status === "revision_requested" ? "attention" : "progress"} label={sub.status === "submitted" ? `Submitted · version ${sub.versionCount}` : humanize(sub.status)} /> : <StatusIndicator tone="neutral" label="Not started" />}
        actions={
          <div className="row wrap">
            <span className={`save-state ${saveState}`} aria-live="polite">{saveState === "saving" ? "Saving…" : saveState === "saved" ? `Saved${w.project ? ` · ${ago(w.project.updatedAt)}` : ""}` : saveState === "error" ? "Not saved" : w.project ? `Last edit by ${w.project.updatedByName} ${ago(w.project.updatedAt)}` : ""}</span>
            <Button variant="secondary" label="Save checkpoint" disabled={Boolean(closed)} onClick={() => void saveNow().then(() => run(() => checkpoint({ teamId }), "Checkpoint saved. It is not a submission."))} />
            <Button variant="primary" label={sub?.finalVersionId ? "Submit an update" : "Submit project"} disabled={Boolean(w.submitClosed) || missing.length > 0 || tooSmall} onClick={() => void saveNow().then(() => setConfirming(true))} />
          </div>
        }
      />
      {sub?.status === "revision_requested" && <Alert tone="attention" title="The organizers asked for a revision">{sub.revisionNote} — due {fmtDateTime(sub.revisionDeadline)}.</Alert>}
      {saveError && <Alert tone="critical" title="Your last change was not saved">{saveError}</Alert>}
      {closed && <Alert tone="info">{closed} The project is read-only.</Alert>}
      {!closed && (
        <div className="row wrap deadline-bar">
          <Countdown to={sub?.status === "revision_requested" && sub.revisionDeadline ? sub.revisionDeadline : w.event.submissionDeadline} label="Submissions close" />
          <div className="muted small">
            {missing.length > 0 && <div>To submit, fill in: {missing.join(", ")}.</div>}
            {tooSmall && <div>Your team needs at least {w.event.minTeamSize} members to submit.</div>}
            <div>Drafts save automatically and only your team sees them. Each submission is kept as a fixed version.</div>
          </div>
        </div>
      )}
      <div className="two-col wide-left">
        <fieldset className="stack-lg editor" disabled={Boolean(closed)}>
          <Section title="The basics">
            <TextField label="Project name" value={form.name} onChange={set("name")} required maxlength={120} />
            <TextField label="Tagline" value={form.tagline} onChange={set("tagline")} required maxlength={200} hint="One sentence: what it is and who it is for." />
            <Select label="Challenge" value={form.challengeId} onChange={set("challengeId")} options={[{ value: "", label: "No challenge" }, ...w.challenges.map((c) => ({ value: c.id, label: c.title }))]} />
            <TextField label="Description" value={form.description} onChange={set("description")} multiline rows={6} required />
          </Section>
          <Section title="The story">
            <TextField label="The problem" value={form.problem} onChange={set("problem")} multiline rows={3} />
            <TextField label="Your solution" value={form.solution} onChange={set("solution")} multiline rows={3} />
            <TextField label="What is new about it" value={form.innovation} onChange={set("innovation")} multiline rows={3} />
            <TextField label="Technologies" value={form.technologies} onChange={set("technologies")} hint="Separate with commas." />
          </Section>
          <Section title="Links">
            <TextField label="Live demo" type="url" value={form.demoUrl} onChange={set("demoUrl")} placeholder="https://" />
            <TextField label="Source repository" type="url" value={form.repositoryUrl} onChange={set("repositoryUrl")} placeholder="https://" />
            <TextField label="Video walkthrough" type="url" value={form.videoUrl} onChange={set("videoUrl")} placeholder="https://" />
          </Section>
        </fieldset>
        <aside className="stack-lg">
          <Section title={`Files (${w.artifacts.length})`}>
            {w.artifacts.length > 0 && (
              <ul className="artifacts">
                {w.artifacts.map((a) => (
                  <li key={a.id}>
                    {(a.kind === "screenshot" || a.kind === "image") && <BlobImage blobId={a.blobId} alt={a.name} className="artifact-thumb" />}
                    <div><BlobDownload blobId={a.blobId} name={a.name} /><div className="muted small">{humanize(a.kind)} · {fmtSize(a.size)}</div></div>
                    {!closed && <Button size="sm" variant="ghost" label="Remove" onClick={() => void run(() => removeArtifact({ artifactId: a.id }))} />}
                  </li>
                ))}
              </ul>
            )}
            {!closed && (
              <div className="stack">
                <Select label="Kind of file" value={kind} onChange={setKind} options={["screenshot", "image", "document", "deck", "source", "other"].map((k) => ({ value: k, label: humanize(k) }))} />
                <label className="file-input">Add a file (up to 1 MB) <input type="file" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} /></label>
              </div>
            )}
          </Section>
          {sub && (
            <Section title="Visibility">
              <Select label="After the event" value={sub.visibility} onChange={(v) => void run(() => setVisibility({ teamId, visibility: v as "public" | "private" }), "Visibility saved.")} options={[{ value: "public", label: "Show in the public showcase" }, { value: "private", label: "Private: team, organizers and judges only" }]} />
            </Section>
          )}
          <Section title="History">
            {w.versions.length === 0 ? <p className="muted">No versions yet.</p> : (
              <ol className="versions">
                {w.versions.map((v) => (
                  <li key={v.id} className={v.final ? "final" : ""}>
                    <button type="button" className="linklike" onClick={() => setViewing(v.id)}>Version {v.number}</button>
                    <span className="chip">{v.kind === "final" ? "Submission" : "Checkpoint"}</span>{v.final && <span className="chip accent">Judged</span>}
                    <div className="muted small">{v.createdBy} · {fmtDateTime(v.createdAt)} · {v.artifacts} files · <span className="mono">{v.digest.slice(0, 10)}</span></div>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </aside>
      </div>
      {viewing && <ProjectDialog versionId={viewing} onClose={() => setViewing(null)} />}
      <ConfirmAction
        open={confirming}
        title={sub?.finalVersionId ? "Submit an update?" : "Submit your project?"}
        description="The judges see exactly what you submit now: the text, links and files, as one fixed version."
        consequences={[
          "A new version is recorded with a timestamp and checksum; earlier versions stay as they were.",
          "You can submit again until the deadline; the latest submission is the one judged.",
          "Every teammate gets a confirmation in their notifications.",
        ]}
        confirmLabel="Submit"
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void run(() => submit({ teamId }), "Submitted. Your team got a confirmation.").then(() => setConfirming(false))}
      />
    </>
  );
}
