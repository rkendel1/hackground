import { useState } from "react";
import { useMutation, useQuery, useQueryState } from "@feltdb/feltkit/react";
import { ActivityTimeline, Alert, AreaChart, BarChart, Button, Checkbox, ConfirmAction, DataTable, Dialog, DonutChart, EmptyState, Select, StatusIndicator, TextField } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { MAX_UPLOAD, Q, Section, fileToBase64, fmtDateTime, fmtSize, fromLocalInput, humanize, toLocalInput, useRun, useToast, ago } from "../lib";
import { ProjectDialog } from "./Event";
import { AWARD_KINDS, CHALLENGE_TYPES } from "../../shared/catalog";

type Manage = NonNullable<ReturnType<typeof useQuery<typeof api.events.manage>>>;

// ---------------------------------------------------------------- registrations

export function Registrations({ eventId, organizer }: { eventId: string; organizer: boolean }) {
  const [status, setStatus] = useState("");
  const state = useQueryState(api.registration.list, { eventId, ...(status ? { status: status as "pending" } : {}) });
  const decide = useMutation(api.registration.decide);
  const { run } = useRun();
  return (
    <div className="stack">
      <Select label="Show" value={status} onChange={setStatus} options={[{ value: "", label: "Everyone" }, ...["pending", "approved", "waitlisted", "rejected", "withdrawn"].map((s) => ({ value: s, label: humanize(s) }))]} />
      <Q state={state} what="registrations">
        {(list) => list.length === 0 ? <EmptyState variant={status ? "no-match" : "empty"} title="No registrations" /> : (
          <DataTable
            label="Registrations"
            columns={[{ id: "who", header: "Person" }, { id: "status", header: "Status" }, { id: "answers", header: "Answers" }, { id: "when", header: "Registered" }, { id: "act", header: "" }]}
            rows={list.map((r) => ({
              key: r.id,
              cells: {
                who: <span><a href={`#/u/${encodeURIComponent(r.userId)}`}><strong>{r.name}</strong></a><div className="muted small">{[r.experience && humanize(r.experience), r.country, r.skills.slice(0, 3).join(", "), r.teamId ? "in a team" : ""].filter(Boolean).join(" · ")}</div></span>,
                status: <StatusIndicator tone={r.status === "approved" ? "positive" : r.status === "pending" ? "progress" : r.status === "waitlisted" ? "attention" : "neutral"} label={humanize(r.status)} detail={r.via === "invite_code" ? "code" : undefined} />,
                answers: r.answers.length ? <details><summary>{r.answers.length}</summary>{r.answers.map((a) => <p key={a.questionId} className="small"><strong>{a.label}</strong>: {a.answer}</p>)}</details> : "—",
                when: fmtDateTime(r.createdAt),
                act: organizer && ["pending", "waitlisted"].includes(r.status) ? (
                  <div className="row">
                    <Button size="sm" label="Approve" onClick={() => void run(() => decide({ registrationId: r.id, decision: "approved" }))} />
                    {r.status === "pending" && <Button size="sm" variant="ghost" label="Waitlist" onClick={() => void run(() => decide({ registrationId: r.id, decision: "waitlisted" }))} />}
                    <Button size="sm" variant="ghost" label="Decline" onClick={() => void run(() => decide({ registrationId: r.id, decision: "rejected" }))} />
                  </div>
                ) : null,
              },
            }))}
          />
        )}
      </Q>
    </div>
  );
}

// ---------------------------------------------------------------- program: tracks, milestones, challenges


