import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryState } from "@feltdb/feltkit/react";
import { Alert, Button, ConfirmAction, DataTable, Dialog, EmptyState, PageHeader, StatusIndicator, TextField } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { evaluationTotal, scoreProblems } from "../../shared/scoring";
import { Q, Section, fmtDateTime, go, href, humanize, useRun } from "../lib";
import { ProjectView } from "./Event";

export function JudgingHome() {
  const state = useQueryState(api.judging.myAssignments, {});
  return (
    <>
      <PageHeader eyebrow="Judging" title="Your assignments" description="Projects assigned to you. You see only these; scores are final once you submit them." />
      <Q state={state} what="your assignments">
        {(list) => list.length === 0 ? <EmptyState title="Nothing to judge" body="When an organizer assigns you projects, they appear here." /> : (
          <DataTable
            label="Assignments"
            columns={[{ id: "project", header: "Project" }, { id: "event", header: "Event" }, { id: "round", header: "Round" }, { id: "status", header: "Status" }, { id: "score", header: "Your score", align: "end" }]}
            rows={list.map((a) => ({
              key: a.id, onSelect: () => go(href("judging", a.id)),
              cells: {
                project: <span><strong>{a.projectName}</strong>{a.teamName ? <span className="muted"> · {a.teamName}</span> : a.blind ? <span className="muted"> · blind</span> : null}</span>,
                event: a.eventName, round: `${a.round.name}${a.round.status !== "open" ? ` (${a.round.status})` : ""}`,
                status: <StatusIndicator tone={a.status === "submitted" ? "positive" : a.status === "conflict" ? "critical" : a.evaluation?.correction ? "attention" : "progress"} label={a.evaluation?.correction && a.status !== "submitted" ? "Correction requested" : humanize(a.status)} />,
                score: a.evaluation?.total != null ? a.evaluation.total.toFixed(1) : "—",
              },
            }))}
          />
        )}
      </Q>
    </>
  );
}

export function JudgeAssignment({ assignmentId }: { assignmentId: string }) {
  const state = useQueryState(api.judging.assignment, { assignmentId });
  return <Q state={state} what="the assignment">{(d) => <Scorecard d={d} />}</Q>;
}

type Data = NonNullable<ReturnType<typeof useQuery<typeof api.judging.assignment>>>;

