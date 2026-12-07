import { useState } from "react";
import { authClient, type User } from "../api/authClient";
import { AgentAdmin } from "./Agent/AgentAdmin";

const MIN = 8;
const isEmail = (v: string) => /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/.test(v.trim());

/** Sign in, sign up, or on a fresh installation create the administrator account. */
export function SignIn({ setup: first, signup = false, onDone, onBack }: { setup: boolean; signup?: boolean; onDone: (u: User) => void; onBack: () => void }) {
  const [joining, setJoining] = useState(false);
  const setup = first || joining;          // the same fields: a new account is being made
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const problem = setup && !isEmail(email) ? "Enter a valid email address."
    : !username.trim() ? (setup ? "Enter a user name." : "Enter your user name or email.")
    : setup && !name.trim() ? "Enter your first name."
    : setup && password.length < MIN ? `The password needs at least ${MIN} characters.`
    : setup && password !== again ? "The two passwords are not the same."
    : !password ? "Enter your password." : "";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError("");
    try {
      onDone(first ? await authClient.setup(username, password, name, email)
        : joining ? await authClient.signup(username, password, name, email) : await authClient.login(username, password));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in did not work.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="home home--start" data-testid="sign-in">
      <form className="signin" onSubmit={(e) => void submit(e)} aria-labelledby="signin-h">
        <button type="button" className="home__back" onClick={onBack}>‹ Home</button>
        <h2 id="signin-h" className="home__starth">{first ? "Create the administrator account" : joining ? "Create your account" : "Sign in"}</h2>
        <p className="home__lead">
          {first
            ? "This installation has no accounts yet. The first account is the administrator, who registers the other engineers."
            : joining ? "Your account is yours alone: the projects you create with it, their documents and their generated files are kept under it, and other engineers do not see them."
            : signup ? "Use your account. You see your own projects." : "Use the account your administrator gave you. You see your own projects."}
        </p>
        {setup && (
          <label className="signin__f">
            <span>Email</span>
            <input className="wiz__input" type="email" autoComplete="email" autoFocus spellCheck={false} value={email}
              onChange={(e) => setEmail(e.target.value)} />
          </label>
        )}
        <label className="signin__f">
          <span>{setup ? "User name" : "User name or email"}</span>
          <input className="wiz__input" aria-label={setup ? "User name" : "User name or email"} autoComplete="username" autoFocus={!setup}
            spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        {setup && (
          <label className="signin__f">
            <span>First name</span>
            <input className="wiz__input" autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="signin__f">
          <span>Password</span>
          <input className="wiz__input" type="password" aria-label="Password" autoComplete={setup ? "new-password" : "current-password"} value={password}
            onChange={(e) => setPassword(e.target.value)} />
          {setup && <span className="wiz__hint">At least {MIN} characters.</span>}
        </label>
        {setup && (
          <label className="signin__f">
            <span>Password again</span>
            <input className="wiz__input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          </label>
        )}
        {error && <p className="wiz__error" role="alert">{error}</p>}
        <button className="btn btn--primary home__go" type="submit" disabled={busy}>
          {busy ? "One moment…" : setup ? "Create account" : "Sign in"}
        </button>
        {signup && !first && (
          <p className="signin__switch">
            {joining ? "Already have an account?" : "New here?"}{" "}
            <button type="button" className="acct__link" onClick={() => { setJoining(!joining); setError(""); setPassword(""); setAgain(""); }}>
              {joining ? "Sign in" : "Create an account"}
            </button>
          </p>
        )}
      </form>
    </div>
  );
}

/** Shown on the Start screen: who is signed in, sign out, own password, and for the administrator the accounts. */
export function AccountBar({ user, onSignedOut }: { user: User; onSignedOut: () => void }) {
  const [panel, setPanel] = useState<"" | "password" | "users">("");
  const [ai, setAi] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const [f, setF] = useState({ email: "", username: "", name: "", password: "", current: "", next: "" });
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const set = (p: Partial<typeof f>) => setF((c) => ({ ...c, ...p }));
  const run = async (fn: () => Promise<void>, done: string) => {
    setError(""); setNote("");
    try { await fn(); setNote(done); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const open = (p: "password" | "users") => {
    setError(""); setNote("");
    setPanel(panel === p ? "" : p);
    if (p === "users" && panel !== p) void authClient.users().then(setUsers).catch(() => setUsers([]));
  };

  return (
    <div className="acct">
      <div className="acct__bar">
        <span className="acct__who">Signed in as <strong>{user.name}</strong>{user.role === "admin" ? " (administrator)" : ""}</span>
        {user.role === "admin" && <button type="button" className="acct__link" aria-expanded={panel === "users"} onClick={() => open("users")}>Accounts</button>}
        {user.role === "admin" && <button type="button" className="acct__link" onClick={() => setAi(true)}>AI models and access</button>}
        <button type="button" className="acct__link" aria-expanded={panel === "password"} onClick={() => open("password")}>Change password</button>
        <button type="button" className="acct__link" onClick={() => void authClient.logout().finally(onSignedOut)}>Sign out</button>
      </div>

      {panel === "password" && (
        <form className="acct__panel" onSubmit={(e) => { e.preventDefault(); void run(async () => { await authClient.changePassword(f.current, f.next); set({ current: "", next: "" }); }, "Password changed."); }}>
          <label className="signin__f"><span>Current password</span>
            <input className="wiz__input" type="password" autoComplete="current-password" value={f.current} onChange={(e) => set({ current: e.target.value })} /></label>
          <label className="signin__f"><span>New password</span>
            <input className="wiz__input" type="password" autoComplete="new-password" value={f.next} onChange={(e) => set({ next: e.target.value })} /></label>
          <button className="btn btn--sm" type="submit" disabled={!f.current || f.next.length < MIN}>Change password</button>
        </form>
      )}

      {panel === "users" && (
        <div className="acct__panel">
          <ul className="acct__users" aria-label="Accounts">
            {users.map((u) => (
              <li key={u.username}>
                <span><strong>{u.name}</strong> <code>{u.username}</code>{u.email ? ` · ${u.email}` : ""}{u.role === "admin" ? " · administrator" : ""}</span>
                {u.username !== user.username && (
                  <button type="button" className="acct__link" aria-label={`Remove ${u.username}`}
                    onClick={() => void run(async () => { await authClient.removeUser(u.username); setUsers(await authClient.users()); }, `${u.username} removed. Their projects stay, visible to you.`)}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
          <form className="acct__add" onSubmit={(e) => { e.preventDefault(); void run(async () => { await authClient.addUser(f.username, f.password, f.name, f.email); set({ email: "", username: "", name: "", password: "" }); setUsers(await authClient.users()); }, "Account added. Give the engineer the user name and password."); }}>
            <label className="signin__f"><span>Email</span>
              <input className="wiz__input" aria-label="New user's email" type="email" spellCheck={false} autoComplete="off" value={f.email} onChange={(e) => set({ email: e.target.value })} /></label>
            <label className="signin__f"><span>User name</span>
              <input className="wiz__input" aria-label="New user name" spellCheck={false} autoComplete="off" value={f.username} onChange={(e) => set({ username: e.target.value })} /></label>
            <label className="signin__f"><span>First name</span>
              <input className="wiz__input" aria-label="New user's first name" autoComplete="off" value={f.name} onChange={(e) => set({ name: e.target.value })} /></label>
            <label className="signin__f"><span>First password</span>
              <input className="wiz__input" aria-label="First password" type="password" autoComplete="new-password" value={f.password} onChange={(e) => set({ password: e.target.value })} /></label>
            <button className="btn btn--sm" type="submit" disabled={!isEmail(f.email) || !f.username.trim() || !f.name.trim() || f.password.length < MIN}>Add engineer</button>
          </form>
        </div>
      )}
      {note && <p className="acct__note" role="status">{note}</p>}
      {error && <p className="wiz__error" role="alert">{error}</p>}
      {ai && <AgentAdmin onClose={() => setAi(false)} />}
    </div>
  );
}
