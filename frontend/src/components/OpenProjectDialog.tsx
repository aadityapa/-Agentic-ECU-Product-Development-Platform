import { useEffect, useState } from "react";
import type { ProjectSummary } from "../types/project";
import { projectClient } from "../api/projectClient";

interface Props {
  onOpen: (id: string) => void;
  onCancel: () => void;
  /** Called when a project is deleted; the parent can close it if it was open. */
  onDeleted?: (id: string) => void;
}

// Lists saved projects (also serves "Recent Projects"). Each row can be opened
// or deleted (with a confirm step).
export function OpenProjectDialog({ onOpen, onCancel, onDeleted }: Props) {
  const [items, setItems] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = () =>
    projectClient
      .list()
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    void load();
  }, []);

  const doDelete = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await projectClient.delete(id);
      setItems((prev) => (prev ? prev.filter((p) => p.id !== id) : prev));
      onDeleted?.(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
      setConfirmId(null);
    }
  };

  return (
    <div className="modal__backdrop" onClick={onCancel}>
      <div
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-label="Open project"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="modal__title">Open Existing Project</h3>

        {error && <p className="modal__error">{error}</p>}
        {!items && !error && <p className="modal__muted">Loading…</p>}
        {items && items.length === 0 && (
          <p className="modal__muted">No saved projects yet.</p>
        )}

        {items && items.length > 0 && (
          <ul className="projlist" data-testid="project-list">
            {items.map((p) => (
              <li key={p.id} className="projrow">
                <button className="projlist__item" onClick={() => onOpen(p.id)}>
                  <span className="projlist__name">{p.name}</span>
                  <span className={`badge badge--${p.status}`}>{p.status}</span>
                  <span className="projlist__meta">
                    {p.ecuType ?? "ECU not identified"} ·{" "}
                    {new Date(p.updatedAt).toLocaleString()}
                  </span>
                </button>

                {confirmId === p.id ? (
                  <span className="projrow__confirm">
                    <span className="projrow__ask">Delete?</span>
                    <button
                      className="btn btn--sm btn--danger"
                      disabled={busyId === p.id}
                      onClick={() => doDelete(p.id)}
                    >
                      {busyId === p.id ? "Deleting…" : "Yes"}
                    </button>
                    <button className="btn btn--sm" onClick={() => setConfirmId(null)}>
                      No
                    </button>
                  </span>
                ) : (
                  <button
                    className="projrow__del"
                    title="Delete project"
                    aria-label={`Delete ${p.name}`}
                    onClick={() => setConfirmId(p.id)}
                  >
                    🗑
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="modal__actions">
          <button className="btn" onClick={onCancel}>Close</button>
        </div>
      </div>
    </div>
  );
}
