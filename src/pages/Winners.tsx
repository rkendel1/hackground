import { useState } from "react";
import { useQueryState } from "@feltdb/feltkit/react";
import { EmptyState, PageHeader } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { Avatar, BlobImage, Chips, Q, fmtDate, href } from "../lib";
import { ProjectDialog } from "./Event";

type Award = { id: string; title: string; kind: string; place: number | null; sponsor: string | null; prize: string | null; description: string | null; winners: Array<{ winnerId: string; teamName: string; projectName: string; tagline: string; versionId: string | null; demoUrl: string | null; repositoryUrl: string | null; imageBlobId: string | null; technologies: string[]; members: Array<{ userId: string; name: string }>; teamLogoBlobId: string | null }> };

const MEDAL: Record<number, string> = { 1: "gold", 2: "silver", 3: "bronze" };

export function AwardList({ awards }: { awards: Award[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const withWinners = awards.filter((a) => a.winners.length);
  return (
    <>
      <div className="award-list">
        {withWinners.map((a) => a.winners.map((w) => (
          <article key={w.winnerId} className={`award-card ${a.place ? MEDAL[a.place] ?? "" : "special"}`}>
            <div className="award-ribbon">
              <span className="award-medal" aria-hidden>{a.place === 1 ? "🥇" : a.place === 2 ? "🥈" : a.place === 3 ? "🥉" : "🏆"}</span>
              <div><strong>{a.title}</strong>{a.sponsor && <span className="small"> · {a.sponsor}</span>}{a.prize && <div className="small">{a.prize}</div>}</div>
            </div>
            <BlobImage blobId={w.imageBlobId} alt="" className="award-shot" />
            <div className="award-body">
              <h3>{w.projectName}</h3>
              {w.tagline && <p className="muted">{w.tagline}</p>}
              <div className="person-line"><BlobImage blobId={w.teamLogoBlobId} alt="" className="team-logo sm" fallback={<Avatar name={w.teamName} size={22} />} /><span>{w.teamName}</span></div>
              <p className="small">{w.members.map((m, i) => <span key={m.userId}>{i ? ", " : ""}<a href={href("u", m.userId)}>{m.name}</a></span>)}</p>
              <Chips items={w.technologies.slice(0, 5)} />
              <div className="row wrap">
                {w.versionId && <button type="button" className="linklike" onClick={() => setOpen(w.versionId)}>See the project</button>}
                {w.demoUrl && <a href={w.demoUrl} target="_blank" rel="noreferrer">Demo</a>}
                {w.repositoryUrl && <a href={w.repositoryUrl} target="_blank" rel="noreferrer">Source</a>}
              </div>
            </div>
          </article>
        )))}
      </div>
      {open && <ProjectDialog versionId={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function WinnersCircle() {
  const state = useQueryState(api.results.winnersCircle, {});
  return (
    <>
      <div className="hero winners-hero">
        <p className="hero-eyebrow">Winners Circle</p>
        <h1 className="hero-title">Work worth showing.</h1>
        <p className="hero-lede">Every winning project from every Hackground event, kept as it was when the results were announced.</p>
      </div>
      <Q state={state} what="the Winners Circle">
        {(list) => list.length === 0 ? <EmptyState title="No winners yet" body="When an event publishes its results, its winners join the circle." /> : (
          <div className="stack-xl">
            {list.map((x) => (
              <section key={x.event.id} className="winners-event" style={x.event.accentColor ? ({ "--event-accent": x.event.accentColor } as React.CSSProperties) : undefined}>
                <PageHeader
                  headingLevel={2}
                  eyebrow={`${x.event.organization} · ${fmtDate(x.event.resultsPublishedAt ?? x.event.startsAt)}`}
                  title={<a href={href("e", x.event.slug, "results")}>{x.event.name}</a>}
                  description={x.event.tagline ?? undefined}
                  meta={<span className="muted">{x.participants} builders · {x.projects} projects{x.event.sponsors.length ? ` · with ${x.event.sponsors.map((s) => s.name).join(", ")}` : ""}</span>}
                />
                <AwardList awards={x.awards} />
              </section>
            ))}
          </div>
        )}
      </Q>
    </>
  );
}
