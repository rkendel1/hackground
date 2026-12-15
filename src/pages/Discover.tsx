import { useState } from "react";
import { useQueryState } from "@feltdb/feltkit/react";
import { EmptyState, FilterBar, PageHeader } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { BlobImage, Chips, EventStatusBadge, FORMAT_LABEL, Q, fmtRange, href } from "../lib";
import type { EventStatus } from "../../shared/lifecycle";

type When = "upcoming" | "live" | "past" | "all";
type Format = "in_person" | "virtual" | "hybrid";

export function Discover() {
  const [text, setText] = useState("");
  const [category, setCategory] = useState("");
  const [format, setFormat] = useState("");
  const [when, setWhen] = useState<When>("all");
  const state = useQueryState(api.events.discover, {
    ...(text.trim() ? { text: text.trim() } : {}), ...(category ? { category } : {}), ...(format ? { format: format as Format } : {}), when,
  });
  const applied = [text, category, format, when !== "all" ? when : ""].filter(Boolean).length;
  return (
    <>
      <div className="hero">
        <p className="hero-eyebrow">Hackground</p>
        <h1 className="hero-title">Make something worth showing.</h1>
        <p className="hero-lede">Find a hackathon, build with a team, and put your work in front of people who care.</p>
      </div>
      <PageHeader title="Discover events" headingLevel={2} />
      <FilterBar
        live
        label="Filter events"
        filters={[
          { id: "text", label: "Search", value: text, placeholder: "Name, topic or tag" },
          { id: "when", label: "When", type: "select", value: when, options: [{ value: "all", label: "Any time" }, { value: "live", label: "Live now" }, { value: "upcoming", label: "Upcoming" }, { value: "past", label: "Past" }] },
          { id: "format", label: "Format", type: "select", value: format, options: [{ value: "", label: "Any format" }, ...Object.entries(FORMAT_LABEL).map(([value, label]) => ({ value, label }))] },
          { id: "category", label: "Category", type: "select", value: category, options: [{ value: "", label: "All categories" }, ...(state.data?.categories ?? [])] },
        ]}
        onChange={(id, v) => (id === "text" ? setText(v) : id === "category" ? setCategory(v) : id === "format" ? setFormat(v) : setWhen(v as When))}
        onClear={() => (setText(""), setCategory(""), setFormat(""), setWhen("all"))}
        applied={applied}
        result={state.data ? `${state.data.events.length} event${state.data.events.length === 1 ? "" : "s"}` : undefined}
      />
      <Q state={state} what="events">
        {(d) => d.events.length === 0
          ? <EmptyState variant={applied ? "no-match" : "empty"} title={applied ? "No events match" : "No public events yet"} body={applied ? "Try fewer filters." : "When organizers publish hackathons, they appear here."} />
          : <div className="event-grid">{d.events.map((e) => <EventCard key={e.id} e={e} />)}</div>}
      </Q>
    </>
  );
}

export function EventCard({ e }: { e: { slug: string; name: string; tagline: string | null; status: string; format: string; location: string | null; startsAt: number; endsAt: number; coverBlobId: string | null; accentColor: string | null; organization: { name: string }; participants: number; capacity: number | null; live: boolean; tags: string[] } }) {
  return (
    <a className="event-card" href={href("e", e.slug)} style={e.accentColor ? ({ "--event-accent": e.accentColor } as React.CSSProperties) : undefined}>
      <div className="event-card-cover">
        <BlobImage blobId={e.coverBlobId} alt="" fallback={<div className="cover-fallback"><span>{e.name.slice(0, 1)}</span></div>} />
        {e.live && <span className="live-tag"><span className="live-dot" /> Live</span>}
      </div>
      <div className="event-card-body">
        <div className="event-card-meta"><EventStatusBadge status={e.status as EventStatus} /><span>{FORMAT_LABEL[e.format]}{e.location ? ` · ${e.location}` : ""}</span></div>
        <h3>{e.name}</h3>
        {e.tagline && <p className="muted">{e.tagline}</p>}
        <Chips items={e.tags.slice(0, 4)} />
        <div className="event-card-foot">
          <span>{fmtRange(e.startsAt, e.endsAt)}</span>
          <span>{e.participants}{e.capacity ? ` / ${e.capacity}` : ""} builders</span>
        </div>
        <span className="muted small">by {e.organization.name}</span>
      </div>
    </a>
  );
}
