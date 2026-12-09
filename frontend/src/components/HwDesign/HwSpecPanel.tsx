import { useCallback, useEffect, useState } from "react";
import { hwSpecClient, type HwSpecItem, type HwSpecView } from "../../api/hwSpecClient";
import { specAnalysisClient } from "../../api/specAnalysisClient";

// Hardware specification: the HW requirements made from the accepted system requirements and the automotive hardware
// standards checklist; every item accepted, edited, added or excluded with a reason, then frozen (1.0, 1.1 …).
// Hardware architecture opens once a version is frozen (KARNEX, 2026-12-08).

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" })} ${d.toTimeString().slice(0, 5)}`;
}

/** The list's categories: where each item comes from. */
const CAT_NAME: Record<string, string> = {
  document: "System requirement", signal: "H/W signal", network: "Network", board: "Board / MCU", safety: "Safety",
  standard: "Standard", added: "Added",
};
const CATS: [string, string][] = [["all", "All"], ["document", "System requirements"], ["signal", "H/W signals"], ["network", "Networks"],
  ["board", "Board"], ["safety", "Safety"], ["standard", "Standards"], ["added", "Added"]];
const catOf = (i: HwSpecItem) => (i.kind === "standard" ? "standard" : i.kind === "added" ? "added" : i.category || "document");

const STATE: Record<string, string> = { accepted: "Accepted", edited: "Edited", excluded: "Excluded", "": "To review" };

/** inArch: shown as section 1 of Hardware architecture (KARNEX, 2026-12-09): no Freeze of its own (Approve freezes it with the
 *  architecture); onView tells the architecture how many items are still open. */
