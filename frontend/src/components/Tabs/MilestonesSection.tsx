import { useEffect, useState } from "react";
import { baselinesClient, isState, type BaselineState, type Milestone, type MilestoneStatus } from "../../api/baselinesClient";
import "./baselines.css";

// Project setup > Milestones: the project's ordered milestones (A-sample, B-sample, C-sample, SOP …) that System
// Engineering baselines belong to. Milestones only move forward: once a milestone holds a baseline, the ones before
// it are closed for new baselines, and a milestone with baselines can be neither moved nor deleted.

const STATUSES: MilestoneStatus[] = ["planned", "active", "closed"];

function Row({ m, i, list, latest, busy, onPatch, onDelete }: {
  m: Milestone; i: number; list: Milestone[]; latest: number; busy: boolean;
  onPatch: (patch: { name?: string; date?: string; status?: MilestoneStatus; order?: number }) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(m.name);
  useEffect(() => setName(m.name), [m.name]);
  const canUp = !m.locked && i - 1 > latest;
  const canDown = !m.locked && i < list.length - 1 && !list[i + 1].locked;
  return (
    <li className={`bl-ms bl-ms--${m.status}`} data-testid={`milestone-${m.name}`}>
      <span className="bl-ms__no">{i + 1}</span>
      <input className="bl-input bl-ms__name" aria-label={`Name of milestone ${i + 1}`} value={name} disabled={busy}
        onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== m.name && onPatch({ name: name.trim() })} />
      <input className="bl-input bl-ms__date" type="date" aria-label={`Date of ${m.name}`} value={m.date} disabled={busy}
        onChange={(e) => onPatch({ date: e.target.value })} />
      <select className="bl-input" aria-label={`Status of ${m.name}`} value={m.status} disabled={busy || (m.status === "closed" && !!m.why && m.why.startsWith("Closed:"))}
        onChange={(e) => onPatch({ status: e.target.value as MilestoneStatus })}>
        {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
      <span className="bl-ms__count">{m.baselines ? `${m.baselines} baseline${m.baselines === 1 ? "" : "s"}` : "no baseline"}</span>
      <span className="bl-ms__acts">
        <button type="button" className="bl-btn bl-btn--icon" aria-label={`Move ${m.name} up`} disabled={busy || !canUp} onClick={() => onPatch({ order: i - 1 })}>↑</button>
        <button type="button" className="bl-btn bl-btn--icon" aria-label={`Move ${m.name} down`} disabled={busy || !canDown} onClick={() => onPatch({ order: i + 1 })}>↓</button>
        <button type="button" className="bl-btn bl-btn--icon" aria-label={`Delete ${m.name}`} disabled={busy || m.locked}
          title={m.locked ? "Has baselines: cannot be deleted" : "Delete"} onClick={onDelete}>✕</button>
      </span>
      {m.why && m.status === "closed" && <small className="bl-ms__why">{m.why}</small>}
    </li>
  );
}

export function MilestonesSection({ projectId }: { projectId: string }) {
  const [state, setState] = useState<BaselineState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [date, setDate] = useState("");

  useEffect(() => {
    let alive = true;
    baselinesClient.get(projectId).then((s) => { if (alive && isState(s)) setState(s); }).catch((e) => { if (alive) setError(String(e.message || e)); });
    return () => { alive = false; };
  }, [projectId]);

  const run = async (fn: () => Promise<BaselineState>) => {
    setBusy(true); setError("");
    try { setState(await fn()); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  const list = state?.milestones ?? [];
  const latest = list.findIndex((m) => m.id === state?.latestMilestoneId);

  return (
    <section className="bl-card" aria-label="Milestones" data-testid="milestones">
      <header className="bl-card__head">
        <h3>Milestones</h3>
        <p className="bl-note">
          The project's milestones, in order. Every System Engineering baseline belongs to one milestone. Milestones
          only move forward: once a milestone holds a baseline, the milestones before it are closed for new baselines,
          and a milestone with baselines cannot be moved or deleted.
        </p>
      </header>
      {error && <p className="bl-error" role="alert">{error}</p>}
      {state && list.length === 0 && (
        <div className="bl-empty">
          <p>No milestones yet.</p>
          <button type="button" className="bl-btn" disabled={busy} onClick={() => run(() => baselinesClient.defaultMilestones(projectId))}>
            Use A-sample, B-sample, C-sample, SOP
          </button>
        </div>
      )}
      {list.length > 0 && (
        <ol className="bl-ms-list">
          {list.map((m, i) => (
            <Row key={m.id} m={m} i={i} list={list} latest={latest} busy={busy}
              onPatch={(p) => run(() => baselinesClient.updateMilestone(projectId, m.id, p))}
              onDelete={() => run(() => baselinesClient.deleteMilestone(projectId, m.id))} />
          ))}
        </ol>
      )}
      {state && (
        <label className="bl-check">
          <input type="checkbox" checked={!!state.settings?.approverDiffers} disabled={busy}
            onChange={(e) => run(() => baselinesClient.setSettings(projectId, { approverDiffers: e.target.checked }))} />
          Approver must differ from the creator (separation of duties for baseline approval)
        </label>
      )}
      {state && (
        <form className="bl-row" onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          void run(async () => { const s = await baselinesClient.addMilestone(projectId, { name: name.trim(), date }); setName(""); setDate(""); return s; });
        }}>
          <input className="bl-input" aria-label="New milestone name" placeholder="New milestone, e.g. DV" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="bl-input" type="date" aria-label="New milestone date" value={date} onChange={(e) => setDate(e.target.value)} />
          <button type="submit" className="bl-btn" disabled={busy || !name.trim()}>Add milestone</button>
        </form>
      )}
    </section>
  );
}
