import { useQueryState, useSession } from "@feltdb/feltkit/react";
import { Button, EmptyState, PageHeader, StatusIndicator } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { currentPhase, type EventStatus } from "../../shared/lifecycle";
import { BlobImage, Countdown, EventStatusBadge, Q, Section, fmtDate, fmtDateTime, go, href, humanize, useNow, Prose } from "../lib";

export function Home() {
  const { session } = useSession();
  const state = useQueryState(api.dashboard.mine, {});
  const teams = useQueryState(api.teams.mine, {});
  const now = useNow(60_000);
  const name = session?.principal?.displayName ?? "";
  return (
    <>
      <PageHeader eyebrow="My Events" title={name ? `Welcome back, ${name.split(" ")[0]}` : "My Events"} actions={<Button label="Discover events" variant="secondary" onClick={() => go("#/discover")} />} />
      {teams.data && teams.data.invitations.filter((i) => !i.expired).length > 0 && (
        <div className="callout">
          <strong>You have team invitations.</strong>
          {teams.data.invitations.filter((i) => !i.expired).map((i) => <span key={i.id}> {i.invitedBy} invited you to <a href={href("e", i.eventSlug, "team", i.teamId)}>{i.teamName}</a> ({i.eventName}).</span>)}
          <Button size="sm" label="Review" onClick={() => go("#/teams")} />
        </div>
      )}
      <Q state={state} what="your events">
        {(d) => (
          <div className="two-col">
            <div className="stack-lg">
              {d.events.length === 0 ? (
                <EmptyState title="No events yet" body="Register for a hackathon, or host your own in Organizer Studio." action={<Button label="Find an event" onClick={() => go("#/discover")} />} />
              ) : d.events.map((e) => {
                const phase = currentPhase({ ...e, registrationClosesAt: e.registrationClosesAt ?? undefined, teamFormationDeadline: e.teamFormationDeadline ?? undefined, judgingEndsAt: e.judgingEndsAt ?? undefined, winnersAnnouncedAt: e.winnersAnnouncedAt ?? undefined, status: e.status as EventStatus }, now);
                return (
                  <article key={e.id} className="card my-event" style={e.accentColor ? ({ "--event-accent": e.accentColor } as React.CSSProperties) : undefined}>
                    <div className="my-event-cover"><BlobImage blobId={e.coverBlobId} alt="" fallback={<div className="cover-fallback"><span>{e.name.slice(0, 1)}</span></div>} /></div>
                    <div className="my-event-body">
                      <div className="row wrap"><EventStatusBadge status={e.status as EventStatus} />{e.roles.map((r) => <span key={r} className="chip">{humanize(r)}</span>)}</div>
                      <h3><a href={href("e", e.slug)}>{e.name}</a></h3>
                      <p className="muted small">{e.organization} · {fmtDate(e.startsAt)}</p>
                      <div className="my-event-status">
                        {e.registration && <StatusIndicator tone={e.registration === "approved" ? "positive" : e.registration === "pending" ? "progress" : "attention"} label={`Registration ${e.registration}`} />}
                        {e.team && <span>Team <a href={href("e", e.slug, "team", e.team.id)}>{e.team.name}</a> · {e.team.members} member{e.team.members === 1 ? "" : "s"}{e.team.leader ? " · you lead" : ""}</span>}
                        {e.submission && <StatusIndicator tone={e.submission.status === "submitted" ? "positive" : e.submission.status === "revision_requested" ? "attention" : "progress"} label={e.submission.status === "submitted" ? `Submitted ${fmtDateTime(e.submission.lastSubmittedAt)}` : e.submission.status === "revision_requested" ? `Revision requested · due ${fmtDateTime(e.submission.revisionDeadline)}` : "Draft in progress"} />}
                        {e.pendingJudging > 0 && <StatusIndicator tone="attention" label={`${e.pendingJudging} project${e.pendingJudging === 1 ? "" : "s"} to judge`} />}
                      </div>
                      <div className="row wrap my-event-actions">
                        {phase.next && <Countdown to={phase.next.at} label={phase.next.label} />}
                        <div className="row wrap">
                          {e.team && ["registration_open", "in_progress"].includes(e.status) && <Button size="sm" variant="primary" label="Open project" onClick={() => go(href("submit", e.team!.id))} />}
                          {e.registration === "approved" && !e.team && ["registration_open", "in_progress", "published"].includes(e.status) && <Button size="sm" variant="primary" label="Find a team" onClick={() => go(href("e", e.slug, "teams"))} />}
                          {e.pendingJudging > 0 && <Button size="sm" label="Judge" onClick={() => go("#/judging")} />}
                          {e.roles.some((r) => r === "organizer" || r === "staff") && <Button size="sm" variant="secondary" label="Manage" onClick={() => go(href("studio", e.id))} />}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
            <aside className="stack-lg">
              <Section title="Announcements">
                {d.announcements.length === 0 ? <p className="muted">Nothing new.</p> : d.announcements.map((a) => (
                  <div key={a.id} className="mini-announcement"><a href={href("e", a.eventSlug, "updates")}><strong>{a.title}</strong></a><span className="muted small"> · {a.eventName} · {fmtDateTime(a.publishedAt)}</span><Prose text={a.body.length > 220 ? `${a.body.slice(0, 220)}…` : a.body} /></div>
                ))}
              </Section>
              <Section title="Achievements">
                {d.achievements.length === 0 ? <p className="muted">Your awards will appear here.</p> : (
                  <ul className="achievements">{d.achievements.map((a, i) => <li key={i}><span aria-hidden>🏆</span><div><strong>{a.award}</strong><div className="small">{a.projectName} · <a href={href("e", a.eventSlug, "results")}>{a.eventName}</a></div></div></li>)}</ul>
                )}
              </Section>
            </aside>
          </div>
        )}
      </Q>
    </>
  );
}
