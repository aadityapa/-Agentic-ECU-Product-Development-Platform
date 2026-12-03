import { useProject } from "../state/projectStore";

// Notification + validation indicators. Surfaces API errors, busy state,
// and a validation placeholder.
export function NotificationBar() {
  const { busy, error, clearError, project } = useProject();

  return (
    <div className="notifbar" data-testid="notif-bar">
      <div className="notifbar__left">
        {busy && <span className="chip chip--busy">Working…</span>}
        {error && (
          <span className="chip chip--error" role="alert">
            {error}
            <button className="chip__close" onClick={clearError} aria-label="Dismiss">
              ×
            </button>
          </span>
        )}
        {!busy && !error && (
          <span className="chip chip--ok">Ready</span>
        )}
      </div>

      <div className="notifbar__right">
        <span className="chip chip--muted" title="Project validation status">
          Validation: {project ? "not run" : "—"}
        </span>
      </div>
    </div>
  );
}