export function Program({ d }: { d: Manage }) {
  const eventId = d.event.id;
  const ev = useQuery(api.events.get, { slug: d.event.slug });
  const challenges = useQueryState(api.challenges.list, { eventId });
  const m = {
    saveTrack: useMutation(api.events.saveTrack), removeTrack: useMutation(api.events.removeTrack), addMilestone: useMutation(api.events.addMilestone),
    removeMilestone: useMutation(api.events.removeMilestone), setStatus: useMutation(api.challenges.setStatus), removeDocument: useMutation(api.challenges.removeDocument),
    addDocument: useMutation(api.challenges.addDocument),
  };
  const { run } = useRun();
  const toast = useToast();
  const [track, setTrack] = useState({ name: "", description: "" });
  const [ms, setMs] = useState({ title: "", at: "", description: "" });
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const editable = d.organizer;
  return (
    <div className="stack-lg">
      <Section title="Challenges" actions={editable && <Button label="New challenge" onClick={() => setEditing("new")} />}>
        <Q state={challenges} what="challenges">
          {(list) => list.length === 0 ? <EmptyState title="No challenges" body="Challenges tell teams what to build. Publish them when you are ready, or schedule them for kick-off." /> : (
            <div className="stack">
              {list.map((c) => (
                <div key={c.id} className="card">
                  <div className="row between wrap">
                    <div><strong>{c.title}</strong> <span className="chip">{humanize(c.type)}</span> <StatusIndicator tone={c.visibleNow ? "positive" : c.status === "published" ? "progress" : "neutral"} label={c.visibleNow ? "Published" : c.status === "published" ? `Publishes ${fmtDateTime(c.publishAt)}` : "Draft"} /><div className="muted small">{c.summary}</div><div className="small">{c.teams} teams · {c.bookmarks} saved{c.trackName ? ` · ${c.trackName}` : ""}</div></div>
                    {editable && (
                      <div className="row wrap">
                        <Button size="sm" variant="secondary" label="Edit" onClick={() => setEditing(c.id)} />
                        {c.status === "draft" ? <Button size="sm" label="Publish now" onClick={() => void run(() => m.setStatus({ challengeId: c.id, status: "published" }), "Published.")} /> : <Button size="sm" variant="ghost" label="Unpublish" onClick={() => void run(() => m.setStatus({ challengeId: c.id, status: "draft" }))} />}
                        <label className="file-input sm">Attach <input type="file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; if (f.size > MAX_UPLOAD) return void toast({ tone: "critical", text: "Files can be at most 1 MB." }); void run(async () => m.addDocument({ challengeId: c.id, name: f.name, contentType: f.type || "application/octet-stream", dataBase64: await fileToBase64(f) }), "Document attached."); }} /></label>
                      </div>
                    )}
                  </div>
                  {c.documents.length > 0 && <ul className="plain small">{c.documents.map((doc) => <li key={doc.id}>{doc.name} <span className="muted">{fmtSize(doc.size)}</span> {editable && <button type="button" className="linklike" onClick={() => void run(() => m.removeDocument({ documentId: doc.id }))}>remove</button>}</li>)}</ul>}
                </div>
              ))}
            </div>
          )}
        </Q>
      </Section>
      {editing && <ChallengeEditor eventId={eventId} tracks={ev?.tracks ?? []} challenge={editing === "new" ? null : challenges.data?.find((c) => c.id === editing) ?? null} onClose={() => setEditing(null)} />}
      <div className="two-col">
        <Section title="Tracks">
          <ul className="plain">{(ev?.tracks ?? []).map((t) => <li key={t.id} className="row between"><span><strong>{t.name}</strong> <span className="muted small">{t.description}</span></span>{editable && <Button size="sm" variant="ghost" label="Remove" onClick={() => void run(() => m.removeTrack({ trackId: t.id }))} />}</li>)}</ul>
          {editable && <div className="stack"><TextField label="Track name" value={track.name} onChange={(v) => setTrack({ ...track, name: v })} /><TextField label="Description" value={track.description} onChange={(v) => setTrack({ ...track, description: v })} /><Button size="sm" label="Add track" onClick={() => void run(() => m.saveTrack({ eventId, name: track.name, ...(track.description ? { description: track.description } : {}) }), "Track added.").then((r) => r !== undefined && setTrack({ name: "", description: "" }))} /></div>}
        </Section>
        <Section title="Milestones">
          <ul className="plain">{(ev?.milestones ?? []).map((x) => <li key={x.id} className="row between"><span><strong>{x.title}</strong> <span className="muted small">{fmtDateTime(x.at)}</span></span>{editable && <Button size="sm" variant="ghost" label="Remove" onClick={() => void run(() => m.removeMilestone({ milestoneId: x.id }))} />}</li>)}</ul>
          {editable && <div className="stack"><TextField label="Milestone" value={ms.title} onChange={(v) => setMs({ ...ms, title: v })} /><TextField label="When" type="datetime-local" value={ms.at} onChange={(v) => setMs({ ...ms, at: v })} /><Button size="sm" label="Add milestone" onClick={() => void run(() => m.addMilestone({ eventId, title: ms.title, at: fromLocalInput(ms.at) ?? 0, ...(ms.description ? { description: ms.description } : {}) }), "Milestone added.").then((r) => r !== undefined && setMs({ title: "", at: "", description: "" }))} /></div>}
        </Section>
      </div>
    </div>
  );
}

type ChallengeRow = NonNullable<ReturnType<typeof useQuery<typeof api.challenges.list>>>[number];