function Scorecard({ d }: { d: Data }) {
  const save = useMutation(api.judging.saveEvaluation);
  const conflict = useMutation(api.judging.declareConflict);
  const { run, busy } = useRun();
  const criteria = d.rubric.criteria;
  const initial = useMemo(() => Object.fromEntries((d.evaluation?.scores ?? []).map((s) => [s.criterionId, { score: String(s.score), feedback: s.feedback }])), [d.evaluation?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [scores, setScores] = useState<Record<string, { score: string; feedback: string }>>(initial);
  const [comment, setComment] = useState(d.evaluation?.comment ?? "");
  const [confirm, setConfirm] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [conflictNote, setConflictNote] = useState("");
  useEffect(() => setScores(initial), [initial]);

  const input = criteria.filter((c) => scores[c.id]?.score?.trim()).map((c) => ({ criterionId: c.id, score: Number(scores[c.id]!.score), ...(scores[c.id]!.feedback ? { feedback: scores[c.id]!.feedback } : {}) }));
  const problemsFinal = scoreProblems(criteria, input, true);
  const problemsDraft = scoreProblems(criteria, input, false);
  // The same arithmetic the server records; shown so the judge sees what they are submitting.
  const total = problemsDraft.length ? null : evaluationTotal(criteria, input);
  const editable = d.editable;
  const payload = (final: boolean) => ({ assignmentId: d.assignment.id, scores: input, ...(comment ? { comment } : {}), final });

  return (
    <>
      <PageHeader
        eyebrow={`${d.event.name} · ${d.round.name}${d.event.blind ? " · blind judging" : ""}`}
        title={d.version.name}
        status={<StatusIndicator tone={d.evaluation?.status === "submitted" ? "positive" : d.assignment.status === "conflict" ? "critical" : "progress"} label={d.evaluation?.status === "submitted" ? `Submitted ${fmtDateTime(d.evaluation.submittedAt)}` : d.assignment.status === "conflict" ? "Conflict declared" : "In progress"} />}
        actions={<Button variant="ghost" label="All assignments" onClick={() => go("#/judging")} />}
      />
      {d.evaluation?.correctionReason && d.evaluation.status !== "submitted" && <Alert tone="attention" title="The organizers asked for a correction">{d.evaluation.correctionReason} Your earlier evaluation is kept in the record.</Alert>}
      {d.assignment.status === "conflict" && <Alert tone="critical" title="You declared a conflict of interest">{d.assignment.conflictNote}</Alert>}
      {!editable && d.evaluation?.status === "submitted" && <Alert tone="info">Your evaluation is final. If something is wrong, ask an organizer to request a correction.</Alert>}
      {!editable && d.round.status !== "open" && <Alert tone="info">This round is {d.round.status}.</Alert>}
      <div className="two-col wide-left">
        <div className="card"><ProjectView v={d.version} /></div>
        <aside className="stack-lg scorecard">
          <Section title={d.rubric.name}>
            {criteria.map((c) => (
              <div key={c.id} className="criterion">
                <div className="row between"><strong>{c.name}{c.required ? "" : " (optional)"}</strong><span className="muted small">weight {c.weight}</span></div>
                {c.description && <p className="muted small">{c.description}</p>}
                <div className="score-row">
                  <input type="range" min={c.min} max={c.max} step={0.5} disabled={!editable} value={scores[c.id]?.score || String(c.min)} onChange={(e) => setScores({ ...scores, [c.id]: { score: e.target.value, feedback: scores[c.id]?.feedback ?? "" } })} aria-label={`${c.name} score`} />
                  <TextField label={`${c.name} (${c.min}–${c.max})`} type="number" min={c.min} max={c.max} step={0.5} readOnly={!editable} value={scores[c.id]?.score ?? ""} onChange={(v) => setScores({ ...scores, [c.id]: { score: v, feedback: scores[c.id]?.feedback ?? "" } })} />
                </div>
                <TextField label="Feedback for the team" multiline rows={2} readOnly={!editable} value={scores[c.id]?.feedback ?? ""} onChange={(v) => setScores({ ...scores, [c.id]: { score: scores[c.id]?.score ?? "", feedback: v } })} />
              </div>
            ))}
            <TextField label="Overall comment" multiline rows={3} readOnly={!editable} value={comment} onChange={setComment} />
            <div className="total"><span>Weighted total</span><strong>{total === null ? "—" : total.toFixed(1)}</strong><span className="muted small">/ 100</span></div>
            {editable && problemsFinal.length > 0 && input.length > 0 && <p className="muted small">{problemsFinal.join(" ")}</p>}
            {editable && (
              <div className="row wrap">
                <Button variant="secondary" label="Save draft" busy={busy} disabled={problemsDraft.length > 0} onClick={() => void run(() => save(payload(false)), "Draft saved.")} />
                <Button variant="primary" label="Submit scores" disabled={problemsFinal.length > 0} onClick={() => setConfirm(true)} />
              </div>
            )}
            {editable && d.assignment.status !== "conflict" && <Button variant="ghost" label="Declare a conflict of interest" onClick={() => setConflictOpen(true)} />}
          </Section>
        </aside>
      </div>
      <ConfirmAction
        open={confirm}
        title="Submit your scores?"
        description={`Weighted total ${total?.toFixed(1) ?? "—"} / 100.`}
        consequences={["Your scores become final and count towards the results.", "Only an organizer can reopen them, by requesting a correction that keeps this evaluation in the record."]}
        confirmLabel="Submit scores"
        busy={busy}
        onCancel={() => setConfirm(false)}
        onConfirm={() => void run(() => save(payload(true)), "Scores submitted.").then(() => setConfirm(false))}
      />
      {conflictOpen && (
        <Dialog open title="Declare a conflict of interest" onClose={() => setConflictOpen(false)} actions={<><Button variant="ghost" label="Cancel" onClick={() => setConflictOpen(false)} /><Button variant="danger" label="Declare conflict" busy={busy} onClick={() => void run(() => conflict({ assignmentId: d.assignment.id, note: conflictNote }), "Conflict recorded; the organizers will reassign this project.").then(() => setConflictOpen(false))} /></>}>
          <TextField label="Why you should not judge this project" value={conflictNote} onChange={setConflictNote} multiline rows={3} hint="Organizers see this note." />
        </Dialog>
      )}
    </>
  );
}
