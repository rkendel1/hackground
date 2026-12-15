import { useState } from "react";
import { useMutation, useQueryState } from "@feltdb/feltkit/react";
import { Alert, Button, Checkbox, EmptyState, PageHeader } from "@stack-ui/react";
import { api } from "../../feltkit/_generated/api";
import { Q, ago, go, href, useRun } from "../lib";

/** The in-app notification center (AppPort notifications). Nothing here claims e-mail or push delivery. */
export function Inbox() {
  const [unread, setUnread] = useState(false);
  const state = useQueryState(api.inbox.list, unread ? { unread: true } : {});
  const markRead = useMutation(api.inbox.markRead);
  const markAll = useMutation(api.inbox.markAllRead);
  const { run } = useRun();
  const open = (n: { id: string; type: string; read: boolean; data: Record<string, unknown> }) => {
    if (!n.read) void run(() => markRead({ id: n.id }));
    const link = linkFor(n.type, n.data);
    if (link) go(link);
  };
  return (
    <>
      <PageHeader eyebrow="Notifications" title="Inbox" actions={<Button variant="secondary" label="Mark all read" onClick={() => void run(() => markAll({}))} />} />
      <Alert tone="info">Notifications are delivered in the app only. This deployment does not send e-mail, SMS or push notifications.</Alert>
      <Checkbox label="Unread only" checked={unread} onChange={setUnread} />
      <Q state={state} what="notifications">
        {(d) => d.items.length === 0 ? <EmptyState variant={unread ? "no-match" : "empty"} title={unread ? "All caught up" : "No notifications"} /> : (
          <ul className="inbox">
            {d.items.map((n) => (
              <li key={n.id} className={n.read ? "" : "unread"}>
                <button type="button" onClick={() => open(n)}>
                  <span className="inbox-dot" aria-hidden />
                  <span className="inbox-text"><strong>{n.title}</strong>{n.body && <span className="muted">{n.body}</span>}</span>
                  <span className="muted small">{ago(Date.parse(String(n.createdAt)))}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Q>
    </>
  );
}

/** Where a notification leads, from its type and the ids it carries. */
function linkFor(type: string, data: Record<string, unknown>): string | null {
  const str = (k: string) => (typeof data[k] === "string" ? (data[k] as string) : null);
  if (type === "team.invitation") return "#/teams";
  if (type.startsWith("submission.") && str("teamId")) return href("submit", str("teamId")!);
  if (type.startsWith("team.") && str("teamId")) return href("e", "-", "team", str("teamId")!);
  if (type === "judging.assigned") return str("assignmentId") ? href("judging", str("assignmentId")!) : "#/judging";
  if (type === "announcement" && str("slug")) return href("e", str("slug")!, "updates");
  if (type === "results.published" && str("slug")) return href("e", str("slug")!, "results");
  return "#/home";
}
