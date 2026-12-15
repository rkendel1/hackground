import { useState } from "react";
import { useMutation, useQuery, useQueryState, useSession } from "@feltdb/feltkit/react";
import { Alert, Button, Checkbox, ConfirmAction, DataTable, EmptyState, PageHeader, Select, TextField } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { teamChangesClosedReason } from "../../shared/lifecycle";
import { Avatar, BlobImage, Chips, MAX_UPLOAD, Q, Section, ago, fileToBase64, fmtDateTime, go, href, humanize, splitList, useRun, useToast } from "../lib";

export function MyTeams() {
  const state = useQueryState(api.teams.mine, {});
  const respond = useMutation(api.teams.respond);
  const withdraw = useMutation(api.teams.withdrawRequest);
  const { run } = useRun();
  return (
    <>
      <PageHeader eyebrow="Teams" title="Your teams" description="Teams you belong to, invitations waiting for you, and requests you have sent." />
      <Q state={state} what="your teams">
        {(d) => (
          <div className="stack-lg">
            {d.invitations.length > 0 && (
              <Section title="Invitations">
                {d.invitations.map((i) => (
                  <div key={i.id} className="card row wrap between">
                    <div><strong>{i.invitedBy}</strong> invited you to <a href={href("e", i.eventSlug, "team", i.teamId)}>{i.teamName}</a> <span className="muted">({i.eventName})</span>{i.message && <p className="muted">“{i.message}”</p>}<div className="small muted">{i.expired ? "Expired" : `Expires ${ago(i.expiresAt)}`}</div></div>
                    {!i.expired && <div className="row"><Button size="sm" label="Join" onClick={() => void run(() => respond({ invitationId: i.id, accept: true }), `You joined ${i.teamName}.`)} /><Button size="sm" variant="ghost" label="Decline" onClick={() => void run(() => respond({ invitationId: i.id, accept: false }))} /></div>}
                  </div>
                ))}
              </Section>
            )}
            {d.requests.length > 0 && (
              <Section title="Your requests to join">
                {d.requests.map((r) => <div key={r.id} className="card row between"><span>{r.teamName} · sent {ago(r.createdAt)}</span><Button size="sm" variant="ghost" label="Withdraw" onClick={() => void run(() => withdraw({ requestId: r.id }))} /></div>)}
              </Section>
            )}
            {d.teams.length === 0 ? <EmptyState title="No teams yet" body="Register for an event, then create or join a team from its Teams tab." action={<Button label="Discover events" onClick={() => go("#/discover")} />} /> : (
              <div className="card-grid">
                {d.teams.map((t) => (
                  <a key={t.id} className="card team-card" href={href("e", t.event.slug, "team", t.id)}>
                    <div className="row"><BlobImage blobId={t.logoBlobId} alt="" className="team-logo" fallback={<Avatar name={t.name} size={40} />} /><div><h3>{t.name}</h3><span className="muted small">{t.event.name}</span></div></div>
                    <p className="small">{t.members.length} of {t.event.maxTeamSize} members · submission: {t.submissionStatus === "none" ? "not started" : humanize(t.submissionStatus)}</p>
                    <div className="avatars">{t.members.map((m) => <Avatar key={m.userId} name={m.name} size={26} />)}</div>
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </Q>
    </>
  );
}

export function TeamPage({ teamId }: { teamId: string }) {
  const state = useQueryState(api.teams.get, { teamId });
  return <Q state={state} what="the team">{(d) => <TeamView d={d} />}</Q>;
}

type TeamData = NonNullable<ReturnType<typeof useQuery<typeof api.teams.get>>>;

function TeamView({ d }: { d: TeamData }) {
  const { session } = useSession();
  const me = session?.principal?.id;
  const t = d.team;
  const { run, busy } = useRun();
  const toast = useToast();
  const m = {
    requestJoin: useMutation(api.teams.requestJoin), decide: useMutation(api.teams.decideRequest), withdraw: useMutation(api.teams.withdrawRequest),
    invite: useMutation(api.teams.invite), revoke: useMutation(api.teams.revokeInvitation), remove: useMutation(api.teams.removeMember),
    transfer: useMutation(api.teams.transferLeadership), leave: useMutation(api.teams.leave), disband: useMutation(api.teams.disband),
    setChallenge: useMutation(api.teams.setChallenge), update: useMutation(api.teams.update), setLogo: useMutation(api.teams.setLogo),
  };
  const challenges = useQuery(api.challenges.list, { eventId: d.event.id });
  const [inviteId, setInviteId] = useState("");
  const [inviteMsg, setInviteMsg] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState<null | "leave" | "disband">(null);
  const [editing, setEditing] = useState(false);
  const feedback = useQuery(api.results.feedback, d.isMember && ["results_published", "archived"].includes(d.event.status) ? { teamId: t.id } : "skip");

  // The same rule the server enforces, so the page offers only what will be accepted.
  const locked = teamChangesClosedReason({ status: d.event.status, ...(d.event.teamFormationDeadline !== null ? { teamFormationDeadline: d.event.teamFormationDeadline } : {}) }, Date.now());
  const challengeOpen = ["published", "registration_open", "in_progress"].includes(d.event.status);
  return (
    <>
      <PageHeader
        eyebrow={<a href={href("e", d.event.slug, "teams")}>{d.event.name}</a>}
        title={<span className="row"><BlobImage blobId={t.logoBlobId} alt="" className="team-logo" fallback={<Avatar name={t.name} size={40} />} />{t.name}</span>}
        description={t.description ?? undefined}
        status={<span className="chip">{t.visibility === "private" ? "Private team" : "Public team"}</span>}
        actions={d.isMember ? <Button variant="primary" label="Open project" onClick={() => go(href("submit", t.id))} /> : undefined}
      />
      <div className="two-col">
        <div className="stack-lg">
          <Section title={`Members (${t.members.length} of ${d.event.maxTeamSize})`}>
            <ul className="member-list">
              {t.members.map((mm) => (
                <li key={mm.userId}>
                  <Avatar name={mm.name} size={36} />
                  <div><a href={href("u", mm.userId)}><strong>{mm.name}</strong></a>{mm.role === "leader" && <span className="chip accent">Leader</span>}<div className="muted small">joined {ago(mm.joinedAt)}</div></div>
                  {d.isLeader && mm.userId !== me && (
                    <div className="row">
                      <Button size="sm" variant="ghost" label="Make leader" onClick={() => void run(() => m.transfer({ teamId: t.id, userId: mm.userId }), `${mm.name} now leads the team.`)} />
                      {!locked && <Button size="sm" variant="ghost" label="Remove" onClick={() => void run(() => m.remove({ teamId: t.id, userId: mm.userId }))} />}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {locked && d.isMember && <p className="muted small">{locked} Membership can no longer change.</p>}
            {t.members.length < d.event.minTeamSize && <Alert tone="attention">Teams need at least {d.event.minTeamSize} members to submit.</Alert>}
          </Section>
          {t.skills.length > 0 && <Section title="Skills on the team"><Chips items={t.skills} /></Section>}
          {t.lookingForMembers && <Section title="Looking for"><Chips items={t.desiredSkills.length ? t.desiredSkills : ["Anyone keen to build"]} tone="accent" /></Section>}
          {feedback?.available && (
            <Section title="Judges' feedback">
              {feedback.rank && <p>Final rank <strong>#{feedback.rank}</strong> with a score of {feedback.score?.toFixed(1)}.</p>}
              {feedback.evaluations.map((ev) => (
                <div key={ev.label} className="card">
                  <h4>{ev.label} · {ev.total?.toFixed(1)}</h4>
                  <ul className="plain">{ev.scores.map((s) => <li key={s.criterion}>{s.criterion}: <strong>{s.score}</strong>{s.max !== null && ` / ${s.max}`}{s.feedback && <span className="muted"> — {s.feedback}</span>}</li>)}</ul>
                  {ev.comment && <p>{ev.comment}</p>}
                </div>
              ))}
            </Section>
          )}
        </div>
        <aside className="stack-lg">
          {d.isLeader && d.inside && !locked && (
            <div className="card stack">
              <h3>Invite someone</h3>
              <TextField label="Their user id" value={inviteId} onChange={setInviteId} hint="Find people in the event's Teams tab." />
              <TextField label="Message" value={inviteMsg} onChange={setInviteMsg} />
              <Button variant="primary" label="Send invitation" busy={busy} onClick={() => void run(() => m.invite({ teamId: t.id, inviteeId: inviteId.trim(), ...(inviteMsg ? { message: inviteMsg } : {}) }), "Invitation sent. It expires in 3 days.").then((r) => r && (setInviteId(""), setInviteMsg("")))} />
              {d.inside.invitations.length > 0 && <><h4>Pending invitations</h4>{d.inside.invitations.map((i) => <div key={i.id} className="row between small"><span>{i.name} · {i.expired ? "expired" : `expires ${ago(i.expiresAt)}`}</span><Button size="sm" variant="ghost" label="Revoke" onClick={() => void run(() => m.revoke({ invitationId: i.id }))} /></div>)}</>}
              {d.inside.requests.length > 0 && <><h4>Requests to join</h4>{d.inside.requests.map((r) => <div key={r.id} className="stack-sm"><span><a href={href("u", r.requesterId)}>{r.name}</a>{r.message && <span className="muted"> — “{r.message}”</span>}</span><div className="row"><Button size="sm" label="Accept" onClick={() => void run(() => m.decide({ requestId: r.id, approve: true }))} /><Button size="sm" variant="ghost" label="Decline" onClick={() => void run(() => m.decide({ requestId: r.id, approve: false }))} /></div></div>)}</>}
            </div>
          )}
          {d.isLeader && (
            <div className="card stack">
              <h3>Challenge</h3>
              {challengeOpen ? <Select label="The challenge you are taking on" value={t.challenge?.id ?? ""} onChange={(v) => void run(() => m.setChallenge({ teamId: t.id, ...(v ? { challengeId: v } : {}) }), "Challenge saved.")} options={[{ value: "", label: "Not chosen yet" }, ...(challenges ?? []).filter((c) => c.visibleNow).map((c) => ({ value: c.id, label: c.title }))]} /> : <p>{t.challenge?.title ?? "No challenge chosen."}</p>}
              <Button variant="secondary" label={editing ? "Close settings" : "Team settings"} onClick={() => setEditing(!editing)} />
              {editing && <TeamSettings t={t} onSave={(a) => run(() => m.update({ teamId: t.id, ...a }), "Team updated.")} onLogo={async (f) => {
                if (f.size > MAX_UPLOAD) return void toast({ tone: "critical", text: "Logos can be at most 1 MB." });
                await run(async () => m.setLogo({ teamId: t.id, name: f.name, contentType: f.type, dataBase64: await fileToBase64(f) }), "Logo updated.");
              }} />}
            </div>
          )}
          {!d.isLeader && t.challenge && <div className="card"><h3>Challenge</h3><p>{t.challenge.title}</p></div>}
          {d.canJoin && !locked && !d.myRequestId && t.lookingForMembers && (
            <div className="card stack">
              <h3>Ask to join</h3>
              <TextField label="A note for the leader" value={message} onChange={setMessage} multiline rows={2} />
              <Button variant="primary" label="Request to join" busy={busy} onClick={() => void run(() => m.requestJoin({ teamId: t.id, ...(message ? { message } : {}) }), "Request sent to the team leader.")} />
            </div>
          )}
          {d.myRequestId && <div className="card row between"><span>Your request is waiting for the leader.</span><Button size="sm" variant="ghost" label="Withdraw" onClick={() => void run(() => m.withdraw({ requestId: d.myRequestId! }))} /></div>}
          {d.isMember && !locked && (
            <div className="card stack">
              <h3>Leave</h3>
              {d.isLeader && t.members.length > 1 && <p className="muted small">Hand leadership to a teammate before you leave.</p>}
              <div className="row wrap">
                <Button variant="secondary" label="Leave team" onClick={() => setConfirm("leave")} />
                {d.isLeader && <Button variant="danger" label="Disband team" onClick={() => setConfirm("disband")} />}
              </div>
            </div>
          )}
        </aside>
      </div>
      <ConfirmAction
        open={confirm !== null}
        title={confirm === "disband" ? `Disband ${t.name}?` : `Leave ${t.name}?`}
        consequences={confirm === "disband" ? ["Every member leaves the team.", "The team's draft project stays in the record but can no longer be submitted."] : t.members.length === 1 ? ["You are the last member: the team is disbanded."] : ["You can join another team afterwards."]}
        confirmLabel={confirm === "disband" ? "Disband" : "Leave"}
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void run(() => (confirm === "disband" ? m.disband({ teamId: t.id }) : m.leave({ teamId: t.id }))).then((r) => { setConfirm(null); if (r !== undefined) go(href("e", d.event.slug, "teams")); })}
      />
    </>
  );
}

function TeamSettings({ t, onSave, onLogo }: { t: TeamData["team"]; onSave: (a: { name: string; description: string; visibility: "public" | "private"; lookingForMembers: boolean; desiredSkills: string[] }) => Promise<unknown>; onLogo: (f: File) => Promise<void> }) {
  const [name, setName] = useState(t.name);
  const [description, setDescription] = useState(t.description ?? "");
  const [visibility, setVisibility] = useState<string>(t.visibility);
  const [looking, setLooking] = useState(t.lookingForMembers);
  const [skills, setSkills] = useState(t.desiredSkills.join(", "));
  return (
    <div className="stack">
      <TextField label="Name" value={name} onChange={setName} />
      <TextField label="Description" value={description} onChange={setDescription} multiline rows={3} />
      <Select label="Visibility" value={visibility} onChange={setVisibility} options={[{ value: "public", label: "Public" }, { value: "private", label: "Private" }]} />
      <Checkbox label="Looking for members" checked={looking} onChange={setLooking} />
      <TextField label="Skills wanted" value={skills} onChange={setSkills} hint="Separate with commas." />
      <label className="file-input">Team logo <input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && void onLogo(e.target.files[0])} /></label>
      <Button label="Save" onClick={() => void onSave({ name, description, visibility: visibility as "public" | "private", lookingForMembers: looking, desiredSkills: splitList(skills) })} />
    </div>
  );
}

export function TeamTable({ rows }: { rows: Array<{ id: string; name: string; members: number; status: string; at: number }> }) {
  return <DataTable label="Teams" columns={[{ id: "name", header: "Team" }, { id: "members", header: "Members", align: "end" }, { id: "status", header: "Submission" }, { id: "at", header: "Created" }]} rows={rows.map((r) => ({ key: r.id, cells: { name: r.name, members: r.members, status: humanize(r.status), at: fmtDateTime(r.at) } }))} />;
}
