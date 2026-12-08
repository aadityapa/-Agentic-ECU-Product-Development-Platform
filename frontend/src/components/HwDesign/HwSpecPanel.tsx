import { useCallback, useEffect, useState } from "react";
import { hwSpecClient, type HwSpecItem, type HwSpecView } from "../../api/hwSpecClient";

// Hardware specification: the HW requirements made from the accepted system requirements and the automotive hardware
// standards checklist; every item accepted, edited, added or excluded with a reason, then frozen (1.0, 1.1 …).
// Hardware architecture opens once a version is frozen (KARNEX, 2026-12-08).

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" })} ${d.toTimeString().slice(0, 5)}`;
}

const STATE: Record<string, string> = { accepted: "Accepted", edited: "Edited", excluded: "Excluded", "": "To review" };

export function HwSpecPanel({ projectId, onOpenTab, refresh = 0 }: { projectId: string; onOpenTab?: (tab: string) => void; refresh?: number }) {
  const [v, setV] = useState<HwSpecView | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [excl, setExcl] = useState<{ id: string; reason: string } | null>(null);
  const [add, setAdd] = useState<{ topic: string; text: string } | null>(null);

  const load = useCallback(() => hwSpecClient.view(projectId).then(setV).catch((e: Error) => setErr(e.message)), [projectId]);
  useEffect(() => { void load(); }, [load, refresh]);

  const run = async (what: string, f: () => Promise<HwSpecView>) => {
    setBusy(what); setErr("");
    try { setV(await f()); } catch (e) { setErr((e as Error).message); } finally { setBusy(""); }
  };

  if (!v) return err ? <p className="hwd-error" role="alert">{err}</p> : null;
  const groups = new Map<string, HwSpecItem[]>();
  for (const it of v.items) {
    const g = it.kind === "requirement" ? "Hardware requirements" : it.kind === "standard" ? `Standards · ${it.topic}` : "Added by you";
    groups.set(g, [...(groups.get(g) ?? []), it]);
  }
  const open = v.items.filter((i) => !i.state);

  return (
    <section className="hwd-card hws" aria-label="Hardware specification" data-testid="hw-spec">
      <div className="hwd-row">
        <h3>Hardware specification {v.version && <span className="hwd-sub">· v{v.version}</span>}</h3>
        <div className="hwd-actions">
          <button type="button" className="hwd-btn" disabled={!!busy || !open.length} onClick={() => void run("all", () => hwSpecClient.decide(projectId, open.map((i) => i.id), "accepted"))}>
            Accept all to review ({open.length})</button>
          <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => setAdd({ topic: "", text: "" })}>Add item</button>
          <button type="button" className="hwd-btn hwd-btn--primary" disabled={!!busy || !v.canFreeze} title={v.why} onClick={() => void run("freeze", () => hwSpecClient.freeze(projectId))}>
            {busy === "freeze" ? "Freezing…" : v.version ? "Freeze new version" : "Freeze"}</button>
        </div>
      </div>
      <p className={`hws__state ${v.frozen ? "hwd-ok" : "hwd-warn"}`} role="status" aria-label="Specification state">
        {v.frozen ? <>Frozen <b>v{v.version}</b> {when(v.frozenAt)}{v.frozenBy ? ` by ${v.frozenBy}` : ""}. Hardware architecture is made from it.{" "}
          <button type="button" className="hwd-link" onClick={() => onOpenTab?.("hwarch")}>Open Hardware architecture</button></>
          : v.version ? <>Changed since v{v.version}: review the changes and freeze a new version. Hardware architecture keeps v{v.version} until then.</>
            : <>Draft: {v.counts.undecided} of {v.counts.total} items to review. {v.why}</>}
      </p>
      <p className="hwd-note">Made from the requirements accepted above{v.baselineLabel ? ` (${v.baselineLabel})` : ""}, and checked against the automotive hardware
        standards (functional safety ISO 26262-5 for ASIL {v.asil}, ISO 16750, ISO 7637, CISPR 25, ISO 11452, ISO 10605, AEC-Q, IEC 60529, the OEM's own specification).
        Accept, edit, add, or exclude an item with a reason; freeze when every item is decided.</p>
      {err && <p className="hwd-error" role="alert">{err}</p>}
      {v.changes.length > 0 && (
        <ul className="hwd-list" aria-label="Changes since the frozen version">{v.changes.map((c) => (
          <li key={c.id}><b>{c.id}</b> {c.kind}{c.kind === "changed" && c.was ? <>: <s>{c.was}</s> → {c.text}</> : `: ${c.text}`}</li>))}</ul>
      )}
      {add && (
        <div className="hws__form" role="dialog" aria-label="Add an item">
          <label>Topic <input value={add.topic} onChange={(e) => setAdd({ ...add, topic: e.target.value })} placeholder="For example Thermal" /></label>
          <label>Text <textarea value={add.text} onChange={(e) => setAdd({ ...add, text: e.target.value })} /></label>
          <button type="button" className="hwd-btn hwd-btn--primary" disabled={!add.text.trim()} onClick={() => { void run("add", () => hwSpecClient.add(projectId, add.topic, add.text)); setAdd(null); }}>Add</button>
          <button type="button" className="hwd-btn" onClick={() => setAdd(null)}>Cancel</button>
        </div>
      )}
      {[...groups.entries()].map(([g, items]) => (
        <div key={g} className="hws__group">
          <h4>{g} <small>({items.length})</small></h4>
          <ul className="hws__items">{items.map((it) => (
            <li key={it.id} className={`hws__item is-${it.state || "open"}`} aria-label={it.id}>
              <div className="hws__line">
                <span className="hwd-mono">{it.id}</span>
                {it.standard && <span className="hwd-tag">{it.standard}</span>}
                {it.asil && <span className="hwd-tag">ASIL {it.asil}</span>}
                <span className={`hws__pill is-${it.state || "open"}`}>{STATE[it.state]}</span>
                {it.changed && <span className="hws__pill is-open">Changed: review again</span>}
              </div>
              {edit?.id === it.id ? (
                <div className="hws__form">
                  <textarea aria-label={`Text of ${it.id}`} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
                  <button type="button" className="hwd-btn hwd-btn--primary" onClick={() => { void run(it.id, () => hwSpecClient.decide(projectId, [it.id], "edited", edit.text)); setEdit(null); }}>Save</button>
                  <button type="button" className="hwd-btn" onClick={() => setEdit(null)}>Cancel</button>
                </div>
              ) : <p>{it.text}</p>}
              <p className="hwd-note">
                {it.kind === "requirement" ? <>From {it.source}{it.allocation.length ? ` → ${it.allocation.map((a) => [a.element, a.interface, a.pin && `pin ${a.pin}`].filter(Boolean).join(" · ")).join("; ")}` : ""}</> : it.source}
                {it.note ? ` · ${it.note}` : ""}{it.reason ? ` · Excluded: ${it.reason}` : ""}
              </p>
              {excl?.id === it.id ? (
                <div className="hws__form">
                  <input aria-label={`Why ${it.id} is excluded`} value={excl.reason} placeholder="Why it does not apply" onChange={(e) => setExcl({ ...excl, reason: e.target.value })} />
                  <button type="button" className="hwd-btn" disabled={!excl.reason.trim()} onClick={() => { void run(it.id, () => hwSpecClient.decide(projectId, [it.id], "excluded", "", excl.reason)); setExcl(null); }}>Exclude</button>
                  <button type="button" className="hwd-btn" onClick={() => setExcl(null)}>Cancel</button>
                </div>
              ) : (
                <div className="hwd-actions">
                  <button type="button" className="hwd-btn" disabled={!!busy || it.state === "accepted"} onClick={() => void run(it.id, () => hwSpecClient.decide(projectId, [it.id], "accepted"))}>Accept</button>
                  <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => setEdit({ id: it.id, text: it.text })}>Edit</button>
                  <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => setExcl({ id: it.id, reason: it.reason ?? "" })}>Exclude</button>
                  {it.kind === "added" && <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => void run(it.id, () => hwSpecClient.remove(projectId, it.id))}>Remove</button>}
                </div>
              )}
            </li>
          ))}</ul>
        </div>
      ))}
      {v.versions.length > 0 && (
        <details><summary>Frozen versions ({v.versions.length})</summary>
          <ul className="hwd-list">{v.versions.map((x) => <li key={x.version}>v{x.version} · {when(x.at)}{x.by ? ` · ${x.by}` : ""}{x.baselineLabel ? ` · from ${x.baselineLabel}` : ""} · {x.counts.requirements} requirements, {x.counts.excluded} excluded</li>)}</ul>
        </details>
      )}
    </section>
  );
}
