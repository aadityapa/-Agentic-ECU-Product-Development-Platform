// Software requirements (Software Design, ASPICE SWE.1) (KARNEX, 2026-12-08: "Let's implement the Software Requirement").
// The software requirements of Software Design's baseline grouped by feature: those generated from the requirements
// accepted for development in System specification analysis, each traced to its feature requirement and system
// requirement, and the derived ones the engineer adds with a rationale. Each goes Draft -> Reviewed -> Approved (password
// again, or the name with sign-in off; with sign-in on the approver is not the reviewer). Every field can be edited, with
// a reason, and the edit sends it back to Draft (RequirementEditor.tsx), with its history and compares.
// Export as Word or PDF. Server: app/api/sw_requirements.py.

import { useCallback, useEffect, useState } from "react";
import type { Project } from "../../types/project";
import { authClient } from "../../api/authClient";
import { swRequirementsClient, type SwrFeature, type SwrRow, type SwrView } from "../../api/swRequirementsClient";
import { ConflictPanel, History, RequirementEditor } from "./RequirementEditor";
import "../SpecAnalysis/specAnalysis.css";
import "./swRequirements.css";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function StatusPill({ r }: { r: SwrRow }) {
  if (r.orphan && !r.parentQuestion) return <span className="ssa-pill is-err">Parent no longer accepted</span>;
  if (r.parentQuestion) return <span className="ssa-pill is-warn">Waiting for System Engineering · {r.parentQuestion}</span>;
  if (r.conflict.length) return <span className="ssa-pill is-warn">Suspect · Generate changed it after your edit, compare below</span>;
  if (r.suspect) return <span className="ssa-pill is-warn">Suspect · the system requirement changed, generate again</span>;
  if (r.status === "approved") return <span className="ssa-pill is-ok">Approved{r.approvedBy ? ` · ${r.approvedBy}` : ""}</span>;
  if (r.status === "reviewed") return <span className="ssa-pill is-acc">Reviewed{r.reviewedBy ? ` · ${r.reviewedBy}` : ""}</span>;
  return <span className="ssa-pill">{r.changed ? "Draft · changed since review" : "Draft"}</span>;
}

function ApproveForm({ count, label, busy, onApprove, onCancel }: {
  count: string; label: string; busy: boolean; onApprove: (who: { password?: string; name?: string }) => void; onCancel: () => void;
}) {
  const [signIn, setSignIn] = useState<{ enabled: boolean; name: string } | null>(null);
  const [secret, setSecret] = useState("");
  useEffect(() => {
    let alive = true;
    authClient.status().then((s) => { if (alive) setSignIn({ enabled: !!s.enabled, name: s.user?.name || s.user?.username || "" }); })
      .catch(() => { if (alive) setSignIn({ enabled: false, name: "" }); });
    return () => { alive = false; };
  }, []);
  return (
    <div className="swr-approve" role="group" aria-label="Approve software requirements">
      <span>Approve {count}{label ? ` for ${label}` : ""}.{signIn?.enabled ? " With sign-in on, the reviewer of a requirement does not approve it." : ""}</span>
      {signIn && (signIn.enabled
        ? <input type="password" aria-label="Password" placeholder={`Password (${signIn.name || "signed-in user"})`} autoComplete="current-password"
            value={secret} onChange={(e) => setSecret(e.target.value)} />
        : <input aria-label="Your name" placeholder="Your name (sign-in is off)" maxLength={80} value={secret} onChange={(e) => setSecret(e.target.value)} />)}
      <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={busy || !secret.trim()}
        onClick={() => onApprove(signIn?.enabled ? { password: secret } : { name: secret })}>Approve</button>
      <button type="button" className="ssa-btn ssa-btn--sm" onClick={onCancel}>Cancel</button>
    </div>
  );
}

