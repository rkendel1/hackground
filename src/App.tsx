import { useEffect, useRef, useState, type FormEvent } from "react";
import { useFeltKit, useQuery, useSession } from "@feltdb/feltkit/react";
import { Alert, Button, EmptyState, PageHeader, Shell, TextField, readThemePreference, setThemePreference, useShellState, type ShellNavItem, type ThemePreference } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import { can, describe } from "../shared/rules";
import { go, useRoute, useToast } from "./lib";
import { Discover } from "./pages/Discover";
import { Home } from "./pages/Home";
import { EventPage } from "./pages/Event";
import { TeamPage, MyTeams } from "./pages/Teams";
import { MyChallenges } from "./pages/Challenges";
import { MySubmissions, SubmissionEditor } from "./pages/Submission";
import { JudgingHome, JudgeAssignment } from "./pages/Judging";
import { WinnersCircle } from "./pages/Winners";
import { StudioHome, StudioEvent, StudioOrg } from "./pages/Studio";
import { Admin } from "./pages/Admin";
import { ProfilePage, MyProfile } from "./pages/Profile";
import { Inbox } from "./pages/Inbox";

export function App() {
  const { session, signInAsDevUser, signOut } = useSession();
  const route = useRoute();
  const toast = useToast();
  const shell = useShellState({ remember: true });
  const [theme, setTheme] = useState<ThemePreference>(() => readThemePreference());
  const principal = session?.principal ?? null;
  const signedIn = Boolean(principal);
  const isAdmin = can(session?.permissions ?? [], "platform.admin");

  // A link back into the app: a provider sign-in, a password reset, or an e-mail verification.
  const client = useFeltKit();
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    void client.handleRedirect().then((r) => {
      if (r?.kind === "verified") toast({ tone: "info", text: `${r.email} is verified.` });
      else if (r?.kind === "error" || r?.kind === "verify-failed") toast({ tone: "critical", text: r.message });
    });
  }, [client, toast]);

  const inbox = useQuery(api.inbox.list, signedIn ? { unread: true } : "skip");
  const judging = useQuery(api.judging.myAssignments, signedIn ? {} : "skip");
  const studio = useQuery(api.orgs.mine, signedIn ? {} : "skip");
  const unread = inbox?.unread ?? 0;

  const section = route.path[0] ?? (signedIn ? "home" : "discover");
  const nav: ShellNavItem[] = [
    ...(signedIn ? [{ id: "home", label: "My Events", href: "#/home", icon: "home" as const }] : []),
    { id: "discover", label: "Discover", href: "#/discover", icon: "globe" },
    ...(signedIn
      ? [
          { id: "teams", label: "Teams", href: "#/teams", icon: "users" as const },
          { id: "challenges", label: "Challenges", href: "#/challenges", icon: "bolt" as const },
          { id: "submissions", label: "Submissions", href: "#/submissions", icon: "file" as const },
        ]
      : []),
    ...(judging && judging.length ? [{ id: "judging", label: "Judging", href: "#/judging", icon: "check" as const, meta: String(judging.filter((a) => a.status === "assigned" || a.status === "in_progress").length || "") }] : []),
    { id: "winners", label: "Winners Circle", href: "#/winners", icon: "layers" },
    ...(signedIn ? [{ id: "studio", label: "Organizer Studio", href: "#/studio", icon: "dashboard" as const, group: "Organize", ...(studio?.length ? {} : { detail: "Host a hackathon" }) }] : []),
    ...(isAdmin ? [{ id: "admin", label: "Platform admin", href: "#/admin", icon: "shield" as const, group: "Organize" }] : []),
  ].map((n) => ({ ...n, current: n.id === section || (section === "e" && n.id === "discover") || (section === "u" && n.id === "teams") }));

  const page = (() => {
    const [a, b, c] = route.path;
    switch (section) {
      case "discover": return <Discover />;
      case "e": return b ? (c === "team" && route.path[3] ? <TeamPage teamId={route.path[3]} /> : <EventPage slug={b} tab={c ?? "overview"} />) : <Discover />;
      case "winners": return <WinnersCircle />;
      case "signin": return <SignInPage />;
    }
    if (!signedIn) return session ? <SignInPage reason="Sign in to see this page." /> : null;
    switch (a ?? "home") {
      case "home": return <Home />;
      case "teams": return <MyTeams />;
      case "challenges": return <MyChallenges />;
      case "submissions": return <MySubmissions />;
      case "submit": return b ? <SubmissionEditor teamId={b} /> : <MySubmissions />;
      case "judging": return b ? <JudgeAssignment assignmentId={b} /> : <JudgingHome />;
      case "studio": return b === "org" && c ? <StudioOrg organizationId={c} /> : b ? <StudioEvent eventId={b} tab={c ?? "overview"} /> : <StudioHome />;
      case "admin": return <Admin />;
      case "profile": return <MyProfile />;
      case "u": return b ? <ProfilePage userId={b} /> : <MyProfile />;
      case "inbox": return <Inbox />;
    }
    return <EmptyState title="Page not found" body="That address does not match a page." action={<Button label="Go home" onClick={() => go("#/home")} />} />;
  })();

  const name = principal?.displayName ?? principal?.id ?? "";
  return (
    <Shell
      product={{ id: "hackground", name: "Hackground", homeHref: signedIn ? "#/home" : "#/discover", icon: { src: "/hackground-mark.svg" }, accent: { light: "#6d28d9", dark: "#a78bfa" } }}
      navigation={nav}
      onNavigate={(h) => {
        go(h);
        shell.onNavigationToggle(false);
      }}
      {...shell}
      theme={{ preference: theme, onChange: (p) => setTheme(setThemePreference(p)) }}
      user={principal ? { name, role: isAdmin ? "Platform admin" : undefined } : null}
      accountMenu={principal ? [
        { id: "profile", label: "Profile", href: "#/profile", icon: "user" },
        { id: "inbox", label: `Notifications${unread ? ` (${unread})` : ""}`, href: "#/inbox", icon: "bell" },
        { id: "out", label: "Sign out", icon: "sign-out", onSelect: () => void signOut().then(() => go("#/discover")) },
      ] : []}
      activityHref={signedIn ? "#/inbox" : undefined}
      activityLabel={unread ? `${unread} unread notification${unread === 1 ? "" : "s"}` : "Notifications"}
      activityCurrent={section === "inbox"}
      actions={
        <div className="top-actions">
          {signedIn && unread > 0 && <a className="unread-pill" href="#/inbox" aria-label={`${unread} unread notification${unread === 1 ? "" : "s"}`}>{unread}</a>}
          {session && session.devUsers.length > 0 && (
            <label className="dev-switch" title="Development only: act as a seeded person">
              <span className="sr-only">Act as</span>
              <select value={principal?.id ?? ""} onChange={(e) => (e.target.value ? void signInAsDevUser(e.target.value).catch((x) => toast({ tone: "critical", text: describe(x) })) : void signOut())}>
                <option value="">Visitor (signed out)</option>
                {session.devUsers.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          )}
          {!signedIn && !session?.devUsers.length && <Button variant="primary" label="Sign in" size="sm" onClick={() => go("#/signin")} />}
        </div>
      }
    >
      <div className="page">{session ? page : null}</div>
    </Shell>
  );
}