export function HwSpecPanel({ projectId, onOpenTab, refresh = 0, inArch = false, onView }: {
  projectId: string; onOpenTab?: (tab: string) => void; refresh?: number; inArch?: boolean; onView?: (v: HwSpecView) => void;
}) {
  const [v, setV] = useState<HwSpecView | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [excl, setExcl] = useState<{ id: string; reason: string } | null>(null);
  const [add, setAdd] = useState<{ topic: string; text: string } | null>(null);
  const [ask, setAsk] = useState<{ id: string; text: string } | null>(null);
  const [cat, setCat] = useState("all");

  const show = useCallback((x: HwSpecView) => { setV(x); onView?.(x); }, [onView]);
  const load = useCallback(() => hwSpecClient.view(projectId).then(show).catch((e: Error) => setErr(e.message)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId]);
  useEffect(() => { void load(); }, [load, refresh]);

  const run = async (what: string, f: () => Promise<HwSpecView>) => {
    setBusy(what); setErr("");
    try { show(await f()); } catch (e) { setErr((e as Error).message); } finally { setBusy(""); }
  };

  if (!v) return err ? <p className="hwd-error" role="alert">{err}</p> : null;
  const open = v.items.filter((i) => !i.state && !i.question);
  const shown = v.items.filter((i) => cat === "all" || catOf(i) === cat);
  const sendQuestion = (key: string, text: string) => run("ask", async () => {
    await specAnalysisClient.ask(projectId, "hwdesign", key, text);
    setAsk(null);
    return hwSpecClient.view(projectId);
  });

  return (
    <section className="hwd-card hws" aria-label="Hardware specification" data-testid="hw-spec">
      <div className="hwd-row">
        <h3>Hardware specification {v.version && <span className="hwd-sub">· v{v.version}</span>}</h3>
        <div className="hwd-actions">
          <button type="button" className={`hwd-btn${inArch ? " hwd-btn--primary" : ""}`} disabled={!!busy || !open.length} onClick={() => void run("all", () => hwSpecClient.decide(projectId, open.map((i) => i.id), "accepted"))}>
            Accept all{inArch ? "" : " to review"} ({open.length})</button>
          <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => setAdd({ topic: "", text: "" })}>Add item</button>
          {!inArch && <button type="button" className="hwd-btn hwd-btn--primary" disabled={!!busy || !v.canFreeze} title={v.why} onClick={() => void run("freeze", () => hwSpecClient.freeze(projectId))}>
            {busy === "freeze" ? "Freezing…" : v.version ? "Freeze new version" : "Freeze"}</button>}
          {!inArch && !v.canFreeze && !v.frozen && v.why && <span className="hwd-warn hws__why" aria-label="Why Freeze is not possible">{v.why}</span>}
        </div>
      </div>
      {inArch ? (
        <p className={`hws__state ${v.counts.undecided ? "hwd-warn" : "hwd-ok"}`} role="status" aria-label="Specification state">
          {v.counts.undecided ? `${v.counts.undecided} of ${v.counts.total} items to decide.` : `All ${v.counts.total} items decided.`}
          {v.counts.requirements === 0 ? " No hardware requirement yet: accept them in System specification analysis." : ""}
          {v.version ? ` Last frozen v${v.version}${v.frozen ? "" : " (changed since: Approve freezes the next version)"}.` : ""}
        </p>
      ) : <p className={`hws__state ${v.frozen ? "hwd-ok" : "hwd-warn"}`} role="status" aria-label="Specification state">
        {v.frozen ? <>Frozen <b>v{v.version}</b> {when(v.frozenAt)}{v.frozenBy ? ` by ${v.frozenBy}` : ""}. Hardware architecture is made from it.{" "}
          <button type="button" className="hwd-link" onClick={() => onOpenTab?.("hwarch")}>Open Hardware architecture</button></>
          : v.version ? <>Changed since v{v.version}: review the changes and freeze a new version. Hardware architecture keeps v{v.version} until then.</>
            : <>Draft: {v.counts.undecided} of {v.counts.total} items to review. {v.why}</>}
      </p>}
      <p className="hwd-note">Every hardware-related requirement of the baseline (its documents, else what it holds about the hardware: H/W signals, networks, board, safety) in one list{v.baselineLabel ? ` (${v.baselineLabel})` : ""}, and checked against the automotive hardware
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
      <div className="hwd-row hws__filters">
        <div className="hwd-actions" role="group" aria-label="Show">
          {CATS.map(([k, label]) => (
            <button key={k} type="button" className={`hwd-btn${cat === k ? " hwd-btn--primary" : ""}`} aria-pressed={cat === k} onClick={() => setCat(k)}>
              {label} ({k === "all" ? v.items.length : v.items.filter((i) => catOf(i) === k).length})</button>
          ))}
        </div>
      </div>
      <div className="hwd-tablewrap">
        <table className="hwd-table hws__table" aria-label="Hardware specification items">
          <thead><tr><th>ID</th><th>Requirement / item</th><th>Source</th><th>Allocated to</th><th>Status</th><th>Accept · Edit · Exclude</th></tr></thead>
          <tbody>{shown.map((it) => (
            <tr key={it.id} className={`is-${it.state || "open"}`} aria-label={it.id}>
              <td className="hwd-mono">{it.id}{it.asil && <div className="hwd-tag">{it.asil.startsWith("ASIL") ? it.asil : `ASIL ${it.asil}`}</div>}</td>
              <td>
                {edit?.id === it.id ? (
                  <div className="hws__form">
                    <textarea aria-label={`Text of ${it.id}`} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
                    <button type="button" className="hwd-btn hwd-btn--primary" onClick={() => { void run(it.id, () => hwSpecClient.decide(projectId, [it.id], "edited", edit.text)); setEdit(null); }}>Save</button>
                    <button type="button" className="hwd-btn" onClick={() => setEdit(null)}>Cancel</button>
                  </div>
                ) : it.text}
                {it.note && <div className="hwd-note">{it.note}</div>}
                {it.reason && <div className="hwd-note">Excluded: {it.reason}</div>}
                {ask?.id === it.id && (
                  <div className="hws__form">
                    <input aria-label={`Question on ${it.id}`} value={ask.text} placeholder="Question to System Engineering" onChange={(e) => setAsk({ ...ask, text: e.target.value })} />
                    <button type="button" className="hwd-btn" disabled={!ask.text.trim()} onClick={() => void sendQuestion(it.key ?? "", ask.text)}>Send</button>
                    <button type="button" className="hwd-btn" onClick={() => setAsk(null)}>Cancel</button>
                  </div>
                )}
                {excl?.id === it.id && (
                  <div className="hws__form">
                    <input aria-label={`Why ${it.id} is excluded`} value={excl.reason} placeholder="Why it does not apply" onChange={(e) => setExcl({ ...excl, reason: e.target.value })} />
                    <button type="button" className="hwd-btn" disabled={!excl.reason.trim()} onClick={() => { void run(it.id, () => hwSpecClient.decide(projectId, [it.id], "excluded", "", excl.reason)); setExcl(null); }}>Exclude</button>
                    <button type="button" className="hwd-btn" onClick={() => setExcl(null)}>Cancel</button>
                  </div>
                )}
              </td>
              <td className="hwd-note">{CAT_NAME[catOf(it)]}{it.standard ? ` · ${it.standard}` : it.kind === "requirement" ? ` · ${it.source}` : ""}</td>
              <td className="hwd-mono">{it.allocation.map((x) => [x.element, x.interface, x.pin && `pin ${x.pin}`].filter(Boolean).join(" · ")).filter(Boolean).join("; ")}</td>
              <td><span className={`hws__pill is-${it.state || "open"}`}>{STATE[it.state]}</span>
                {it.changed && <div className="hws__pill is-open">Changed</div>}
                {it.question && <div className="hws__pill is-open">Question {it.question}</div>}</td>
              <td className="hws__acts">
                <button type="button" className="hwd-btn" disabled={!!busy || it.state === "accepted" || !!it.question}
                  onClick={() => void run(it.id, () => hwSpecClient.decide(projectId, [it.id], "accepted"))}>Accept</button>
                <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => setEdit({ id: it.id, text: it.text })}>Edit</button>
                <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => setExcl({ id: it.id, reason: it.reason ?? "" })}>Exclude</button>
                {it.kind === "requirement" && it.key && !it.question && (
                  <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => setAsk({ id: it.id, text: "" })}>Question</button>)}
                {it.kind === "added" && <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => void run(it.id, () => hwSpecClient.remove(projectId, it.id))}>Remove</button>}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {v.versions.length > 0 && (
        <details><summary>Frozen versions ({v.versions.length})</summary>
          <ul className="hwd-list">{v.versions.map((x) => <li key={x.version}>v{x.version} · {when(x.at)}{x.by ? ` · ${x.by}` : ""}{x.baselineLabel ? ` · from ${x.baselineLabel}` : ""} · {x.counts.requirements} requirements, {x.counts.excluded} excluded</li>)}</ul>
        </details>
      )}
    </section>
  );
}