function Row({ r, view, signals, busy, run, projectId, onApprove, onOpenParent }: {
  r: SwrRow; view: SwrView; signals: SwrFeature["signals"]; busy: boolean; projectId: string;
  run: (fn: () => Promise<SwrView>) => Promise<boolean>; onApprove: (ids: string[]) => void; onOpenParent?: () => void;
}) {
  const [edit, setEdit] = useState(false);
  const [history, setHistory] = useState(false);
  const blocked = r.orphan || r.suspect || !!r.missingFeature;
  return (
    <li className={`swr-row is-${r.status}`} aria-label={r.id}>
      <div className="ssa-req__top">
        <b className="ssa-mono">{r.id}</b>
        {r.source === "derived" ? <span className="ssa-pill is-acc">Derived</span>
          : onOpenParent
            // the link back to the system requirement it was confirmed from (KARNEX, 2026-12-09)
            ? <button type="button" className="ssa-tc" title="Open the system requirement in System specification analysis" onClick={onOpenParent}>
                ↑ {r.parentId}{r.sysRef ? ` · ↑ ${r.sysRef}` : ""}</button>
            : <span className="ssa-src">↑ {r.parentId}{r.sysRef ? ` · ↑ ${r.sysRef}` : ""}</span>}
        {r.edited && <span className="ssa-pill is-acc" title={`Edited: ${r.overridden.join(", ")}`}>Generated · edited</span>}
        {r.asil && <span className="ssa-pill">{r.asil}</span>}
        <span className="ssa-pill">{r.type}</span>
        <span className="ssa-grow" />
        <StatusPill r={r} />
      </div>
      {edit ? <RequirementEditor r={r} view={view} signals={signals} busy={busy} projectId={projectId} run={run} onClose={() => setEdit(false)} />
        : <p className="swr-text">{r.text}{r.edited && r.overridden.includes("text") && <span className="ssa-src"> (edited)</span>}</p>}
      {r.source === "derived" && !edit && <p className="ssa-src">Rationale: {r.rationale}</p>}
      {!edit && (
        <>
          <p className="ssa-src swr-alloc" aria-label={`Allocation of ${r.id}`}>
            {r.swc || "No SWC"}{r.runnable ? ` · ${r.runnable}` : ""}{r.periodMs ? ` · ${r.periodMs} ms` : ""}
            {r.ports.length ? ` · ports ${r.ports.map((p) => p.port).join(", ")}` : ""}{r.dem.length ? ` · ${r.dem.join(", ")}` : ""}
          </p>
          <p className="ssa-src" aria-label={`Verification of ${r.id}`}>
            Verified by {r.verification}{r.criterion ? `: ${r.criterion}` : ""}{r.priority ? ` · ${r.priority} priority` : ""}
          </p>
        </>
      )}
      {!edit && r.conflict.length > 0 && <ConflictPanel r={r} busy={busy} projectId={projectId} run={run} />}
      {!edit && (
        <div className="swr-actions">
          <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy} onClick={() => setEdit(true)}>Edit</button>
          <button type="button" className="ssa-btn ssa-btn--sm" aria-expanded={history} onClick={() => setHistory(!history)}>
            History{r.versions.length ? ` (${r.versions.length})` : ""}</button>
          {r.status === "draft" && <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy || blocked}
            onClick={() => void run(() => swRequirementsClient.review(projectId, [r.id]))}>Mark reviewed</button>}
          {r.status === "reviewed" && <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={busy}
            onClick={() => onApprove([r.id])}>Approve</button>}
          {r.status !== "draft" && <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy}
            onClick={() => void run(() => swRequirementsClient.reopen(projectId, [r.id]))}>Reopen</button>}
          {r.source === "derived" && r.status !== "approved" && <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy}
            onClick={() => void run(() => swRequirementsClient.remove(projectId, r.id))}>Delete</button>}
        </div>
      )}
      {!edit && history && <History r={r} />}
    </li>
  );
}

