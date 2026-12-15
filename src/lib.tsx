/**
 * The small shared layer every screen uses: hash routing, time formatting, the toast that reports an action's outcome,
 * images served from the app's own blob store, and a few presentational pieces. No authorization lives here: the server
 * decides on every call, and screens only reflect what it answered.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@feltdb/feltkit/react";
import { Alert, ErrorPanel, Loading, StatusIndicator, type Tone } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import { STATUS_LABEL, type EventStatus } from "../shared/lifecycle";
import { describe } from "../shared/rules";

// ---------------------------------------------------------------- routing

export interface Route { path: string[]; query: URLSearchParams }

function parse(): Route {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const [p = "", q = ""] = raw.split("?");
  return { path: p.split("/").filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q) };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => {
      setRoute(parse());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const href = (...parts: Array<string | number>) => `#/${parts.map((p) => encodeURIComponent(String(p))).join("/")}`;
export const go = (to: string) => {
  window.location.hash = to.replace(/^#/, "");
};

export function Link(props: { to: string; className?: string; children: ReactNode; title?: string }) {
  return <a href={props.to} className={props.className} title={props.title}>{props.children}</a>;
}

// ---------------------------------------------------------------- time

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const DATE_TIME = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const fmtDate = (ms: number | null | undefined) => (ms ? DATE.format(ms) : "—");
export const fmtDateTime = (ms: number | null | undefined) => (ms ? DATE_TIME.format(ms) : "—");
export function fmtRange(a: number, b: number) {
  const da = DATE.format(a), db = DATE.format(b);
  return da === db ? da : `${da} – ${db}`;
}

export function ago(ms: number, now = Date.now()) {
  const d = now - ms;
  const abs = Math.abs(d);
  const unit = abs < 60_000 ? "just now" : abs < 3_600_000 ? `${Math.round(abs / 60_000)}m` : abs < 86_400_000 ? `${Math.round(abs / 3_600_000)}h` : `${Math.round(abs / 86_400_000)}d`;
  if (unit === "just now") return unit;
  return d >= 0 ? `${unit} ago` : `in ${unit}`;
}

/** The current time, ticking every `ms`. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function countdownParts(target: number, now: number) {
  const d = Math.max(0, target - now);
  return { days: Math.floor(d / 86_400_000), hours: Math.floor(d / 3_600_000) % 24, minutes: Math.floor(d / 60_000) % 60, seconds: Math.floor(d / 1000) % 60, over: d === 0 };
}

export function Countdown({ to, label }: { to: number; label: string }) {
  const now = useNow();
  const p = countdownParts(to, now);
  return (
    <div className="countdown" role="timer" aria-label={`${label}: ${p.days} days ${p.hours} hours ${p.minutes} minutes`}>
      <span className="countdown-label">{label}</span>
      <div className="countdown-cells">
        {([["d", p.days], ["h", p.hours], ["m", p.minutes], ["s", p.seconds]] as const).map(([u, v]) => (
          <span key={u} className="countdown-cell"><b>{String(v).padStart(2, "0")}</b><small>{u}</small></span>
        ))}
      </div>
    </div>
  );
}

/** "2026-12-15T09:30" for datetime-local inputs, in the browser's zone. */
export function toLocalInput(ms: number | null | undefined) {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const fromLocalInput = (v: string) => (v ? new Date(v).getTime() : undefined);

// ---------------------------------------------------------------- actions and toasts

type Toast = { id: number; tone: "info" | "critical"; text: string };
const ToastCtx = createContext<(t: Omit<Toast, "id">) => void>(() => {});

export function Toasts({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((t: Omit<Toast, "id">) => {
    const id = Math.random();
    setList((l) => [...l.slice(-2), { ...t, id }]);
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), t.tone === "critical" ? 8000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {list.map((t) => <Alert key={t.id} tone={t.tone}>{t.text}</Alert>)}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

/**
 * Run a mutation and report its outcome: the server's refusal, worded, or an optional confirmation. Returns the result,
 * or undefined when it failed.
 */
export function useRun() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <R,>(fn: () => Promise<R>, ok?: string): Promise<R | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) toast({ tone: "info", text: ok });
      return r;
    } catch (e) {
      toast({ tone: "critical", text: describe(e) });
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { run, busy };
}

// ---------------------------------------------------------------- loading states

/** Render a live query's state: loading, the server's refusal, or the data. */
export function Q<T>(props: { state: { data: T | undefined; error: unknown; isLoading: boolean }; what: string; children: (data: T) => ReactNode }) {
  const { data, error } = props.state;
  if (data !== undefined) return <>{props.children(data)}</>;
  if (error) {
    const e = error as { code?: string };
    if (e.code === "NOT_FOUND") return <ErrorPanel title="Not found" message="It does not exist, or it is not visible to you." code={e.code} />;
    return <ErrorPanel title={`Could not load ${props.what}`} message={describe(error)} code={e.code} />;
  }
  return <Loading what={props.what} />;
}

// ---------------------------------------------------------------- files and images

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export const MAX_UPLOAD = 1024 * 1024;

/** An image or file kept in the app's blob store, fetched through the authorizing query. */
export function useBlobUrl(blobId: string | null | undefined) {
  const b = useQuery(api.submissions.blob, blobId ? { blobId } : "skip");
  return useMemo(() => (b ? `data:${b.contentType};base64,${b.dataBase64}` : null), [b]);
}

export function BlobImage(props: { blobId: string | null | undefined; alt: string; className?: string; fallback?: ReactNode }) {
  const url = useBlobUrl(props.blobId);
  if (!url) return <>{props.fallback ?? null}</>;
  return <img src={url} alt={props.alt} className={props.className} loading="lazy" />;
}

export function BlobDownload(props: { blobId: string; name: string; children?: ReactNode }) {
  const [want, setWant] = useState(false);
  const url = useBlobUrl(want ? props.blobId : null);
  useEffect(() => {
    if (!url || !want) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = props.name;
    a.click();
    setWant(false);
  }, [url, want, props.name]);
  return <button type="button" className="linklike" onClick={() => setWant(true)}>{props.children ?? props.name}</button>;
}

export function fmtSize(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ---------------------------------------------------------------- presentational

const STATUS_TONE: Record<EventStatus, Tone> = {
  draft: "neutral", published: "neutral", registration_open: "positive", in_progress: "progress", submissions_closed: "attention",
  judging: "attention", results_published: "positive", archived: "neutral",
};
export function EventStatusBadge({ status }: { status: EventStatus }) {
  return <StatusIndicator tone={STATUS_TONE[status]} label={STATUS_LABEL[status]} />;
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}

export function Avatar({ name, blobId, size = 32 }: { name: string; blobId?: string | null; size?: number }) {
  const url = useBlobUrl(blobId);
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4, background: url ? undefined : `hsl(${hue} 55% 45%)` }} aria-hidden>
      {url ? <img src={url} alt="" /> : initials(name)}
    </span>
  );
}

export function Chips({ items, tone }: { items: string[]; tone?: "accent" }) {
  if (!items.length) return null;
  return <span className="chips">{items.map((k) => <span key={k} className={`chip ${tone ?? ""}`}>{k}</span>)}</span>;
}

export const FORMAT_LABEL: Record<string, string> = { in_person: "In person", virtual: "Virtual", hybrid: "Hybrid" };
export const humanize = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Split "a, b ,c" into a clean list. */
export const splitList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** A section with a heading, for content pages. */
export function Section(props: { title: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="section" id={props.id}>
      <div className="section-head"><h2>{props.title}</h2>{props.actions && <div className="section-actions">{props.actions}</div>}</div>
      {props.children}
    </section>
  );
}

/** Prose the organizer wrote: paragraphs, kept as text (never HTML). */
export function Prose({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return <div className="prose">{text.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>;
}
