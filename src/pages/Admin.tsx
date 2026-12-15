import { useState } from "react";
import { useMutation, useQueryState } from "@feltdb/feltkit/react";
import { Button, DataTable, Dialog, DonutChart, PageHeader, StatusIndicator, TextField } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { STATUS_LABEL, type EventStatus } from "../../shared/lifecycle";
import { EventStatusBadge, Q, Section, fmtDate, href, humanize, useRun } from "../lib";

/** Platform administration: totals, every organization and event, and moderation (suspend / restore). */
export function Admin() {
  const state = useQueryState(api.analytics.platform, {});
  const setStatus = useMutation(api.orgs.setStatus);
  const { run, busy } = useRun();
  const [target, setTarget] = useState<{ id: string; name: string; status: "active" | "suspended" } | null>(null);
  const [reason, setReason] = useState("");
  return (
    <>
      <PageHeader eyebrow="Platform admin" title="Hackground platform" description="Every organization and event on this instance. Suspending an organization hides its events from everyone outside it; it is recorded with your reason." />
      <Q state={state} what="the platform overview">
        {(d) => (
          <div className="stack-lg">
            <div className="stat-row">
              {Object.entries(d.totals).map(([k, v]) => <div key={k} className="stat"><span className="stat-value">{v}</span><span className="stat-label">{humanize(k)}</span></div>)}
            </div>
            <div className="two-col">
              <Section title="Organizations">
                <DataTable
                  label="Organizations"
                  columns={[{ id: "name", header: "Organization" }, { id: "events", header: "Events", align: "end" }, { id: "status", header: "Status" }, { id: "act", header: "" }]}
                  rows={d.organizations.map((o) => ({
                    key: o.id,
                    cells: {
                      name: <span><strong>{o.name}</strong> <span className="muted small">{o.slug} · since {fmtDate(o.createdAt)}</span></span>, events: o.events,
                      status: <StatusIndicator tone={o.status === "active" ? "positive" : "critical"} label={humanize(o.status)} />,
                      act: <Button size="sm" variant={o.status === "active" ? "danger" : "secondary"} label={o.status === "active" ? "Suspend" : "Restore"} onClick={() => (setReason(""), setTarget({ id: o.id, name: o.name, status: o.status === "active" ? "suspended" : "active" }))} />,
                    },
                  }))}
                />
              </Section>
              <DonutChart title="Events by status" series={[{ id: "events", label: "Events", data: d.eventsByStatus.map((x) => ({ x: STATUS_LABEL[x.label as EventStatus] ?? x.label, y: x.value })) }]} centerValue={String(d.totals.events)} centerLabel="events" />
            </div>
            <Section title="Events">
              <DataTable
                label="Events"
                columns={[{ id: "name", header: "Event" }, { id: "org", header: "Organization" }, { id: "status", header: "Status" }, { id: "vis", header: "Visibility" }, { id: "people", header: "Builders", align: "end" }]}
                rows={d.events.map((e) => ({ key: e.id, cells: { name: <a href={href("e", e.slug)}>{e.name}</a>, org: `${e.organization}${e.organizationStatus === "suspended" ? " (suspended)" : ""}`, status: <EventStatusBadge status={e.status as EventStatus} />, vis: humanize(e.visibility), people: e.participants } }))}
              />
            </Section>
            <p className="muted small">Moderation: suspending hides an organization's events and blocks new registrations; restoring brings them back. Both are kept in the audit trail.</p>
          </div>
        )}
      </Q>
      {target && (
        <Dialog open title={`${target.status === "suspended" ? "Suspend" : "Restore"} ${target.name}?`} onClose={() => setTarget(null)} actions={<><Button variant="ghost" label="Cancel" onClick={() => setTarget(null)} /><Button variant={target.status === "suspended" ? "danger" : "primary"} label={target.status === "suspended" ? "Suspend" : "Restore"} busy={busy} onClick={() => void run(() => setStatus({ organizationId: target.id, status: target.status, reason }), "Recorded.").then((r) => r !== undefined && setTarget(null))} /></>}>
          <TextField label="Reason (kept in the record)" value={reason} onChange={setReason} multiline rows={3} required />
        </Dialog>
      )}
    </>
  );
}