function AddDerived({ f, busy, projectId, run }: { f: SwrFeature; busy: boolean; projectId: string; run: (fn: () => Promise<SwrView>) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [why, setWhy] = useState("");
  if (!open) return <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy || !f.code} onClick={() => setOpen(true)}>Add derived requirement</button>;
  return (
    <div className="swr-edit" role="group" aria-label={`New derived requirement of ${f.name}`}>
      <textarea aria-label="Requirement" rows={2} placeholder="The software shall …" value={text} onChange={(e) => setText(e.target.value)} />
      <textarea aria-label="Rationale" rows={2} placeholder="Why the software needs it without a system requirement (timing, diagnostics, safety mechanism …)"
        value={why} onChange={(e) => setWhy(e.target.value)} />
      <div className="swr-actions">
        <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={busy || !text.trim() || !why.trim()}
          onClick={() => void run(() => swRequirementsClient.addDerived(projectId, { feature: f.code, text, rationale: why }))
            .then((ok) => { if (ok) { setOpen(false); setText(""); setWhy(""); } })}>Add</button>
        <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

const SEEN = new Map<string, SwrView>();
export const forgetSeenSwRequirements = () => SEEN.clear();

export function SwRequirementsArea({ project, onOpenTab }: { project: Project; onOpenTab?: (tab: string) => void }) {
  // the last list shown per project: opening the stage again shows it at once while it is read again (KARNEX, 2026-12-09)
  const [view, setView] = useState<SwrView | null>(() => SEEN.get(project.id) ?? null);
  useEffect(() => { if (view) SEEN.set(project.id, view); }, [view, project.id]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [approving, setApproving] = useState<string[] | null | undefined>(undefined);
  const [filter, setFilter] = useState<"" | "draft" | "reviewed" | "approved">("");

  const load = useCallback(() => {
    setError("");
    swRequirementsClient.get(project.id).then(setView).catch((e) => setError(msg(e)));
  }, [project.id]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<SwrView>): Promise<boolean> => {
    setBusy(true); setError("");
    try { setView(await fn()); return true; } catch (e) { setError(msg(e)); return false; } finally { setBusy(false); }
  };

  if (!view) return error ? <p className="ssa-error" role="alert">{error}</p> : <p className="ssa-src">Reading the software requirements…</p>;
  const s = view.summary;
  const draftsReady = view.features.flatMap((f) => f.requirements).filter((r) => r.status === "draft" && !r.orphan && !r.suspect && !r.missingFeature);
  return (
    <div className="swr" data-testid="sw-requirements">
      <p className="ssa-review" aria-label="Software requirement status">
        <b>{s.total}</b> software requirements{view.baselineLabel ? ` from ${view.baselineLabel}` : ""} · <b>{s.draft}</b> draft · <b>{s.reviewed}</b> reviewed ·{" "}
        <b>{s.approved}</b> approved · <b>{s.derived}</b> derived{s.suspect ? <> · <b>{s.suspect}</b> suspect</> : null}
      </p>
      <div className="swr-bar">
        <label className="ssa-src">Show{" "}
          <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="">All</option><option value="draft">Draft</option><option value="reviewed">Reviewed</option><option value="approved">Approved</option>
          </select>
        </label>
        <span className="ssa-grow" />
        <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy || !draftsReady.length}
          onClick={() => void run(() => swRequirementsClient.review(project.id, draftsReady.map((r) => r.id)))}>Mark all drafts reviewed ({draftsReady.length})</button>
        <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={busy || !s.reviewed} onClick={() => setApproving(null)}>
          Approve all reviewed ({s.reviewed})</button>
        <a className="ssa-btn ssa-btn--sm" href={swRequirementsClient.exportUrl(project.id, "docx")} download>Export Word</a>
        <a className="ssa-btn ssa-btn--sm" href={swRequirementsClient.exportUrl(project.id, "pdf")} download>Export PDF</a>
      </div>
      {approving !== undefined && (
        <ApproveForm count={approving ? approving.join(", ") : `${s.reviewed} reviewed software requirements`} label={view.baselineLabel} busy={busy}
          onCancel={() => setApproving(undefined)}
          onApprove={(who) => void run(() => swRequirementsClient.approve(project.id, approving, who)).then((ok) => ok && setApproving(undefined))} />
      )}
      {error && <p className="ssa-error" role="alert">{error}</p>}
      {view.empty && (
        <p className="ssa-empty" role="status">{view.empty}{" "}
          {onOpenTab && <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => onOpenTab("swspec")}>Open System specification analysis</button>}
        </p>
      )}
      {view.features.filter((f) => f.requirements.length || f.accepted).map((f) => {
        const rows = f.requirements.filter((r) => !filter || r.status === filter);
        return (
          <section key={f.code || "lost"} className="ssa-card swr-feat" aria-label={`Software requirements of ${f.name}`}>
            <div className="ssa-card__head">
              <h3>{f.short ? `${f.short} · ` : ""}{f.code} {f.name}</h3>
              <span className="ssa-src">{f.requirements.length} software requirements · {f.requirements.filter((r) => r.status === "approved").length} approved
                {f.notGenerated ? ` · ${f.notGenerated} accepted requirement(s) without a confirmed software design yet (System specification analysis)` : ""}</span>
              <span className="ssa-grow" />
              <AddDerived f={f} busy={busy} projectId={project.id} run={run} />
            </div>
            {rows.length ? (
              <ul className="swr-list">
                {rows.map((r) => <Row key={`${r.id}-${r.hash}`} r={r} view={view} signals={f.signals ?? []} busy={busy} projectId={project.id} run={run} onApprove={setApproving}
                  onOpenParent={onOpenTab ? () => onOpenTab("swspec") : undefined} />)}
              </ul>
            ) : <p className="ssa-src">{f.requirements.length ? "None with this status." : "None yet."}</p>}
          </section>
        );
      })}
    </div>
  );
}