function ChallengeEditor({ eventId, tracks, challenge, onClose }: { eventId: string; tracks: Array<{ id: string; name: string }>; challenge: ChallengeRow | null; onClose: () => void }) {
  const save = useMutation(api.challenges.save);
  const setStatus = useMutation(api.challenges.setStatus);
  const { run, busy } = useRun();
  const c = challenge;
  const [f, setF] = useState({
    title: c?.title ?? "", summary: c?.summary ?? "", type: c?.type ?? "technical", trackId: c?.trackId ?? "", background: c?.background ?? "", targetAudience: c?.targetAudience ?? "",
    desiredOutcomes: c?.desiredOutcomes ?? "", technicalRequirements: c?.technicalRequirements ?? "", constraints: c?.constraints ?? "", evaluationCriteria: c?.evaluationCriteria ?? "",
    eligibility: c?.eligibility ?? "", prize: c?.prize ?? "", sponsor: c?.sponsor ?? "", resources: (c?.resources ?? []).map((r) => `${r.label} | ${r.url}`).join("\n"), publishAt: toLocalInput(c?.publishAt),
  });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const submit = async () => {
    const opt = (k: keyof typeof f) => (f[k] ? { [k]: f[k] } : {});
    const id = await run(() => save({
      eventId, ...(c ? { challengeId: c.id } : {}), title: f.title, summary: f.summary, type: f.type as "technical",
      ...opt("trackId"), ...opt("background"), ...opt("targetAudience"), ...opt("desiredOutcomes"), ...opt("technicalRequirements"), ...opt("constraints"), ...opt("evaluationCriteria"), ...opt("eligibility"), ...opt("prize"), ...opt("sponsor"),
      resources: f.resources.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [label, url] = l.split("|").map((x) => x.trim()); return { label: label!, url: url ?? "" }; }),
    }), "Challenge saved.");
    if (id === undefined) return;
    const when = fromLocalInput(f.publishAt);
    if (when) await run(() => setStatus({ challengeId: typeof id === "string" ? id : c!.id, status: "published", publishAt: when }), `Scheduled for ${fmtDateTime(when)}.`);
    onClose();
  };
  return (
    <Dialog open title={c ? `Edit ${c.title}` : "New challenge"} onClose={onClose} actions={<><Button variant="ghost" label="Cancel" onClick={onClose} /><Button label="Save" busy={busy} onClick={() => void submit()} /></>}>
      <div className="stack">
        <TextField label="Title" value={f.title} onChange={set("title")} required />
        <TextField label="Summary" value={f.summary} onChange={set("summary")} multiline rows={2} required />
        <div className="grid-2">
          <Select label="Type" value={f.type} onChange={set("type")} options={CHALLENGE_TYPES.map((t) => ({ value: t, label: humanize(t) }))} />
          <Select label="Track" value={f.trackId} onChange={set("trackId")} options={[{ value: "", label: "No track" }, ...tracks.map((t) => ({ value: t.id, label: t.name }))]} />
          <TextField label="Sponsor" value={f.sponsor} onChange={set("sponsor")} />
          <TextField label="Prize" value={f.prize} onChange={set("prize")} />
        </div>
        {(["background", "targetAudience", "desiredOutcomes", "technicalRequirements", "constraints", "evaluationCriteria", "eligibility"] as const).map((k) => <TextField key={k} label={humanize(k.replace(/([A-Z])/g, " $1").toLowerCase())} value={f[k]} onChange={set(k)} multiline rows={2} />)}
        <TextField label="Resources" value={f.resources} onChange={set("resources")} multiline rows={2} hint="One per line: Label | https://…" />
        <TextField label="Publish automatically at" type="datetime-local" value={f.publishAt} onChange={set("publishAt")} hint="Optional. Empty keeps the current publication state." />
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- submissions

export function SubmissionsAdmin({ d }: { d: Manage }) {
  const state = useQueryState(api.submissions.forEvent, { eventId: d.event.id });
  const requestRevision = useMutation(api.submissions.requestRevision);
  const { run, busy } = useRun();
  const [view, setView] = useState<string | null>(null);
  const [revise, setRevise] = useState<{ id: string; name: string } | null>(null);
  const [note, setNote] = useState("");
  const [due, setDue] = useState(toLocalInput(Date.now() + 86_400_000));
  return (
    <>
      {!d.event.allowRevisions && <Alert tone="info">Revision requests are off for this event (Settings → Judging and results).</Alert>}
      <Q state={state} what="submissions">
        {(list) => list.length === 0 ? <EmptyState title="No projects yet" /> : (
          <DataTable
            label="Submissions"
            columns={[{ id: "team", header: "Team" }, { id: "project", header: "Project" }, { id: "status", header: "Status" }, { id: "at", header: "Last submitted" }, { id: "act", header: "" }]}
            rows={list.map((s) => ({
              key: s.id,
              cells: {
                team: s.teamName, project: s.projectName || "—",
                status: <StatusIndicator tone={s.status === "submitted" ? "positive" : s.status === "revision_requested" ? "attention" : "progress"} label={humanize(s.status)} detail={`${s.versionCount} versions`} />,
                at: s.lastSubmittedAt ? fmtDateTime(s.lastSubmittedAt) : "—",
                act: (
                  <div className="row">
                    {s.finalVersionId && <Button size="sm" variant="secondary" label="View" onClick={() => setView(s.finalVersionId)} />}
                    {d.organizer && d.event.allowRevisions && s.status === "submitted" && <Button size="sm" variant="ghost" label="Request revision" onClick={() => (setNote(""), setRevise({ id: s.id, name: s.projectName }))} />}
                  </div>
                ),
              },
            }))}
          />
        )}
      </Q>
      {view && <ProjectDialog versionId={view} onClose={() => setView(null)} />}
      {revise && (
        <Dialog open title={`Request a revision of ${revise.name}`} onClose={() => setRevise(null)} actions={<><Button variant="ghost" label="Cancel" onClick={() => setRevise(null)} /><Button label="Send request" busy={busy} onClick={() => void run(() => requestRevision({ submissionId: revise.id, note, deadline: fromLocalInput(due)! }), "The team was notified.").then((r) => r !== undefined && setRevise(null))} /></>}>
          <div className="stack">
            <TextField label="What to change" value={note} onChange={setNote} multiline rows={3} required />
            <TextField label="Revision due" type="datetime-local" value={due} onChange={setDue} />
            <p className="muted small">Their submitted version stays in the record; the team can resubmit until this deadline.</p>
          </div>
        </Dialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- judging

export function JudgingAdmin({ d }: { d: Manage }) {
  const eventId = d.event.id;
  const judges = useQueryState(api.judging.listJudges, { eventId });
  const rubric = useQuery(api.judging.rubric, { eventId });
  const rounds = useQuery(api.judging.rounds, { eventId });
  const m = {
    addJudge: useMutation(api.judging.addJudge), removeJudge: useMutation(api.judging.removeJudge), createRound: useMutation(api.judging.createRound),
    setRoundStatus: useMutation(api.judging.setRoundStatus), autoAssign: useMutation(api.judging.autoAssign),
  };
  const { run } = useRun();
  const [judge, setJudge] = useState({ userId: "", panel: "" });
  const [round, setRound] = useState({ name: "Main round", min: "2" });
  // The server refuses setup changes once results are finalized; the UI follows it rather than offering dead buttons.
  const settled = Boolean(d.event.resultsFinalizedAt);
  return (
    <div className="stack-lg">
      <div className="two-col">
        <Section title="Judges">
          <Q state={judges} what="judges">
            {(list) => list.length === 0 ? <p className="muted">No judges yet.</p> : (
              <ul className="member-list">{list.map((j) => <li key={j.id}><div><strong>{j.name}</strong> <span className="muted small">{j.userId}{j.panel ? ` · ${j.panel}` : ""}</span><div className="small">{j.submitted}/{j.assigned} evaluated{j.conflicts ? ` · ${j.conflicts} conflicts` : ""}</div></div>{!settled && <Button size="sm" variant="ghost" label="Remove" onClick={() => void run(() => m.removeJudge({ judgeId: j.id }))} />}</li>)}</ul>
            )}
          </Q>
          {!settled && <div className="stack">
            <TextField label="User id" value={judge.userId} onChange={(v) => setJudge({ ...judge, userId: v })} hint="Registered participants cannot judge." />
            <TextField label="Panel" value={judge.panel} onChange={(v) => setJudge({ ...judge, panel: v })} />
            <Button size="sm" label="Add judge" onClick={() => void run(() => m.addJudge({ eventId, userId: judge.userId.trim(), trackIds: [], ...(judge.panel ? { panel: judge.panel } : {}) }), "Judge added and notified.").then((r) => r !== undefined && setJudge({ userId: "", panel: "" }))} />
          </div>}
        </Section>
        <RubricEditor eventId={eventId} rubric={rubric ?? null} />
      </div>
      <Section title="Rounds">
        {(rounds ?? []).map((r) => (
          <div key={r.id} className="card stack">
            <div className="row between wrap">
              <div><strong>{r.name}</strong> <StatusIndicator tone={r.status === "open" ? "progress" : r.status === "closed" ? "positive" : "neutral"} label={humanize(r.status)} /> <span className="muted small">at least {r.minJudgesPerSubmission} judges per project</span></div>
              {!settled && r.status !== "closed" && <div className="row wrap">
                <Button size="sm" variant="secondary" label="Assign automatically" onClick={() => void run(() => m.autoAssign({ roundId: r.id }), "Assigned by load, respecting conflicts.")} />
                {r.status !== "open" && <Button size="sm" label="Open round" onClick={() => void run(() => m.setRoundStatus({ roundId: r.id, status: "open" }), "Round open: judges can score.")} />}
                {r.status === "open" && <Button size="sm" label="Close round" onClick={() => void run(() => m.setRoundStatus({ roundId: r.id, status: "closed" }), "Round closed.")} />}
              </div>}
              {!settled && r.status === "closed" && d.event.status === "judging" && <Button size="sm" label="Reopen round" onClick={() => void run(() => m.setRoundStatus({ roundId: r.id, status: "open" }), "Round reopened.")} />}
            </div>
            <RoundProgress eventId={eventId} roundId={r.id} judges={judges.data ?? []} settled={settled} />
          </div>
        ))}
        {settled ? <p className="muted small">Results are finalized, so judges, rounds and assignments are fixed. Corrections need the results reopened first.</p> : <><div className="row wrap">
          <TextField label="Round name" value={round.name} onChange={(v) => setRound({ ...round, name: v })} />
          <TextField label="Judges per project" type="number" min={1} max={20} value={round.min} onChange={(v) => setRound({ ...round, min: v })} />
          <Button variant="primary" label="Create round" onClick={() => void run(() => m.createRound({ eventId, name: round.name, minJudgesPerSubmission: Number(round.min) || 1 }), "Round created.")} />
        </div>
        {d.event.status !== "judging" && <p className="muted small">Rounds open once the event is in Judging.</p>}</>}
      </Section>
    </div>
  );
}

type Rubric = NonNullable<ReturnType<typeof useQuery<typeof api.judging.rubric>>>;

function RubricEditor({ eventId, rubric }: { eventId: string; rubric: Rubric | null }) {
  const save = useMutation(api.judging.saveRubric);
  const { run, busy } = useRun();
  const [name, setName] = useState(rubric?.name ?? "Judging criteria");
  const [rows, setRows] = useState(() => (rubric?.criteria ?? [{ id: "", name: "Impact", description: "", weight: 40, min: 0, max: 10, required: true }, { id: "", name: "Execution", description: "", weight: 40, min: 0, max: 10, required: true }, { id: "", name: "Presentation", description: "", weight: 20, min: 0, max: 10, required: true }]).map((c) => ({ id: c.id, name: c.name, description: c.description ?? "", weight: String(c.weight), min: String(c.min), max: String(c.max), required: c.required })));
  const locked = Boolean(rubric?.lockedAt);
  const totalWeight = rows.reduce((a, r) => a + (Number(r.weight) || 0), 0);
  const upd = (i: number, k: string, v: string | boolean) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <Section title="Rubric">
      {locked && <Alert tone="info">Locked: evaluations already use it, so it cannot change.</Alert>}
      <TextField label="Name" value={name} onChange={setName} readOnly={locked} />
      <div className="rubric-rows">
        {rows.map((r, i) => (
          <div key={i} className="rubric-row">
            <TextField label="Criterion" value={r.name} onChange={(v) => upd(i, "name", v)} readOnly={locked} />
            <TextField label="Weight" type="number" value={r.weight} onChange={(v) => upd(i, "weight", v)} readOnly={locked} />
            <TextField label="Min" type="number" value={r.min} onChange={(v) => upd(i, "min", v)} readOnly={locked} />
            <TextField label="Max" type="number" value={r.max} onChange={(v) => upd(i, "max", v)} readOnly={locked} />
            <Checkbox label="Required" checked={r.required} disabled={locked} onChange={(v) => upd(i, "required", v)} />
            {!locked && <Button size="sm" variant="ghost" label="Remove" onClick={() => setRows(rows.filter((_, j) => j !== i))} />}
          </div>
        ))}
      </div>
      <p className="muted small">Weights total {totalWeight}; each score is scaled to its range, then weighted, giving a total out of 100.</p>
      {!locked && (
        <div className="row">
          <Button size="sm" variant="secondary" label="Add criterion" onClick={() => setRows([...rows, { id: "", name: "", description: "", weight: "10", min: "0", max: "10", required: true }])} />
          <Button size="sm" variant="primary" label="Save rubric" busy={busy} onClick={() => void run(() => save({ eventId, name, criteria: rows.map((r) => ({ ...(r.id ? { id: r.id } : {}), name: r.name, ...(r.description ? { description: r.description } : {}), weight: Number(r.weight), min: Number(r.min), max: Number(r.max), required: r.required })) }), "Rubric saved.")} />
        </div>
      )}
    </Section>
  );
}

function RoundProgress({ eventId, roundId, judges, settled }: { eventId: string; roundId: string; judges: Array<{ id: string; name: string }>; settled: boolean }) {
  const state = useQueryState(api.judging.progress, { eventId, roundId });
  const m = { assign: useMutation(api.judging.assign), unassign: useMutation(api.judging.unassign), correct: useMutation(api.judging.requestCorrection) };
  const { run, busy } = useRun();
  const [correct, setCorrect] = useState<{ id: string; who: string } | null>(null);
  const [reason, setReason] = useState("");
  return (
    <Q state={state} what="progress">
      {(p) => (
        <>
          <p className="small">{p.totals.submitted} of {p.totals.assignments} evaluations in · {p.totals.pending} pending{p.totals.conflicts ? ` · ${p.totals.conflicts} conflicts` : ""}</p>
          <DataTable
            label="Judging progress"
            columns={[{ id: "project", header: "Project" }, { id: "judges", header: "Judges" }, { id: "missing", header: "Missing", align: "end" }, ...(settled ? [] : [{ id: "add", header: "Assign" }])]}
            rows={p.rows.map((row) => ({
              key: row.submissionId,
              cells: {
                project: <span><strong>{row.projectName}</strong> <span className="muted small">{row.teamName}</span></span>,
                judges: (
                  <ul className="plain small">
                    {row.assignments.map((a) => (
                      <li key={a.id}>
                        {a.judgeName}: {a.status === "conflict" ? <span className="critical-text">conflict ({a.conflictNote})</span> : a.evaluationStatus === "submitted" ? <strong>{a.total?.toFixed(1)}</strong> : humanize(a.status)}{a.correction && " · corrected"}
                        {!settled && a.evaluationStatus === "submitted" && <> <button type="button" className="linklike" onClick={() => (setReason(""), setCorrect({ id: a.evaluationId!, who: a.judgeName }))}>request correction</button></>}
                        {!settled && a.evaluationStatus !== "submitted" && <> <button type="button" className="linklike" onClick={() => void run(() => m.unassign({ assignmentId: a.id }))}>unassign</button></>}
                      </li>
                    ))}
                  </ul>
                ),
                missing: row.missing || "",
                add: settled ? null : <select className="inline-select" value="" aria-label={`Assign a judge to ${row.projectName}`} onChange={(e) => e.target.value && void run(() => m.assign({ roundId, judgeId: e.target.value, submissionIds: [row.submissionId] }), "Assigned.")}><option value="">Add judge…</option>{judges.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select>,
              },
            }))}
          />
          {correct && (
            <Dialog open title={`Ask ${correct.who} to correct their evaluation?`} description="Their submitted evaluation stays in the record as superseded; they revise a copy." onClose={() => setCorrect(null)} actions={<><Button variant="ghost" label="Cancel" onClick={() => setCorrect(null)} /><Button label="Request correction" busy={busy} onClick={() => void run(() => m.correct({ evaluationId: correct.id, reason }), "Correction requested; the judge was notified.").then((r) => r !== undefined && setCorrect(null))} /></>}>
              <TextField label="Reason (kept in the audit trail)" value={reason} onChange={setReason} multiline rows={3} required />
            </Dialog>
          )}
          <span className="sr-only">{eventId}</span>
        </>
      )}
    </Q>
  );
}

// ---------------------------------------------------------------- results

export function ResultsAdmin({ d }: { d: Manage }) {
  const eventId = d.event.id;
  const standings = useQueryState(api.results.standings, { eventId });
  const awards = useQueryState(api.results.awardsFor, { eventId });
  const ev = useQuery(api.events.get, { slug: d.event.slug });
  const challenges = useQuery(api.challenges.list, { eventId });
  const teams = useQuery(api.submissions.forEvent, { eventId });
  const m = {
    saveAward: useMutation(api.results.saveAward), removeAward: useMutation(api.results.removeAward), setWinner: useMutation(api.results.setWinner), removeWinner: useMutation(api.results.removeWinner),
    applyRanking: useMutation(api.results.applyRanking), finalize: useMutation(api.results.finalize), reopen: useMutation(api.results.reopen), publish: useMutation(api.results.publish),
  };
  const { run, busy } = useRun();
  const [award, setAward] = useState({ title: "", kind: "place", place: "1", trackId: "", challengeId: "", prize: "", sponsor: "" });
  const [confirm, setConfirm] = useState<null | "finalize" | "publish" | "reopen">(null);
  const [reason, setReason] = useState("");
  const a = awards.data;
  const finalized = Boolean(a?.finalizedAt);
  const published = Boolean(a?.publishedAt);
  return (
    <div className="stack-lg">
      <div className="callout row wrap between">
        <div>
          <strong>{published ? "Results are published." : finalized ? "Results are finalized: ready to publish." : "Results are a draft."}</strong>
          <div className="muted small">Scores come only from submitted evaluations. Winners are chosen here by people; the ranking is a suggestion you apply.</div>
        </div>
        <div className="row wrap">
          {!finalized && <Button variant="secondary" label="Apply ranking to awards" onClick={() => void run(() => m.applyRanking({ eventId }), "Placing awards filled from the ranking.")} />}
          {!finalized && <Button variant="primary" label="Finalize results" onClick={() => setConfirm("finalize")} />}
          {finalized && !published && <Button variant="secondary" label="Reopen" onClick={() => (setReason(""), setConfirm("reopen"))} />}
          {finalized && !published && <Button variant="primary" label="Publish winners" onClick={() => setConfirm("publish")} />}
        </div>
      </div>
      <Section title="Standings">
        <Q state={standings} what="standings">
          {(s) => !s.round ? <EmptyState title="No judging round yet" /> : (
            <DataTable
              label="Standings"
              columns={[{ id: "rank", header: "#", align: "end" }, { id: "project", header: "Project" }, { id: "score", header: "Score", align: "end" }, { id: "evals", header: "Evaluations", align: "end" }, { id: "note", header: "" }]}
              rows={s.rows.map((r) => ({ key: r.submissionId, cells: { rank: r.eligible ? r.rank : "—", project: <span><strong>{r.projectName}</strong> <span className="muted small">{r.teamName}</span></span>, score: r.score.toFixed(2), evals: r.evaluations, note: !r.eligible ? <span className="muted small">{r.ineligibleReason}</span> : r.tiedWith?.length ? <span className="chip warn">Tied: decide</span> : null } }))}
            />
          )}
        </Q>
      </Section>
      <Section title="Awards and winners">
        <Q state={awards} what="awards">
          {(x) => (
            <div className="stack">
              {x.awards.map((aw) => (
                <div key={aw.id} className="card">
                  <div className="row between wrap">
                    <div><strong>{aw.title}</strong> <span className="chip">{aw.kind === "place" ? `Place ${aw.place}` : humanize(aw.kind)}</span>{aw.prize && <span className="muted small"> · {aw.prize}</span>}</div>
                    {!finalized && <Button size="sm" variant="ghost" label="Remove award" onClick={() => void run(() => m.removeAward({ awardId: aw.id }))} />}
                  </div>
                  <ul className="plain">{aw.winners.map((w) => <li key={w.id} className="row between"><span>🏆 <strong>{w.projectName}</strong> · {w.teamName} <span className="muted small">({w.basis === "ranking" ? `from ranking, score ${w.score?.toFixed(2)}` : "chosen by organizer"})</span></span>{!finalized && <button type="button" className="linklike" onClick={() => void run(() => m.removeWinner({ winnerId: w.id }))}>remove</button>}</li>)}</ul>
                  {!finalized && (
                    <select className="inline-select" value="" aria-label={`Choose a winner for ${aw.title}`} onChange={(e) => e.target.value && void run(() => m.setWinner({ awardId: aw.id, teamId: e.target.value }), "Winner set.")}>
                      <option value="">Choose a winner…</option>
                      {(teams ?? []).filter((t) => t.finalVersionId).map((t) => <option key={t.teamId} value={t.teamId}>{t.projectName} · {t.teamName}</option>)}
                    </select>
                  )}
                </div>
              ))}
              {!finalized && (
                <div className="card stack">
                  <h3>New award</h3>
                  <div className="grid-3">
                    <TextField label="Title" value={award.title} onChange={(v) => setAward({ ...award, title: v })} />
                    <Select label="Kind" value={award.kind} onChange={(v) => setAward({ ...award, kind: v })} options={AWARD_KINDS.map((k) => ({ value: k, label: humanize(k) }))} />
                    {award.kind === "place" && <TextField label="Place" type="number" min={1} max={10} value={award.place} onChange={(v) => setAward({ ...award, place: v })} />}
                    {award.kind === "track" && <Select label="Track" value={award.trackId} onChange={(v) => setAward({ ...award, trackId: v })} options={[{ value: "", label: "Choose…" }, ...(ev?.tracks ?? []).map((t) => ({ value: t.id, label: t.name }))]} />}
                    {award.kind === "challenge" && <Select label="Challenge" value={award.challengeId} onChange={(v) => setAward({ ...award, challengeId: v })} options={[{ value: "", label: "Choose…" }, ...(challenges ?? []).map((c) => ({ value: c.id, label: c.title }))]} />}
                    <TextField label="Prize" value={award.prize} onChange={(v) => setAward({ ...award, prize: v })} />
                    <TextField label="Sponsor" value={award.sponsor} onChange={(v) => setAward({ ...award, sponsor: v })} />
                  </div>
                  <div><Button variant="primary" label="Add award" onClick={() => void run(() => m.saveAward({ eventId, title: award.title, kind: award.kind as "place", ...(award.kind === "place" ? { place: Number(award.place) } : {}), ...(award.trackId && award.kind === "track" ? { trackId: award.trackId } : {}), ...(award.challengeId && award.kind === "challenge" ? { challengeId: award.challengeId } : {}), ...(award.prize ? { prize: award.prize } : {}), ...(award.sponsor ? { sponsor: award.sponsor } : {}) }), "Award added.").then((r) => r !== undefined && setAward({ ...award, title: "", prize: "", sponsor: "" }))} /></div>
                </div>
              )}
            </div>
          )}
        </Q>
      </Section>
      <ConfirmAction
        open={confirm === "finalize"}
        title="Finalize the results?"
        consequences={["Winners and scores are frozen and fingerprinted in the audit trail.", "Judges can no longer change evaluations.", "You can reopen before publishing, with a recorded reason."]}
        confirmLabel="Finalize" busy={busy} onCancel={() => setConfirm(null)}
        onConfirm={() => void run(() => m.finalize({ eventId }), "Results finalized.").then(() => setConfirm(null))}
      />
      <ConfirmAction
        open={confirm === "publish"}
        title="Publish the winners?"
        consequences={["Winners appear on the event page and in the Winners Circle, permanently.", "Participants and judges are notified in the app.", "Teams can read their judges' feedback."]}
        confirmLabel="Publish winners" requireText={d.event.slug} requireTextLabel={`Type ${d.event.slug} to confirm`} typed={reason} onTypedChange={setReason} busy={busy} onCancel={() => setConfirm(null)}
        onConfirm={() => void run(() => m.publish({ eventId }), "Winners published.").then(() => setConfirm(null))}
      />
      {confirm === "reopen" && (
        <Dialog open title="Reopen the results?" onClose={() => setConfirm(null)} actions={<><Button variant="ghost" label="Cancel" onClick={() => setConfirm(null)} /><Button label="Reopen" busy={busy} onClick={() => void run(() => m.reopen({ eventId, reason }), "Reopened.").then((r) => r !== undefined && setConfirm(null))} /></>}>
          <TextField label="Why (kept in the audit trail)" value={reason} onChange={setReason} multiline rows={3} required />
        </Dialog>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- announcements

export function Announcements({ d }: { d: Manage }) {
  const eventId = d.event.id;
  const state = useQueryState(api.announcements.forEvent, { eventId });
  const teams = useQuery(api.teams.discover, { eventId });
  const create = useMutation(api.announcements.create);
  const cancel = useMutation(api.announcements.cancel);
  const { run, busy } = useRun();
  const [f, setF] = useState({ title: "", body: "", audience: "participants", teamIds: [] as string[], publishAt: "" });
  return (
    <div className="two-col">
      <div className="stack">
        <Q state={state} what="announcements">
          {(list) => list.length === 0 ? <EmptyState title="No announcements yet" /> : list.map((a) => (
            <div key={a.id} className="card">
              <div className="row between wrap"><strong>{a.title}</strong><StatusIndicator tone={a.status === "published" ? "positive" : a.status === "scheduled" ? "progress" : "neutral"} label={a.status === "scheduled" ? `Scheduled ${fmtDateTime(a.publishAt)}` : a.status === "published" ? `Published ${ago(a.publishedAt ?? a.publishAt)}` : "Cancelled"} /></div>
              <p className="muted small">To {humanize(a.audience)} · by {a.by}</p>
              <p>{a.body}</p>
              {a.status === "scheduled" && d.organizer && <Button size="sm" variant="ghost" label="Cancel" onClick={() => void run(() => cancel({ announcementId: a.id }), "Cancelled.")} />}
            </div>
          ))}
        </Q>
      </div>
      {d.organizer && (
        <div className="card stack">
          <h3>New announcement</h3>
          <TextField label="Title" value={f.title} onChange={(v) => setF({ ...f, title: v })} />
          <TextField label="Message" value={f.body} onChange={(v) => setF({ ...f, body: v })} multiline rows={5} />
          <Select label="Audience" value={f.audience} onChange={(v) => setF({ ...f, audience: v })} options={["everyone", "participants", "teams", "judges", "mentors", "staff"].map((x) => ({ value: x, label: x === "teams" ? "Selected teams" : humanize(x) }))} />
          {f.audience === "teams" && <div className="stack-sm">{(teams?.teams ?? []).map((t) => <Checkbox key={t.id} label={t.name} checked={f.teamIds.includes(t.id)} onChange={(on) => setF({ ...f, teamIds: on ? [...f.teamIds, t.id] : f.teamIds.filter((x) => x !== t.id) })} />)}</div>}
          <TextField label="Send at" type="datetime-local" value={f.publishAt} onChange={(v) => setF({ ...f, publishAt: v })} hint="Empty: now. Delivered in the app and in notifications only." />
          <Button label={f.publishAt ? "Schedule" : "Send now"} busy={busy} onClick={() => void run(() => create({ eventId, title: f.title, body: f.body, audience: f.audience as "everyone", teamIds: f.teamIds, ...(fromLocalInput(f.publishAt) ? { publishAt: fromLocalInput(f.publishAt) } : {}) }), f.publishAt ? "Scheduled." : "Sent.").then((r) => r !== undefined && setF({ title: "", body: "", audience: f.audience, teamIds: [], publishAt: "" }))} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- staff, analytics, history

export function Staff({ eventId }: { eventId: string }) {
  const state = useQueryState(api.events.staff, { eventId });
  const add = useMutation(api.events.addStaff);
  const remove = useMutation(api.events.removeStaff);
  const { run } = useRun();
  const [f, setF] = useState({ userId: "", role: "mentor", note: "" });
  return (
    <div className="two-col">
      <Q state={state} what="staff">
        {(list) => <ul className="member-list">{list.map((s) => <li key={s.id}><div><strong>{s.name}</strong> <span className="muted small">{s.userId}</span><div className="small">{humanize(s.role)}{s.note ? ` · ${s.note}` : ""}</div></div><Button size="sm" variant="ghost" label="Remove" onClick={() => void run(() => remove({ membershipId: s.id }))} /></li>)}</ul>}
      </Q>
      <div className="card stack">
        <h3>Add someone</h3>
        <TextField label="User id" value={f.userId} onChange={(v) => setF({ ...f, userId: v })} />
        <Select label="Role" value={f.role} onChange={(v) => setF({ ...f, role: v })} options={[{ value: "organizer", label: "Organizer" }, { value: "staff", label: "Staff" }, { value: "mentor", label: "Mentor" }]} />
        <TextField label="Note (shown for mentors)" value={f.note} onChange={(v) => setF({ ...f, note: v })} />
        <Button label="Add" onClick={() => void run(() => add({ eventId, userId: f.userId.trim(), role: f.role as "mentor", ...(f.note ? { note: f.note } : {}) }), "Added.").then((r) => r !== undefined && setF({ ...f, userId: "", note: "" }))} />
      </div>
    </div>
  );
}

export function Analytics({ eventId }: { eventId: string }) {
  const state = useQueryState(api.analytics.event, { eventId });
  return (
    <Q state={state} what="analytics">
      {(a) => (
        <div className="stack-lg">
          <div className="stat-row">
            <div className="stat"><span className="stat-value">{a.teamFormation.approved}</span><span className="stat-label">Approved builders</span></div>
            <div className="stat"><span className="stat-value">{a.teamFormation.approved ? Math.round((a.teamFormation.inTeams / a.teamFormation.approved) * 100) : 0}%</span><span className="stat-label">In a team</span></div>
            <div className="stat"><span className="stat-value">{a.teamFormation.averageSize}</span><span className="stat-label">Average team size</span></div>
            <div className="stat"><span className="stat-value">{a.submissionRate.teams ? Math.round((a.submissionRate.submitted / a.submissionRate.teams) * 100) : 0}%</span><span className="stat-label">Teams submitted</span></div>
            <div className="stat"><span className="stat-value">{a.judging.submitted}/{a.judging.assignments}</span><span className="stat-label">Evaluations</span></div>
          </div>
          <div className="chart-grid">
            <AreaChart title="Registrations over time" xType="category" series={[{ id: "cum", label: "Registrations", data: a.registrationsOverTime.map((r) => ({ x: r.day, y: r.cumulative })) }]} />
            <DonutChart title="Registration status" series={[{ id: "s", label: "Registrations", data: a.registrationStatus.map((r) => ({ x: humanize(r.label), y: r.value })) }]} />
            <BarChart title="Top skills" orientation="horizontal" series={[{ id: "k", label: "People", data: a.skills.map((s) => ({ x: s.label, y: s.value })) }]} />
            <BarChart title="Challenge popularity" series={[{ id: "t", label: "Teams", data: a.challengePopularity.map((c) => ({ x: c.label, y: c.teams })) }, { id: "b", label: "Saved", data: a.challengePopularity.map((c) => ({ x: c.label, y: c.bookmarks })) }]} />
            <DonutChart title="Experience" series={[{ id: "e", label: "People", data: a.experience.map((s) => ({ x: humanize(s.label), y: s.value })) }]} />
            <BarChart title="Countries" series={[{ id: "c", label: "People", data: a.countries.map((s) => ({ x: s.label, y: s.value })) }]} />
          </div>
        </div>
      )}
    </Q>
  );
}

export function History({ eventId }: { eventId: string }) {
  const state = useQueryState(api.events.history, { eventId });
  return (
    <Q state={state} what="history">
      {(list) => <ActivityTimeline label="Event history" items={list.map((i) => ({ id: i.id, at: i.at, actor: i.actorName, summary: humanize(i.type.replace(/\./g, " ")), detail: Object.keys(i.data).length ? <code className="small">{JSON.stringify(i.data)}</code> : undefined }))} emptyTitle="No history yet" />}
    </Q>
  );
}
