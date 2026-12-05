// Sign-in: accounts, the session, and (for the administrator) the other accounts.
const BASE = "/api/auth";

export interface User { username: string; name: string; email?: string; role: "admin" | "engineer" }
export interface AuthStatus { enabled: boolean; setupNeeded: boolean; signupOpen?: boolean; user: User | null }

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = "";
    try { detail = (await r.json()).detail ?? ""; } catch { /* no JSON */ }
    throw new Error(detail || `Request failed (${r.status}).`);
  }
  return (r.status === 204 ? undefined : await r.json()) as T;
}
const post = (path: string, body?: unknown) => fetch(`${BASE}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
});

export const authClient = {
  status: (): Promise<AuthStatus> => fetch(`${BASE}/status`).then((r) => json<AuthStatus>(r)),
  login: (username: string, password: string): Promise<User> => post("/login", { username, password }).then((r) => json<User>(r)),
  setup: (username: string, password: string, name: string, email: string): Promise<User> =>
    post("/setup", { username, password, name, email }).then((r) => json<User>(r)),
  signup: (username: string, password: string, name: string, email: string): Promise<User> =>
    post("/signup", { username, password, name, email }).then((r) => json<User>(r)),
  logout: (): Promise<void> => {
    // what was kept for a page refresh belongs to the engineer who signs out
    try { window.sessionStorage.clear(); } catch { /* no storage */ }
    try { indexedDB.deleteDatabase("karnexStudio"); } catch { /* no database */ }
    return post("/logout").then((r) => json<void>(r));
  },
  users: (): Promise<User[]> => fetch(`${BASE}/users`).then((r) => json<User[]>(r)),
  addUser: (username: string, password: string, name: string, email: string): Promise<User> =>
    post("/users", { username, password, name, email }).then((r) => json<User>(r)),
  removeUser: (username: string): Promise<void> =>
    fetch(`${BASE}/users/${encodeURIComponent(username)}`, { method: "DELETE" }).then((r) => json<void>(r)),
  changePassword: (current: string, next: string): Promise<void> => post("/password", { current, new: next }).then((r) => json<void>(r)),
};

/** When a session ends while working, any API call answers 401: go back to the home page. */
export function watchSession(onSignedOut: () => void): () => void {
  if (typeof window === "undefined" || typeof window.fetch !== "function") return () => {};
  const original = window.fetch;
  const wrapped: typeof window.fetch = async (...args) => {
    const r = await original(...args);
    const url = typeof args[0] === "string" ? args[0] : args[0] instanceof Request ? args[0].url : String(args[0]);
    if (r.status === 401 && url.includes("/api/") && !url.includes("/api/auth/")) onSignedOut();
    return r;
  };
  window.fetch = wrapped;
  return () => { if (window.fetch === wrapped) window.fetch = original; };
}
