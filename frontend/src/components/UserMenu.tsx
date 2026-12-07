import { useEffect, useRef, useState } from "react";
import { authClient, type User } from "../api/authClient";

export interface UserMenuItem { label: string; onClick: () => void; pressed?: boolean }

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Who is signed in, top right on every screen: a button with the name that opens a menu with Sign out. */
export function UserMenu({ user, items = [], onSignedOut }: {
  user: User;
  /** more entries above Sign out (the Start screen adds the account settings) */
  items?: UserMenuItem[];
  /** after the session is ended on the server; the default reloads to the home page */
  onSignedOut?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const role = user.role === "admin" ? "Administrator" : "Engineer";
  const signOut = () => {
    setOpen(false);
    void authClient.logout().catch(() => undefined).finally(() => {
      if (onSignedOut) onSignedOut();
      else window.location.reload();
    });
  };

  return (
    <div className="umenu" ref={ref}>
      <button type="button" className="umenu__btn" aria-haspopup="menu" aria-expanded={open}
        aria-label={`Signed in as ${user.name}`} title={`Signed in as ${user.name} (${role.toLowerCase()})`}
        onClick={() => setOpen(!open)}>
        <span className="umenu__avatar" aria-hidden>{initials(user.name)}</span>
        <span className="umenu__id">
          <span className="umenu__name">{user.name}</span>
          <span className="umenu__role">{role}</span>
        </span>
        <span className="umenu__caret" aria-hidden>▾</span>
      </button>
      {open && (
        <div className="umenu__pop" role="menu" aria-label="Account">
          <div className="umenu__head">
            <span className="umenu__avatar umenu__avatar--lg" aria-hidden>{initials(user.name)}</span>
            <span className="umenu__id">
              <strong>{user.name}</strong>
              <span className="umenu__sub">{user.email || user.username}</span>
              <span className="umenu__sub">{role}</span>
            </span>
          </div>
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" className="umenu__item"
              onClick={() => { setOpen(false); it.onClick(); }}>{it.label}</button>
          ))}
          <button type="button" role="menuitem" className="umenu__item umenu__item--out" onClick={signOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}

/** The signed-in user, asked of the server once; null without sign-in (or before it answers). */
export function useSignedInUser(): User | null {
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    let alive = true;
    try {
      authClient.status().then((s) => { if (alive) setUser(s.enabled ? s.user : null); }).catch(() => undefined);
    } catch { /* no server */ }
    return () => { alive = false; };
  }, []);
  return user;
}

/** For the bars of the other screens: shows the menu only when someone is signed in. */
export function SignedInUser() {
  const user = useSignedInUser();
  return user ? <UserMenu user={user} /> : null;
}
