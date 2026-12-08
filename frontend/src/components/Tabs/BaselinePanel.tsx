import { useEffect, useState } from "react";
import {
  baselinesClient, isState, STAGE_LABEL, type Baseline, type BaselineState, type Diff, type FrozenFile, type StageId,
} from "../../api/baselinesClient";
import { SignatureList, SignDialog } from "./SignDialog";
import "./baselines.css";

// System Engineering > Baseline: freezes the live System Engineering draft as a read-only, approved snapshot
// "SYS-BL v<major>.<minor>" in one of the project's milestones. Gate: every System Engineering area before it at
// 100 % (else a waiver, kept on the baseline). In review -> Approved or Rejected by an electronic signature
// (SignDialog); a signed baseline never changes. Each baseline exports as Word or PDF.

const when = (iso: string) => (iso ? iso.replace("T", " ").replace(/:\d\dZ$/, " UTC") : "");

export function DiffView({ diff }: { diff: Diff }) {
  return (
    <div className="bl-diff" data-testid="baseline-diff">
      <p className="bl-note">
        {diff.fromLabel} → {diff.toLabel}: {diff.added} added · {diff.changed} changed · {diff.removed} removed
      </p>
      <div className="bl-impact">
        {(Object.keys(STAGE_LABEL) as StageId[]).map((s) => (
          <div key={s} className={`bl-impact__card ${diff.impact[s]?.count ? "is-hit" : ""}`}>
            <strong>{STAGE_LABEL[s]}</strong>
            <span>{diff.impact[s]?.count ? `${diff.impact[s].count} item${diff.impact[s].count === 1 ? "" : "s"} affect it` : "Not affected"}</span>
            {Object.entries(diff.impact[s]?.kinds ?? {}).map(([k, n]) => <small key={k}>{k}: {n}</small>)}
          </div>
        ))}
      </div>
      {diff.items.length === 0 ? <p className="bl-note">No differences.</p> : (
        <div className="bl-tablewrap">
          <table className="bl-table" aria-label="Differences">
            <thead><tr><th>Change</th><th>Kind</th><th>Item</th><th>Before</th><th>After</th><th>Affects</th></tr></thead>
            <tbody>
              {diff.items.map((r) => (
                <tr key={r.key}>
                  <td><span className={`bl-chg bl-chg--${r.change}`}>{r.change}</span></td>
                  <td>{r.kindLabel}</td><td>{r.label}</td><td>{r.before}</td><td>{r.after}</td>
                  <td>{r.stages.map((s) => STAGE_LABEL[s].split(" ")[0]).join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CreateForm({ projectId, state, onDone }: { projectId: string; state: BaselineState; onDone: (s: BaselineState) => void }) {
  const firstOpen = state.milestones.find((m) => m.open)?.id ?? "";
  const [milestoneId, setMilestoneId] = useState(state.latestMilestoneId ?? firstOpen);
  const [kind, setKind] = useState<"minor" | "major">("minor");
  const [reason, setReason] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [waiver, setWaiver] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const blocked = !state.gatesOk;
  const submit = async () => {
    setBusy(true); setError("");
    try {
      const r = await baselinesClient.create(projectId, { milestoneId, reason, kind, reviewer, waiver: blocked ? waiver : "" });
      onDone(r.state);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  if (state.milestones.length === 0) {
    return <p className="bl-note">Add the project's milestones in Project setup first: every baseline belongs to one.</p>;
  }
  return (
    <form className="bl-form" aria-label="Create baseline" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <ul className="bl-gates" aria-label="System Engineering gates">
        {state.gates.map((g) => (
          <li key={g.area} className={g.ok ? "is-ok" : "is-bad"}>
            <span aria-hidden>{g.ok ? "✓" : "!"}</span> {g.label} <strong>{g.percent}%</strong> <small>{g.text}</small>
          </li>
        ))}
      </ul>
      <div className="bl-grid">
        <label className="bl-field">Milestone
          <select className="bl-input" value={milestoneId} onChange={(e) => setMilestoneId(e.target.value)}>
            <option value="" disabled>Choose…</option>
            {state.milestones.map((m) => (
              <option key={m.id} value={m.id} disabled={!m.open}>{m.name}{m.open ? "" : " (closed: milestones only move forward)"}</option>
            ))}
          </select>
        </label>
        <label className="bl-field">Version
          <select className="bl-input" value={kind} onChange={(e) => setKind(e.target.value as "minor" | "major")}>
            {state.nextVersion.minor === state.nextVersion.major ? (
              <option value="minor">v{state.nextVersion.minor}</option>
            ) : (
              <>
                <option value="minor">v{state.nextVersion.minor} (minor)</option>
                <option value="major">v{state.nextVersion.major} (major)</option>
              </>
            )}
          </select>
        </label>
        <label className="bl-field">Reviewer
          <input className="bl-input" value={reviewer} placeholder="Who approves it" onChange={(e) => setReviewer(e.target.value)} />
        </label>
        <label className="bl-field bl-field--wide">Reason
          <input className="bl-input" value={reason} placeholder="e.g. B-sample freeze for the hardware release" onChange={(e) => setReason(e.target.value)} />
        </label>
        {blocked && (
          <label className="bl-field bl-field--wide">Waiver (System Engineering is not complete)
            <textarea className="bl-input" value={waiver} rows={2} placeholder="Why this baseline is taken anyway; kept on the baseline"
              onChange={(e) => setWaiver(e.target.value)} />
          </label>
        )}
      </div>
      {state.reprogramming?.warning && (
        <p className="bl-waiver" data-testid="baseline-reprog-warning"><strong>Reprogramming:</strong> {state.reprogramming.warning} The
          baseline can still be taken; K-Flash shows the procedure as not customer-approved.</p>
      )}
      {error && <p className="bl-error" role="alert">{error}</p>}
      <button type="submit" className="bl-btn bl-btn--primary"
        disabled={busy || !milestoneId || !reason.trim() || (blocked && !waiver.trim()) || !!state.inReview}>
        Create SYS-BL v{kind === "major" ? state.nextVersion.major : state.nextVersion.minor}
      </button>
      {state.inReview && <p className="bl-note">A baseline is in review: approve or reject it before taking the next one.</p>}
    </form>
  );
}

const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n} B`);

/** The requirement documents and network files the baseline froze: read-only copies to open or download. */
function FrozenFiles({ projectId, baselineId }: { projectId: string; baselineId: string }) {
  const [rows, setRows] = useState<FrozenFile[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    baselinesClient.files(projectId, baselineId).then((r) => { if (alive) setRows(Array.isArray(r) ? r : []); })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [projectId, baselineId]);
  if (error) return <p className="bl-error" role="alert">{error}</p>;
  if (!rows) return <p className="bl-note">Loading the frozen files…</p>;
  if (rows.length === 0) return <p className="bl-note">This baseline kept no document or network file.</p>;
  return (
    <ul className="bl-files" aria-label={`Frozen files of ${baselineId}`}>
      {rows.map((f) => (
        <li key={`${f.kind}:${f.name}:${f.sha256}`}>
          <span className="bl-tag">{f.kind === "document" ? "Document" : (f.fileKind || "network").toUpperCase()}</span>
          <span className="bl-files__name">{f.name}</span>
          <small className="bl-files__meta">{[f.detail, size(f.size), `sha256 ${f.sha256.slice(0, 12)}…`].filter(Boolean).join(" · ")}</small>
          {f.available ? (
            <span className="bl-files__acts">
              <a className="bl-link" href={baselinesClient.fileUrl(projectId, baselineId, f.sha256, true)} target="_blank" rel="noreferrer">Open</a>
              <a className="bl-link" href={baselinesClient.fileUrl(projectId, baselineId, f.sha256)} download={f.name}>Download</a>
            </span>
          ) : <small className="bl-files__meta">copy missing</small>}
        </li>
      ))}
    </ul>
  );
}

function BaselineRow({ b, projectId, onState, onCompare }: {
  b: Baseline; projectId: string; onState: (s: BaselineState) => void; onCompare: (b: Baseline) => void;
}) {
  const [showFiles, setShowFiles] = useState(false);
  const [signing, setSigning] = useState(false);
  const status = b.status === "review" ? "In review" : b.status === "rejected" ? "Rejected" : b.superseded ? "Approved · superseded" : "Approved";
  return (
    <li className="bl-bl" data-testid={`baseline-${b.id}`}>
      <div className="bl-bl__top">
        <strong className="bl-bl__label">{b.label}</strong>
        <span className="bl-tag">{b.milestone || "—"}</span>
        <span className={`bl-status bl-status--${b.status}`}>{status}</span>
        {b.latest && <span className="bl-tag bl-tag--latest">Latest</span>}
        {b.usedBy.map((s) => <span key={s} className="bl-tag bl-tag--stage">{STAGE_LABEL[s]}</span>)}
      </div>
      <p className="bl-bl__meta">
        {b.reason}. Created {when(b.createdAt)}{b.createdBy ? ` by ${b.createdBy}` : ""}{b.reviewer ? ` · reviewer ${b.reviewer}` : ""}
        {b.approvedAt ? ` · approved ${when(b.approvedAt)} by ${b.approvedBy}` : ""}
        {b.rejectedAt ? ` · rejected ${when(b.rejectedAt)} by ${b.rejectedBy}` : ""} · {b.itemCount} items frozen
      </p>
      {b.rejectReason && <p className="bl-waiver"><strong>Rejected:</strong> {b.rejectReason}</p>}
      <SignatureList projectId={projectId} baseline={b} />
      {b.waiver && <p className="bl-waiver"><strong>Waiver:</strong> {b.waiver}</p>}
      {b.reprogramming && b.reprogramming.status !== "none" && (
        <p className={b.reprogramming.warning ? "bl-waiver" : "bl-bl__meta"} data-testid={`baseline-reprog-${b.id}`}>
          <strong>Reprogramming:</strong> {b.reprogramming.text}{b.reprogramming.warning ? ` · ${b.reprogramming.warning}` : ""}
        </p>
      )}
      <div className="bl-row">
        {b.status === "review" && <button type="button" className="bl-btn bl-btn--primary" onClick={() => setSigning(true)}>Sign…</button>}
        <button type="button" className="bl-btn" onClick={() => onCompare(b)}>Compare with the draft</button>
        <button type="button" className="bl-btn" aria-expanded={showFiles} onClick={() => setShowFiles((v) => !v)}>
          {showFiles ? "Hide frozen files" : "Frozen files"}
        </button>
        <a className="bl-btn" href={baselinesClient.exportUrl(projectId, b.id, "docx")} download>Export Word</a>
        <a className="bl-btn" href={baselinesClient.exportUrl(projectId, b.id, "pdf")} download>Export PDF</a>
      </div>
      {signing && <SignDialog projectId={projectId} baseline={b} onClose={() => setSigning(false)} onDone={(s) => { setSigning(false); onState(s); }} />}
      {showFiles && <FrozenFiles projectId={projectId} baselineId={b.id} />}
    </li>
  );
}

export function BaselinePanel({ projectId, onOpen }: { projectId: string; onOpen?: (area: string) => void }) {
  const [state, setState] = useState<BaselineState | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("draft");
  const [diff, setDiff] = useState<Diff | null>(null);

  useEffect(() => {
    let alive = true;
    baselinesClient.get(projectId).then((s) => { if (alive && isState(s)) setState(s); }).catch((e) => { if (alive) setError(String(e.message || e)); });
    return () => { alive = false; };
  }, [projectId]);

  const compare = async (a: string, b: string) => {
    setFrom(a); setTo(b); setError("");
    try { setDiff(await baselinesClient.compare(projectId, a, b)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  if (!state) return <section className="bl" aria-busy="true">{error ? <p className="bl-error">{error}</p> : <p className="bl-note">Loading baselines…</p>}</section>;
  const ch = state.draftChangedSinceLatest;
  return (
    <section className="bl" data-testid="baseline-panel">
      <header className="bl-head">
        <div>
          <h2 className="bl-title">Baseline</h2>
          <p className="bl-note">
            System Engineering stays a live draft. A baseline freezes it as a read-only, approved snapshot that Hardware
            Design, Software Design and V&amp;V work on.
          </p>
        </div>
        <button type="button" className="bl-btn bl-btn--primary" onClick={() => setCreating((v) => !v)} aria-expanded={creating}
          disabled={state.milestones.length === 0}>
          {creating ? "Close" : "Create baseline"}
        </button>
      </header>

      {/* every baseline belongs to a milestone, and milestones are made in Project setup (KARNEX, 2026-12-08) */}
      {state.milestones.length === 0 && (
        <div className="bl-card bl-nomilestone" role="note" aria-label="No milestone yet">
          <p className="bl-note">
            No milestone yet. Every baseline belongs to one of the project's milestones, and milestones are created in
            Project setup. Create one there, then come back to create the baseline.
          </p>
          {onOpen && <button type="button" className="bl-btn bl-btn--primary" onClick={() => onOpen("setup")}>Go to Project setup</button>}
        </div>
      )}

      <div className={`bl-draft ${ch?.any ? "is-changed" : ""}`} data-testid="draft-status">
        {!ch ? "No baseline yet: the live draft has not been frozen."
          : ch.any ? <>The live draft changed since {ch.label}: {ch.added} added, {ch.changed} changed, {ch.removed} removed.{" "}
            <button type="button" className="bl-link" onClick={() => compare(ch.since, "draft")}>See the changes</button></>
            : <>The live draft is the same as {ch.label}.</>}
      </div>

      {creating && <div className="bl-card"><CreateForm projectId={projectId} state={state} onDone={(s) => { setState(s); setCreating(false); }} /></div>}
      {error && <p className="bl-error" role="alert">{error}</p>}

      {state.baselines.length === 0 ? <p className="bl-empty">No baselines yet.</p> : (
        <ul className="bl-list" aria-label="Baselines">
          {state.baselines.map((b) => <BaselineRow key={b.id} b={b} projectId={projectId} onState={setState} onCompare={(x) => compare(x.id, "draft")} />)}
        </ul>
      )}

      {state.baselines.length > 0 && (
        <div className="bl-card">
          <h3>Compare</h3>
          <div className="bl-row">
            <select className="bl-input" aria-label="Compare from" value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">From…</option>
              {state.baselines.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select>
            <select className="bl-input" aria-label="Compare to" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="draft">Live draft</option>
              {state.baselines.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select>
            <button type="button" className="bl-btn" disabled={!from} onClick={() => compare(from, to)}>Compare</button>
          </div>
          {diff && <DiffView diff={diff} />}
        </div>
      )}

      {state.crs.length > 0 && (
        <div className="bl-card">
          <h3>Change requests</h3>
          <ul className="bl-crs">
            {state.crs.map((c) => (
              <li key={c.id}><strong>{c.id}</strong> {STAGE_LABEL[c.stage]}: {c.fromLabel || "none"} → {c.toLabel}. {c.reason} <small>{c.by} · {when(c.at)}</small></li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
