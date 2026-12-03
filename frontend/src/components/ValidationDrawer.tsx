import { useMemo, useState } from "react";
import type { ResolutionAction, ValidationIssue } from "../types/validation";
import { validationClient } from "../api/validationClient";

// Phase 6 one-issue-at-a-time workflow. Shows a single issue with severity,
// why-it's-a-problem, recommendation and options. Ignoring requires a
// justification (rule: no silent ignore).
export function ValidationDrawer({
  projectId,
  issues,
  onClose,
  onChanged,
}: {
  projectId: string;
  issues: ValidationIssue[];
  onClose: () => void;
  onChanged: (issues: ValidationIssue[]) => void;
}) {
  const [justif, setJustif] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const openIssues = useMemo(
    () => issues.filter((i) => i.resolution.action === "open"),
    [issues],
  );
  const current = openIssues[0];
  const resolvedCount = issues.length - openIssues.length;

  const act = async (action: ResolutionAction) => {
    if (!current) return;
    if ((action === "ignored" || action === "accepted_risk") && !justif.trim()) {
      setError("Enter a justification to ignore or accept the risk.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await validationClient.resolve(projectId, current.id, action, justif.trim() || undefined);
      const refreshed = await validationClient.issues(projectId);
      onChanged(refreshed);
      setJustif("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal__backdrop" onClick={onClose}>
      <div
        className="vdrawer"
        role="dialog"
        aria-modal="true"
        aria-label="Validation"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vdrawer__head">
          <h3 className="vdrawer__title">Validation</h3>
          <span className="vdrawer__count">
            {openIssues.length} open · {resolvedCount} resolved
          </span>
          <button className="vdrawer__close" onClick={onClose} aria-label="Close">×</button>
        </div>

        {error && <p className="vdrawer__error" role="alert">{error}</p>}

        {!current && (
          <div className="vdrawer__done">
            <p>All issues handled.</p>
            {resolvedCount > 0 && (
              <p className="vdrawer__hint">
                Accepted risks and assumptions remain on record.
              </p>
            )}
          </div>
        )}

        {current && (
          <div className="issue">
            <div className="issue__top">
              <span className={`sev sev--${current.severity}`}>{current.severity}</span>
              <span className="issue__rule">{current.ruleId}</span>
            </div>
            <p className="issue__desc">{current.description}</p>
            <div className="issue__why">
              <span className="issue__label">Why it's a problem</span>
              <p>{current.why}</p>
            </div>
            <div className="issue__rec">
              <span className="issue__label">Recommendation</span>
              <p>{current.recommendation}</p>
            </div>

            <textarea
              className="issue__justif"
              rows={2}
              placeholder="Justification (required to ignore or accept risk)"
              value={justif}
              onChange={(e) => setJustif(e.target.value)}
            />

            <div className="issue__actions">
              <button className="btn btn--primary" disabled={busy} onClick={() => act("accepted_recommendation")}>
                Accept recommendation
              </button>
              <button className="btn" disabled={busy} onClick={() => act("modified")}>
                Mark modified
              </button>
              <button className="btn" disabled={busy} onClick={() => act("deferred")}>
                Defer
              </button>
              <button className="btn btn--warn" disabled={busy} onClick={() => act("ignored")}>
                Ignore with justification
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
