// Editing a software requirement (KARNEX, 2026-12-08: "Generated requirement can be edited by user hence option should be
// there"). Every field: the text (with its difference from the generated text), type, ASIL, verification method and
// criterion, priority, SWC, runnable, period, ports (from the feature's signals) and Dem events, always with a reason. Also
// the requirement's versions with a compare, and the three-way compare when Generate changed an edited requirement.
// Server: app/services/sw_requirements.py (edit, reset, resolve, ask_system_engineering).

import { useMemo, useState } from "react";
import type { SwPort } from "../../api/specAnalysisClient";
import {
  SWR_FIELDS, SWR_FIELD_LABEL, swRequirementsClient,
  type SwrField, type SwrRow, type SwrValues, type SwrView,
} from "../../api/swRequirementsClient";

type Run = (fn: () => Promise<SwrView>) => Promise<boolean>;

export const valuesOf = (r: SwrValues): SwrValues => ({
  text: r.text, type: r.type, asil: r.asil, verification: r.verification, criterion: r.criterion, priority: r.priority,
  swc: r.swc, runnable: r.runnable, periodMs: r.periodMs, ports: r.ports.map((p) => ({ ...p })), dem: [...r.dem],
});

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A field value in words (for the compares). */
export function show(field: SwrField, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (field === "ports") return (v as SwPort[]).map((p) => `${p.port} (${p.direction}${p.route ? `, ${p.route}` : ""})`).join("; ") || "—";
  if (field === "dem") return (v as string[]).join("; ") || "—";
  return String(v);
}

