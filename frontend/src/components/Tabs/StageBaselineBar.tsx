import { useEffect, useState } from "react";
import {
  baselinesClient, isState, versionKey, type BaselineState, type Diff, type StageId,
} from "../../api/baselinesClient";
import { DiffView } from "./BaselinePanel";
import "./baselines.css";

// Top of every Hardware Design, Software Design and V&V area: which System Engineering baseline the stage works on
// ("<Milestone> · Working on SYS-BL vX"), a selector (only approved baselines; older ones "cannot go back"), a
// banner when a newer approved baseline exists (see the impact, adopt it as a change request). The stage's AI and
// generators read that baseline, never the live draft. Without a baseline: "No approved baseline yet".

export function StageBaselineBar({ projectId, stage, onOpenBaseline, onChanged }: {
  projectId: string; stage: StageId; onOpenBaseline: () => void;
  /** the stage now works on another baseline: the screens below read it again (features, requirements, signals) */
  onChanged?: (baselineId: string) => void;
}) {
  const [state, setState] = useState<BaselineState | null>(null);
  const [pick, setPick] = useState("");
  const [reason, setReason] = useState("");
  const [diff, setDiff] = useState<Diff | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    baselinesClient.get(projectId).then((s) => { if (alive && isState(s)) setState(s); }).catch(() => undefined);
    return () => { alive = false; };
  }, [projectId]);

  if (!state) return null;
  const st = state.stages[stage];
  const approved = state.baselines.filter((b) => b.status === "approved");
  const cur = approved.find((b) => b.id === st?.baselineId) ?? null;

  if (approved.length === 0) {
    return (
      <div className="bl-stage bl-stage--none" data-testid="stage-baseline">
        <span>No approved baseline yet: this stage works on the live System Engineering draft.</span>
        <button type="button" className="bl-link" onClick={onOpenBaseline}>Open Baseline</button>
      </div>
    );
  }

  const select = async (id: string) => {
    setBusy(true); setError("");
    try {
      const r = await baselinesClient.selectStage(projectId, stage, id, reason);
      setState(r.state); setPick(""); setReason(""); setDiff(null);
      onChanged?.(id);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const impact = async (id: string) => {
    setError("");
    try { setDiff(await baselinesClient.compare(projectId, cur ? cur.id : id, id)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const target = pick || st?.newer || "";
  const needsReason = !!cur;

  return (
    <div className="bl-stage" data-testid="stage-baseline">
      <div className="bl-row">
        <span className="bl-chip" data-testid="stage-baseline-chip">
          {cur ? <>{st.milestone || "—"} · Working on <strong>{cur.label}</strong></> : <>No baseline selected: working on the live draft</>}
        </span>
        <select className="bl-input" aria-label="Baseline this stage works on" value={pick || cur?.id || ""} disabled={busy}
          onChange={(e) => { setPick(e.target.value === cur?.id ? "" : e.target.value); setDiff(null); }}>
          {!cur && <option value="">Choose a baseline…</option>}
          {approved.map((b) => {
            const back = !!cur && versionKey(b.version) < versionKey(cur.version);
            return <option key={b.id} value={b.id} disabled={back}>{b.label} · {b.milestone}{back ? " (cannot go back)" : ""}</option>;
          })}
        </select>
        {!cur && pick && (
          <button type="button" className="bl-btn bl-btn--primary" disabled={busy} onClick={() => select(pick)}>Work on {approved.find((b) => b.id === pick)?.label}</button>
        )}
      </div>
      {cur && st.newer && !pick && (
        <p className="bl-banner" role="status">
          A newer approved baseline exists: <strong>{st.newerLabel}</strong>.{" "}
          <button type="button" className="bl-link" onClick={() => { setPick(st.newer!); void impact(st.newer!); }}>See the impact and adopt</button>
        </p>
      )}
      {cur && target && pick && (
        <div className="bl-adopt">
          <button type="button" className="bl-link" onClick={() => impact(target)}>See the impact</button>
          <input className="bl-input bl-adopt__reason" aria-label="Reason for the change request" placeholder="Reason (recorded as a change request)"
            value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="button" className="bl-btn bl-btn--primary" disabled={busy || (needsReason && !reason.trim())} onClick={() => select(target)}>
            Adopt as change request
          </button>
          <button type="button" className="bl-btn" onClick={() => { setPick(""); setDiff(null); }}>Cancel</button>
        </div>
      )}
      {diff && <DiffView diff={diff} />}
      {error && <p className="bl-error" role="alert">{error}</p>}
    </div>
  );
}
