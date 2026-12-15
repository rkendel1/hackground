import { useState } from "react";
import { useMutation, useQueryState } from "@feltdb/feltkit/react";
import { Button, Checkbox, EmptyState, PageHeader } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { Q, go, href, humanize, useRun } from "../lib";

/** Challenges across the caller's events, with bookmarks. */
export function MyChallenges() {
  const state = useQueryState(api.challenges.mine, {});
  const bookmark = useMutation(api.challenges.bookmark);
  const { run } = useRun();
  const [saved, setSaved] = useState(false);
  return (
    <>
      <PageHeader eyebrow="Challenges" title="Challenges in your events" description="What each event asks you to build. Save the ones you are considering." />
      <Checkbox label="Only saved challenges" checked={saved} onChange={setSaved} />
      <Q state={state} what="challenges">
        {(list) => {
          const shown = list.filter((c) => !saved || c.bookmarked);
          return shown.length === 0 ? <EmptyState variant={saved ? "no-match" : "empty"} title={saved ? "Nothing saved" : "No challenges yet"} body="Challenges appear here for events you are registered for." action={<Button label="Discover events" onClick={() => go("#/discover")} />} /> : (
            <div className="card-grid">
              {shown.map((c) => (
                <article key={c.id} className="card challenge">
                  <div className="challenge-kicker"><span className="chip accent">{humanize(c.type)}</span>{c.sponsor && <span className="muted small">{c.sponsor}</span>}</div>
                  <h3>{c.title}</h3>
                  <p className="muted">{c.summary}</p>
                  {c.prize && <p className="prize">🏆 {c.prize}</p>}
                  <div className="row between">
                    <a href={href("e", c.eventSlug, "challenges")}>{c.eventName}</a>
                    <Button size="sm" variant={c.bookmarked ? "secondary" : "ghost"} label={c.bookmarked ? "Saved" : "Save"} onClick={() => void run(() => bookmark({ challengeId: c.id, on: !c.bookmarked }))} />
                  </div>
                </article>
              ))}
            </div>
          );
        }}
      </Q>
    </>
  );
}