/** Word difference of two texts: [kind, words] with kind "same" | "del" | "ins". */
export function wordDiff(a: string, b: string): [("same" | "del" | "ins"), string][] {
  const x = a.split(/(\s+|[,.;:])/).filter(Boolean);
  const y = b.split(/(\s+|[,.;:])/).filter(Boolean);
  const n = x.length, m = y.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: [("same" | "del" | "ins"), string][] = [];
  const push = (k: "same" | "del" | "ins", w: string) => {
    const lastPart = out[out.length - 1];
    if (lastPart && lastPart[0] === k) lastPart[1] += w; else out.push([k, w]);
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { push("same", x[i]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) push("del", x[i++]);
    else push("ins", y[j++]);
  }
  while (i < n) push("del", x[i++]);
  while (j < m) push("ins", y[j++]);
  return out;
}

function Diff({ from, to }: { from: string; to: string }) {
  return (
    <p className="swr-diff" aria-label="Changes from the generated text">
      {wordDiff(from, to).map(([k, w], i) => k === "same" ? <span key={i}>{w}</span> : k === "ins" ? <ins key={i}>{w}</ins> : <del key={i}>{w}</del>)}
    </p>
  );
}

export function RequirementEditor({ r, view, signals, busy, projectId, run, onClose }: {
  r: SwrRow; view: SwrView; signals: SwPort[]; busy: boolean; projectId: string; run: Run; onClose: () => void;
}) {
  const [v, setV] = useState<SwrValues>(() => valuesOf(r));
  const [rationale, setRationale] = useState(r.rationale);
  const [reason, setReason] = useState("");
  const [dtc, setDtc] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const set = <K extends SwrField>(k: K, val: SwrValues[K]) => setV((o) => ({ ...o, [k]: val }));
  const gen = r.generated;
  const swcs = useMemo(() => [...new Set(view.features.flatMap((f) => f.requirements.map((x) => x.swc)).filter(Boolean))], [view]);
  const changes = useMemo(() => {
    const c: Partial<SwrValues> = {};
    for (const k of SWR_FIELDS) if (!same(v[k], r[k])) (c as Record<string, unknown>)[k] = v[k];
    return c;
  }, [v, r]);
  const dirty = Object.keys(changes).length > 0 || (r.source === "derived" && rationale !== r.rationale);
  const unused = signals.filter((s) => !v.ports.some((p) => p.port === s.port));
  const o = view.options;
  const portRow = (i: number, p: Partial<SwPort>) => set("ports", v.ports.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const added = (p: SwPort) => !!gen && !gen.ports.some((g) => g.port === p.port);

  return (
    <div className="swr-editor" role="group" aria-label={`Edit ${r.id}`}>
      <label className="swr-field swr-field--wide">Requirement
        <textarea aria-label={`Text of ${r.id}`} rows={3} value={v.text} onChange={(e) => set("text", e.target.value)} />
      </label>
      {gen && v.text.trim() !== gen.text && <Diff from={gen.text} to={v.text.trim()} />}
      <div className="swr-grid">
        <label className="swr-field">Type
          <select aria-label="Type" value={v.type} onChange={(e) => set("type", e.target.value)}>{o.types.map((t) => <option key={t}>{t}</option>)}</select>
        </label>
        <label className="swr-field">ASIL
          <select aria-label="ASIL" value={v.asil} onChange={(e) => set("asil", e.target.value)}>{o.asils.map((t) => <option key={t} value={t}>{t || "None"}</option>)}</select>
        </label>
        <label className="swr-field">Verification
          <select aria-label="Verification" value={v.verification} onChange={(e) => set("verification", e.target.value)}>{o.verifications.map((t) => <option key={t}>{t}</option>)}</select>
        </label>
        <label className="swr-field">Priority
          <select aria-label="Priority" value={v.priority} onChange={(e) => set("priority", e.target.value)}>{o.priorities.map((t) => <option key={t} value={t}>{t || "Not set"}</option>)}</select>
        </label>
        <label className="swr-field swr-field--wide">Verification criterion
          <input aria-label="Verification criterion" maxLength={500} placeholder="How a test shows it is met, e.g. VCU_MCU_EnaReq = Enable within 10 ms"
            value={v.criterion} onChange={(e) => set("criterion", e.target.value)} />
        </label>
      </div>
      <fieldset className="swr-alloc-edit">
        <legend>Allocation</legend>
        <label className="swr-field">SWC
          <input aria-label="SWC" list={`swcs-${r.id}`} value={v.swc} onChange={(e) => set("swc", e.target.value.trim())} />
          <datalist id={`swcs-${r.id}`}>{swcs.map((s) => <option key={s} value={s} />)}</datalist>
        </label>
        <label className="swr-field">Runnable
          <input aria-label="Runnable" value={v.runnable} onChange={(e) => set("runnable", e.target.value.trim())} />
        </label>
        <label className="swr-field">Period (ms)
          <input aria-label="Period (ms)" type="number" min={1} max={10000} value={v.periodMs ?? ""}
            onChange={(e) => set("periodMs", e.target.value === "" ? null : Number(e.target.value))} />
        </label>
        {gen && !same(v.periodMs, gen.periodMs) && <span className="ssa-src">was {gen.periodMs ?? "—"} ms</span>}
      </fieldset>
      <table className="swr-ports" aria-label={`Ports of ${r.id}`}>
        <thead><tr><th>Port</th><th>Direction</th><th>Signal</th><th>BSW route</th><th /></tr></thead>
        <tbody>
          {v.ports.map((p, i) => (
            <tr key={i}>
              <td><input aria-label={`Port ${i + 1} name`} value={p.port} onChange={(e) => portRow(i, { port: e.target.value.trim() })} />
                {added(p) && <span className="ssa-pill is-acc">added</span>}</td>
              <td><select aria-label={`Port ${i + 1} direction`} value={p.direction} onChange={(e) => portRow(i, { direction: e.target.value as SwPort["direction"] })}>
                <option value="require">require</option><option value="provide">provide</option></select></td>
              <td><input aria-label={`Port ${i + 1} signal`} value={p.signal} onChange={(e) => portRow(i, { signal: e.target.value })} /></td>
              <td><input aria-label={`Port ${i + 1} route`} value={p.route} onChange={(e) => portRow(i, { route: e.target.value })} /></td>
              <td><button type="button" className="ssa-btn ssa-btn--sm" onClick={() => set("ports", v.ports.filter((_, j) => j !== i))}>Remove</button></td>
            </tr>
          ))}
          {!v.ports.length && <tr><td colSpan={5} className="ssa-src">No port.</td></tr>}
        </tbody>
      </table>
      <div className="swr-actions">
        <select aria-label="Port from a feature signal" value="" disabled={!unused.length}
          onChange={(e) => { const s = unused.find((x) => x.port === e.target.value); if (s) set("ports", [...v.ports, { ...s }]); }}>
          <option value="">{unused.length ? "+ Port from a feature signal" : "Every feature signal has a port"}</option>
          {unused.map((s) => <option key={s.port} value={s.port}>{s.port} · {s.route}</option>)}
        </select>
        <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => set("ports", [...v.ports, { port: "", direction: "require", signal: "", route: "" }])}>+ Other port</button>
      </div>
      <div className="swr-dem" aria-label={`Dem events of ${r.id}`}>
        {v.dem.map((d, i) => (
          <span key={d} className="ssa-pill">{d} <button type="button" aria-label={`Remove ${d}`} onClick={() => set("dem", v.dem.filter((_, j) => j !== i))}>×</button></span>
        ))}
        <input aria-label="DTC" placeholder="DTC, e.g. P0A1F00" maxLength={10} value={dtc} onChange={(e) => setDtc(e.target.value.toUpperCase())} />
        <button type="button" className="ssa-btn ssa-btn--sm" disabled={!/^[PCBU][0-9A-F]{4}([0-9A-F]{2})?$/.test(dtc)}
          onClick={() => { set("dem", [...new Set([...v.dem, `Dem event for DTC ${dtc}`])]); setDtc(""); }}>+ Dem event (DTC)</button>
      </div>
      {r.source === "derived" && (
        <label className="swr-field swr-field--wide">Rationale
          <textarea aria-label={`Rationale of ${r.id}`} rows={2} value={rationale} onChange={(e) => setRationale(e.target.value)} />
        </label>
      )}
      <label className="swr-field swr-field--wide">Reason for the change (kept in the history)
        <input aria-label="Reason for the change" maxLength={2000} placeholder="e.g. Debounce agreed with the BMS supplier"
          value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <p className="ssa-src">Saving sends {r.id} back to Draft for review and keeps its trace{gen ? "; it is marked Edited, so Generate never overwrites it" : ""}.</p>
      <div className="swr-actions">
        <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={busy || !dirty || !reason.trim() || !v.text.trim()}
          onClick={() => void run(() => swRequirementsClient.edit(projectId, r.id, changes, reason, r.source === "derived" ? rationale : undefined))
            .then((ok) => ok && onClose())}>Save as draft</button>
        <button type="button" className="ssa-btn ssa-btn--sm" onClick={onClose}>Cancel</button>
        {gen && r.edited && <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy}
          onClick={() => void run(() => swRequirementsClient.reset(projectId, r.id, reason)).then((ok) => ok && onClose())}>Reset to the generated version</button>}
        {gen && !r.parentQuestion && asking === null && <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => setAsking("")}>Ask System Engineering instead</button>}
      </div>
      {asking !== null && (
        <div className="swr-edit" role="group" aria-label="Question to System Engineering">
          <span className="ssa-src">When the system requirement {r.parentId}{r.sysRef ? ` (${r.sysRef})` : ""} is what is wrong: the question goes to System Engineering, and {r.id} waits for the answer.</span>
          <textarea aria-label="Question" rows={2} value={asking} onChange={(e) => setAsking(e.target.value)} />
          <div className="swr-actions">
            <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={busy || !asking.trim()}
              onClick={() => void run(() => swRequirementsClient.ask(projectId, r.id, asking)).then((ok) => ok && onClose())}>Send the question</button>
            <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => setAsking(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Generate changed an edited requirement: per field, the generated value when it was edited, the edit, and Generate now. */
export function ConflictPanel({ r, busy, projectId, run }: { r: SwrRow; busy: boolean; projectId: string; run: Run }) {
  const [pick, setPick] = useState<Record<string, "mine" | "new">>(() => Object.fromEntries(r.conflict.map((c) => [c.field, "mine"])));
  const merged = () => Object.fromEntries(r.conflict.map((c) => [c.field, pick[c.field] === "new" ? c.new : c.mine])) as Partial<SwrValues>;
  return (
    <div className="swr-conflict" role="group" aria-label={`Compare ${r.id}`}>
      <b>Generate changed {r.id} after it was edited.</b> Choose per field, then keep, take or merge. It stays in Draft for review.
      <table className="swr-ports">
        <thead><tr><th>Field</th><th>Generated when edited</th><th>Your edit</th><th>Generated now</th></tr></thead>
        <tbody>
          {r.conflict.map((c) => (
            <tr key={c.field}>
              <td>{c.label}</td>
              <td className="ssa-src">{show(c.field, c.base)}</td>
              <td><label><input type="radio" name={`${r.id}-${c.field}`} checked={pick[c.field] === "mine"} onChange={() => setPick({ ...pick, [c.field]: "mine" })} /> {show(c.field, c.mine)}</label></td>
              <td><label><input type="radio" name={`${r.id}-${c.field}`} checked={pick[c.field] === "new"} onChange={() => setPick({ ...pick, [c.field]: "new" })} /> {show(c.field, c.new)}</label></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="swr-actions">
        <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy} onClick={() => void run(() => swRequirementsClient.resolve(projectId, r.id, "mine"))}>Keep my edit</button>
        <button type="button" className="ssa-btn ssa-btn--sm" disabled={busy} onClick={() => void run(() => swRequirementsClient.resolve(projectId, r.id, "new"))}>Take the new version</button>
        <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={busy}
          onClick={() => void run(() => swRequirementsClient.resolve(projectId, r.id, "merge", merged()))}>Merge as chosen</button>
      </div>
    </div>
  );
}

/** The requirement's versions, and the fields two of them differ in. */
export function History({ r }: { r: SwrRow }) {
  const vs = r.versions;
  const [a, setA] = useState(vs.length > 1 ? vs[vs.length - 2].n : 0);
  const [b, setB] = useState(vs.length ? vs[vs.length - 1].n : 0);
  if (!vs.length) return <p className="ssa-src">No change yet: this is the {r.source === "generated" ? "generated" : "first"} version.</p>;
  const va = vs.find((x) => x.n === a), vb = vs.find((x) => x.n === b);
  const diff = va && vb ? SWR_FIELDS.filter((k) => !same(va.values[k], vb.values[k])) : [];
  return (
    <div className="swr-history" role="group" aria-label={`History of ${r.id}`}>
      <ol>
        {[...vs].reverse().map((x) => (
          <li key={x.n}><b>v{x.n}</b> · {x.what}{x.by ? ` · ${x.by}` : ""} · {x.at.replace("T", " ").replace("Z", " UTC")}{x.reason ? ` · “${x.reason}”` : ""}</li>
        ))}
      </ol>
      {vs.length > 1 && (
        <>
          <div className="swr-actions">
            <span className="ssa-src">Compare versions</span>
            <select aria-label="From version" value={a} onChange={(e) => setA(Number(e.target.value))}>{vs.map((x) => <option key={x.n} value={x.n}>v{x.n}</option>)}</select>
            <select aria-label="To version" value={b} onChange={(e) => setB(Number(e.target.value))}>{vs.map((x) => <option key={x.n} value={x.n}>v{x.n}</option>)}</select>
          </div>
          {diff.length ? (
            <table className="swr-ports" aria-label="Differences">
              <thead><tr><th>Field</th><th>v{a}</th><th>v{b}</th></tr></thead>
              <tbody>{diff.map((k) => (
                <tr key={k}><td>{SWR_FIELD_LABEL[k]}</td>
                  <td>{show(k, va!.values[k])}</td>
                  <td>{k === "text" ? <Diff from={va!.values.text} to={vb!.values.text} /> : show(k, vb!.values[k])}</td></tr>
              ))}</tbody>
            </table>
          ) : <p className="ssa-src">The two versions are the same.</p>}
        </>
      )}
    </div>
  );
}