function SignInPage({ reason }: { reason?: string }) {
  const { session, signInAsDevUser, signIn, signUp } = useSession();
  const accounts = session?.accounts ?? null;
  return (
    <div className="signin">
      <PageHeader eyebrow="Hackground" title="Make something worth showing." description={reason ?? "Sign in to register for events, build with your team, and submit your project."} />
      {session && session.devUsers.length > 0 && (
        <div className="card">
          <h2>Development people</h2>
          <p className="muted">This instance runs in development: pick a seeded person to act as.</p>
          <div className="dev-people">
            {session.devUsers.map((u) => <Button key={u.id} variant="secondary" label={u.name} onClick={() => void signInAsDevUser(u.id).then(() => go("#/home"))} />)}
          </div>
        </div>
      )}
      {accounts ? (
        <div className="card"><AccountForm signUpOpen={accounts.signUp} providers={accounts.providers ?? []} onSignIn={signIn} onSignUp={signUp} /></div>
      ) : (
        !session?.devUsers.length && <Alert tone="attention">This deployment has no sign-in configured.</Alert>
      )}
    </div>
  );
}

function AccountForm(props: {
  signUpOpen: boolean;
  providers: Array<{ id: string; name: string }>;
  onSignIn: (input: { email: string; password: string }) => Promise<unknown>;
  onSignUp: (input: { email: string; password: string; name?: string }) => Promise<unknown>;
}) {
  const client = useFeltKit();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (creating) {
        await props.onSignUp({ email, password, ...(name.trim() ? { name: name.trim() } : {}) });
        if (!client.tokens.get()) setInfo("Check your e-mail to verify your address, then sign in.");
        else go("#/profile");
      } else {
        await props.onSignIn({ email, password });
        go("#/home");
      }
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <h2>{creating ? "Create your account" : "Sign in with e-mail"}</h2>
      {props.providers.map((p) => <Button key={p.id} variant="secondary" label={`Continue with ${p.name}`} onClick={() => client.signInWith(p.id)} />)}
      {creating && <TextField label="Name" value={name} onChange={setName} autocomplete="name" />}
      <TextField label="E-mail" type="email" value={email} onChange={setEmail} autocomplete="email" required />
      <TextField label="Password" type="password" value={password} onChange={setPassword} autocomplete={creating ? "new-password" : "current-password"} hint={creating ? "At least 12 characters." : undefined} required />
      {error && <Alert tone="critical">{error}</Alert>}
      {info && <Alert tone="info">{info}</Alert>}
      <div className="row">
        <Button variant="primary" type="submit" label={creating ? "Create account" : "Sign in"} busy={busy} />
        {props.signUpOpen && <Button variant="ghost" label={creating ? "I have an account" : "Create an account"} onClick={() => setCreating(!creating)} />}
      </div>
    </form>
  );
}

