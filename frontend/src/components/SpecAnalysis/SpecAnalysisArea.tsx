// System specification analysis: one screen in Software Design and in Validation & Verification (KARNEX, 2026-12-08,
// approved mock-up https://claude.ai/artifact/FD3hMb4wf8q9Wn7UUQ1MDa). Per feature of the stage's System Engineering
// baseline: a block diagram of its inputs and outputs, and its requirements to review (accept, question, not testable /
// not for software). Accepted requirements get test cases (V&V) or a software requirement allocated to a SWC,
// runnable and ports (Software Design); every requirement links to them. Server: app/services/spec_analysis.py.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types/project";
import {
  specAnalysisClient, type SpecFeature, type SpecRequirement, type SpecSignal, type SpecStage, type SpecView,
} from "../../api/specAnalysisClient";
import "./specAnalysis.css";

const LABEL: Record<SpecStage, { na: string; gen: string; genAll: string; linked: string; meter: string; busy: string; cov: string; role: string }> = {
  vv: { na: "Not testable", gen: "Generate test cases", genAll: "Generate tests for all accepted", linked: "Test cases",
    meter: "Tested", busy: "Writing test cases…", cov: "with test cases", role: "tester" },
  swdesign: { na: "Not for software", gen: "Generate software design", genAll: "Generate design for all accepted",
    linked: "Software design", meter: "Allocated", busy: "Allocating to SWC, runnable and ports…", cov: "allocated to software",
    role: "software engineer" },
};

const VIA_COLOR: Record<string, string> = { can: "#3b82f6", lin: "#a78bfa", hw: "#f59e0b", internal: "#64748b", net: "#22d3ee" };
const VIA_NAME: Record<string, string> = { can: "CAN", lin: "LIN", hw: "Hardwired", internal: "Internal", net: "Other network" };

function where(s: SpecSignal): string {
  if (s.via === "hw") return [s.pin ? `Pin ${s.pin}` : "Pin", s.pinName, s.debounce ? `debounce ${s.debounce} ms` : ""].filter(Boolean).join(" · ");
  if (s.via === "internal") return s.out ? "to other features" : "from another feature";
  return [s.bus, [s.msgId, s.msg].filter(Boolean).join(" "), s.cycle ? `${s.cycle} ms` : ""].filter(Boolean).join(" · ");
}

function statusPill(r: SpecRequirement, stage: SpecStage) {
  if (r.status === "accepted") return <span className="ssa-pill is-ok">Accepted</span>;
  if (r.status === "na") return <span className="ssa-pill is-err">{LABEL[stage].na}</span>;
  if (r.status === "answered") return <span className="ssa-pill is-acc">Answered · review again</span>;
  if (r.status === "question") {
    return r.question?.status === "answered" && r.question.outcome === "changed"
      ? <span className="ssa-pill is-warn">Changes in the next baseline</span>
      : <span className="ssa-pill is-warn">Question open</span>;
  }
  if (r.changed) return <span className="ssa-pill is-warn">Changed since review</span>;
  return <span className="ssa-pill">Not reviewed</span>;
}

function BlockDiagram({ f, hl, onPick }: { f: SpecFeature; hl: Set<string>; onPick: (name: string) => void }) {
  const ins = f.signals.filter((s) => !s.out);
  const outs = f.signals.filter((s) => s.out);
  const rowH = 54, top = 40, n = Math.max(ins.length, outs.length, f.states.length + 2, 3);
  const H = top + n * rowH + 20, cx = 380, cw = 240, ch = n * rowH - 14, mid = top + ch / 2;
  const count = (name: string) => f.requirements.filter((r) => r.signals.includes(name)).length;
  const box = (s: SpecSignal, x: number, y: number, right: boolean) => (
    <g key={`${s.out ? "o" : "i"}-${s.name}`} className={`ssa-sig${hl.has(s.name) ? " is-hl" : ""}`} role="button" tabIndex={0}
      aria-label={`${s.name}: ${where(s)}`} onClick={() => onPick(s.name)}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(s.name); } }}>
      <rect x={x} y={y} width={250} height={42} rx={6} className="ssa-sig__box" />
      <rect x={right ? x + 246 : x} y={y} width={4} height={42} rx={2} fill={VIA_COLOR[s.via] ?? "#64748b"} />
      <text x={x + 12} y={y + 18} className="ssa-sig__name">{s.name.length > 28 ? `${s.name.slice(0, 27)}…` : s.name}</text>
      <text x={x + 12} y={y + 34} className="ssa-sig__where">{where(s).slice(0, 44)}</text>
      <text x={x + 238} y={y + 18} className="ssa-sig__count" textAnchor="end">{count(s.name)} req</text>
    </g>
  );
  const stH = Math.max(14, Math.min(30, (ch - 80) / Math.max(1, f.states.length)));
  return (
    <svg className="ssa-diagram" viewBox={`0 0 1000 ${H}`} role="img" aria-label={`Block diagram of ${f.name}`}>
      <text x={20} y={24} className="ssa-sig__where">INPUTS ({ins.length})</text>
      <text x={980} y={24} className="ssa-sig__where" textAnchor="end">OUTPUTS ({outs.length})</text>
      {ins.map((s, i) => { const y = top + i * rowH + 21; return <path key={`wi${s.name}`} className={`ssa-wire${hl.has(s.name) ? " is-hl" : ""}`} d={`M270 ${y} C 320 ${y}, 330 ${mid}, ${cx} ${mid}`} />; })}
      {outs.map((s, i) => { const y = top + i * rowH + 21; return <path key={`wo${s.name}`} className={`ssa-wire${hl.has(s.name) ? " is-hl" : ""}`} d={`M${cx + cw} ${mid} C 670 ${mid}, 680 ${y}, 730 ${y}`} />; })}
      <rect x={cx} y={top} width={cw} height={ch} rx={10} className="ssa-core" />
      <text x={cx + cw / 2} y={top + 24} textAnchor="middle" className="ssa-core__name">{f.code}</text>
      <text x={cx + cw / 2} y={top + 42} textAnchor="middle" className="ssa-sig__where">
        {[f.short, f.asil, f.states.length ? `${f.states.length} states` : ""].filter(Boolean).join(" · ")}
      </text>
      {f.states.map((s, i) => (
        <g key={s}>
          <rect x={cx + 30} y={top + 60 + i * stH} width={cw - 60} height={stH - 4} rx={(stH - 4) / 2} className="ssa-state" />
          <text x={cx + cw / 2} y={top + 60 + i * stH + (stH - 4) / 2 + 4} textAnchor="middle" className="ssa-state__name">{s.slice(0, 22)}</text>
        </g>
      ))}
      {ins.map((s, i) => box(s, 20, top + i * rowH, false))}
      {outs.map((s, i) => box(s, 730, top + i * rowH, true))}
    </svg>
  );
}

type Drawer = { key: string; test?: number } | null;

export function SpecAnalysisArea({ project, stage }: { project: Project; stage: SpecStage }) {
  const L = LABEL[stage];
  const [view, setView] = useState<SpecView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [code, setCode] = useState("");
  const [mode, setMode] = useState<"analysis" | "trace">("analysis");
  const [sig, setSig] = useState("");
  const [sel, setSel] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState<Record<string, boolean>>({});
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [q, setQ] = useState("");
  const [onlyOpen, setOnlyOpen] = useState(false);

  const load = useCallback(() => {
    setError("");
    specAnalysisClient.get(project.id, stage).then(setView).catch((e: Error) => setError(e.message));
  }, [project.id, stage]);
  useEffect(load, [load]);

  const run = async (what: string, fn: () => Promise<SpecView>) => {
    setBusy(what); setError("");
    try { setView(await fn()); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };

  const feats = view?.features ?? [];
  const cur = feats.find((f) => f.code === code) ?? feats[0];
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return feats.filter((f) => !t || `${f.code} ${f.name} ${f.requirements.map((r) => `${r.id} ${r.text}`).join(" ")}`.toLowerCase().includes(t));
  }, [feats, q]);

  if (!view) {
    return <section className="ssa">{error ? <p className="ssa-error" role="alert">{error}</p> : <p className="ssa-empty">Reading the requirements…</p>}</section>;
  }
  if (!feats.length) {
    return (
      <section className="ssa">
        <p className="ssa-empty">No features yet: System Engineering reads them from the feature specifications in Collect system specifications and Analysis.</p>
      </section>
    );
  }

  const selReq = cur?.requirements.find((r) => r.key === sel);
  const hl = new Set<string>(sig ? [sig] : selReq?.signals ?? []);
  const reqs = (cur?.requirements ?? []).filter((r) => (!sig || r.signals.includes(sig)) && (!onlyOpen || !(r.status === "accepted" && r.links && !r.suspect) && r.status !== "na"));
  const acceptable = (cur?.requirements ?? []).filter((r) => !r.status && !r.question);
  const generatable = (cur?.requirements ?? []).filter((r) => r.status === "accepted" && (!r.links || r.suspect));
  const stat = (f: SpecFeature) => {
    const t = f.requirements.length;
    return { t, rv: f.requirements.filter((r) => r.status === "accepted" || r.status === "na").length,
      c: f.requirements.filter((r) => r.links && !r.suspect).length };
  };
  const pct = (a: number, b: number) => (b ? Math.round((a * 100) / b) : 0);
  const dReq = drawer ? feats.flatMap((f) => f.requirements).find((r) => r.key === drawer.key) : undefined;
  const dFeat = drawer ? feats.find((f) => f.requirements.some((r) => r.key === drawer.key)) : undefined;

  const linkChips = (r: SpecRequirement) => {
    if (!r.links) return null;
    if (stage === "vv") {
      return (r.links.tests ?? []).map((t, i) => (
        <button key={t.id} type="button" className={`ssa-tc${t.manual ? " is-man" : ""}`} title={t.title} onClick={() => setDrawer({ key: r.key, test: i })}>{t.id}</button>
      ));
    }
    const s = r.links.swr;
    return s ? (
      <>
        <button type="button" className="ssa-tc" onClick={() => setDrawer({ key: r.key })}>{s.id}</button>
        <span aria-hidden>→</span>
        <button type="button" className="ssa-tc" onClick={() => setDrawer({ key: r.key })}>{s.swc}.{s.runnable}</button>
        <span>{s.ports.length} ports</span>
      </>
    ) : null;
  };

  const reqRow = (f: SpecFeature, r: SpecRequirement) => {
    const qOpen = r.question?.status === "open";
    const askOpen = asking[r.key] && !qOpen;
    return (
      <li key={r.key} id={`ssa-${r.key}`} className={`ssa-req${sel === r.key ? " is-sel" : ""}`}>
        <div className="ssa-req__top">
          <button type="button" className="ssa-rid" onClick={() => { setSel(sel === r.key ? "" : r.key); setSig(""); }}>{r.id}</button>
          <span className="ssa-pill">{r.type}</span>
          {r.asil && <span className="ssa-pill">{r.asil}</span>}
          <span className="ssa-src">{f.short} · {r.where}{r.derived ? " · from the state machine (no numbered requirement)" : ""}</span>
          <span className="ssa-req__state">{statusPill(r, stage)}</span>
        </div>
        <p className="ssa-req__text">{r.text}</p>
        {r.signals.length > 0 && (
          <div className="ssa-chips">
            {r.signals.map((s) => <button key={s} type="button" className="ssa-chip" onClick={() => { setSig(sig === s ? "" : s); setSel(""); }}>{s}</button>)}
          </div>
        )}
        {r.notes.length > 0 && <ul className="ssa-notes" aria-label="Review notes">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        {r.question && r.question.status !== "withdrawn" && (
          <div className="ssa-q">
            <b>{r.question.id}</b> {r.question.text}
            <small> · {r.question.by} · {r.question.baselineLabel || "draft"}</small>
            {r.question.status === "answered" ? (
              <div className="ssa-q__answer">
                System Engineering: {r.question.answer}
                <small> · {r.question.outcome === "changed" ? "the requirement changes in the next baseline" : "no change to the requirement"}</small>
              </div>
            ) : (
              <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy}
                onClick={() => run("withdraw", () => specAnalysisClient.withdraw(project.id, r.question!.id))}>Withdraw</button>
            )}
          </div>
        )}
        {r.changed && <p className="ssa-banner">The requirement's text changed in {view.baselineLabel || "the draft"} since it was reviewed: review it again{r.suspect ? `; its ${L.linked.toLowerCase()} are suspect until they are generated again` : ""}.</p>}
        <div className="ssa-actions">
          <button type="button" className={`ssa-btn ssa-btn--sm${r.status === "accepted" ? " is-ok" : ""}`} disabled={!!busy || qOpen || (r.status === "question" && r.question?.outcome === "changed")}
            onClick={() => run(r.key, () => specAnalysisClient.review(project.id, stage, [r.key], r.status === "accepted" ? "" : "accepted"))}>Accept</button>
          <button type="button" className={`ssa-btn ssa-btn--sm${qOpen || askOpen ? " is-warn" : ""}`} disabled={!!busy || qOpen}
            onClick={() => setAsking({ ...asking, [r.key]: !asking[r.key] })}>Question</button>
          <button type="button" className={`ssa-btn ssa-btn--sm${r.status === "na" ? " is-err" : ""}`} disabled={!!busy || qOpen}
            onClick={() => run(r.key, () => specAnalysisClient.review(project.id, stage, [r.key], r.status === "na" ? "" : "na"))}>{L.na}</button>
          <span className="ssa-grow" />
          {busy === `gen:${r.key}` ? <span className="ssa-src"><span className="ssa-spin" aria-hidden /> {L.busy}</span> : (
            <button type="button" className={`ssa-btn ssa-btn--sm${r.links && !r.suspect ? "" : " ssa-btn--primary"}`}
              disabled={!!busy || r.status !== "accepted"} title={r.status !== "accepted" ? "Accept the requirement first" : undefined}
              onClick={() => run(`gen:${r.key}`, () => specAnalysisClient.generate(project.id, stage, [r.key]))}>
              {r.links ? (r.suspect ? `${L.gen} again` : "Regenerate") : L.gen}
            </button>
          )}
        </div>
        {askOpen && (
          <div className="ssa-ask">
            <textarea aria-label={`Question on ${r.id}`} placeholder="Question for System Engineering"
              value={drafts[r.key] ?? (r.notes[0] ?? "")} onChange={(e) => setDrafts({ ...drafts, [r.key]: e.target.value })} />
            <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || !(drafts[r.key] ?? r.notes[0] ?? "").trim()}
              onClick={() => run(r.key, async () => {
                const v = await specAnalysisClient.ask(project.id, stage, r.key, drafts[r.key] ?? r.notes[0] ?? "");
                setAsking({ ...asking, [r.key]: false });
                return v;
              })}>Send to System Engineering</button>
          </div>
        )}
        {r.links && <div className={`ssa-links${r.suspect ? " is-suspect" : ""}`}>{L.linked}: {linkChips(r)}{r.suspect && <span className="ssa-pill is-warn">Suspect</span>}</div>}
      </li>
    );
  };

  const all = feats.flatMap((f) => f.requirements.map((r) => ({ f, r })));
  const s = view.summary;
  const trace = (
    <>
      <div className="ssa-stats">
        <div><b>{s.total}</b><span>Requirements</span></div>
        <div><b>{s.reviewed}</b><span>Reviewed</span></div>
        <div><b>{s.questions}</b><span>Questions open</span></div>
        <div><b>{pct(s.linked, s.total)}%</b><span>{stage === "vv" ? "Covered by tests" : "Allocated to software"}</span></div>
        <div><b>{stage === "vv" ? all.reduce((n, x) => n + (x.r.links?.tests?.length ?? 0), 0) : all.filter((x) => x.r.links?.swr).length}</b>
          <span>{stage === "vv" ? "Test cases" : "Software requirements"}, each from a requirement</span></div>
      </div>
      <div className="ssa-tablewrap">
        <table className="ssa-table" aria-label="Traceability">
          <thead><tr><th>Feature</th><th>Requirement</th><th>Type</th><th>Review</th>
            {stage === "vv" ? <><th>Test cases</th><th>Kind</th></> : <><th>Software requirement</th><th>SWC · runnable</th><th>Code</th></>}</tr></thead>
          <tbody>
            {all.map(({ f, r }) => (
              <tr key={r.key}>
                <td className="ssa-mono">{f.code}</td>
                <td><button type="button" className="ssa-rid" onClick={() => { setCode(f.code); setMode("analysis"); setSel(r.key); setSig(""); }}>{r.id}</button></td>
                <td>{r.type}</td>
                <td>{statusPill(r, stage)}</td>
                {stage === "vv" ? (
                  <>
                    <td>{r.links?.tests?.length ? linkChips(r) : <span className="ssa-src">none</span>}</td>
                    <td className="ssa-src">{r.links?.tests?.length ? r.links.tests.some((t) => t.manual) ? "needs a tester" : "automated" : ""}</td>
                  </>
                ) : (
                  <>
                    <td>{r.links?.swr ? <button type="button" className="ssa-tc" onClick={() => setDrawer({ key: r.key })}>{r.links.swr.id}</button> : <span className="ssa-src">none</span>}</td>
                    <td className="ssa-mono">{r.links?.swr ? `${r.links.swr.swc}.${r.links.swr.runnable}` : ""}</td>
                    <td className="ssa-src">{r.links?.swr?.code ?? ""}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );

  return (
    <section className="ssa" data-testid="spec-analysis">
      <p className="ssa-base">
        {view.baselineLabel ? <>{view.stageLabel} works on <b>{view.baselineLabel}</b>: requirements and signals are read from this frozen baseline.</>
          : <>{view.stageLabel} has no baseline yet: this shows the live System Engineering draft.</>}
        {" "}A question goes to System Engineering (Analysis): a "no change" answer closes it in this baseline, a changed requirement comes with the next one.
      </p>
      {error && <p className="ssa-error" role="alert">{error}</p>}
      <div className="ssa-main">
        <aside className="ssa-card ssa-list">
          <div className="ssa-card__head"><h3>Features</h3><span className="ssa-pill">{feats.length}</span></div>
          <input className="ssa-search" type="search" placeholder="Search features or requirements" aria-label="Search features or requirements"
            value={q} onChange={(e) => setQ(e.target.value)} />
          <ul aria-label="Features">
            {shown.map((f) => {
              const st = stat(f);
              return (
                <li key={f.code}>
                  <button type="button" className={`ssa-feat${f.code === cur?.code ? " is-on" : ""}`} aria-pressed={f.code === cur?.code}
                    onClick={() => { setCode(f.code); setMode("analysis"); setSig(""); setSel(""); }}>
                    <span className="ssa-feat__top"><span className="ssa-mono ssa-cyan">{f.short} · {f.code}</span>{f.asil && <span className="ssa-pill">{f.asil}</span>}</span>
                    <span className="ssa-feat__name">{f.name}</span>
                    <span className="ssa-meter"><span>Reviewed</span><span className="ssa-bar"><i style={{ width: `${pct(st.rv, st.t)}%` }} /></span><span>{st.rv}/{st.t}</span></span>
                    <span className="ssa-meter"><span>{L.meter}</span><span className="ssa-bar"><i className="is-ok" style={{ width: `${pct(st.c, st.t)}%` }} /></span><span>{pct(st.c, st.t)}%</span></span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        <div className="ssa-card ssa-detail">
          <div className="ssa-card__head">
            <h3>{mode === "trace" ? `Traceability${view.baselineLabel ? `, ${view.baselineLabel}` : ""}` : cur?.name}</h3>
            {mode === "analysis" && cur && <span className="ssa-pill ssa-mono">{cur.short}_{cur.code}</span>}
            <span className="ssa-grow" />
            <div className="ssa-seg" role="group" aria-label="View">
              <button type="button" aria-pressed={mode === "analysis"} className={mode === "analysis" ? "is-on" : ""} onClick={() => setMode("analysis")}>Feature analysis</button>
              <button type="button" aria-pressed={mode === "trace"} className={mode === "trace" ? "is-on" : ""} onClick={() => setMode("trace")}>Traceability</button>
            </div>
          </div>
          {mode === "trace" || !cur ? trace : (
            <>
              <p className="ssa-meta">
                <span>Source: <span className="ssa-mono">{cur.document || "—"}</span></span>
                <span>{cur.signals.filter((x) => !x.out).length} inputs</span>
                <span>{cur.signals.filter((x) => x.out).length} outputs</span>
                <span>{cur.requirements.length} requirements</span>
                <span>{stat(cur).rv} reviewed</span>
                <span>{pct(stat(cur).c, stat(cur).t)}% {L.cov}</span>
              </p>
              {cur.purpose && <p className="ssa-purpose">{cur.purpose}</p>}
              <div className="ssa-card ssa-inner">
                <div className="ssa-card__head"><h4>Block diagram</h4><span className="ssa-grow" /><span className="ssa-src">Click a signal to see the requirements that use it</span></div>
                <div className="ssa-diagwrap"><BlockDiagram f={cur} hl={hl} onPick={(n) => { setSig(sig === n ? "" : n); setSel(""); }} /></div>
                <p className="ssa-legend">
                  {Object.keys(VIA_NAME).filter((k) => cur.signals.some((x) => x.via === k)).map((k) => (
                    <span key={k}><i style={{ background: VIA_COLOR[k] }} />{VIA_NAME[k]}</span>
                  ))}
                  <span>Signals, buses, messages and pins are from {view.baselineLabel || "the live draft"}.</span>
                </p>
              </div>
              <div className="ssa-card ssa-inner">
                <div className="ssa-card__head">
                  <h4>Requirements</h4><span className="ssa-grow" />
                  <label className="ssa-src"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Only open ones</label>
                  <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy || !acceptable.length}
                    onClick={() => run("accept-all", () => specAnalysisClient.review(project.id, stage, acceptable.map((r) => r.key), "accepted"))}>
                    Accept all not reviewed ({acceptable.length})</button>
                  <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || !generatable.length}
                    onClick={() => run("gen-all", () => specAnalysisClient.generate(project.id, stage, generatable.map((r) => r.key)))}>
                    {busy === "gen-all" ? L.busy : `${L.genAll} (${generatable.length})`}</button>
                </div>
                {cur.derived && <p className="ssa-banner">{cur.document || "The document"} has no numbered requirements: one requirement per state transition is shown, with the transition's ID.</p>}
                {sig && (
                  <p className="ssa-filter">Showing {reqs.length} of {cur.requirements.length} requirements that use <span className="ssa-chip">{sig}</span>
                    <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => setSig("")}>Show all</button></p>
                )}
                <ul className="ssa-reqs" aria-label="Requirements">{reqs.map((r) => reqRow(cur, r))}</ul>
                {!reqs.length && <p className="ssa-empty">No requirement to show.</p>}
              </div>
            </>
          )}
        </div>
      </div>

      {drawer && dReq && dFeat && (
        <aside className="ssa-drawer" aria-label={stage === "vv" ? "Test case" : "Software requirement"}>
          {stage === "vv" && drawer.test !== undefined && dReq.links?.tests?.[drawer.test] ? (() => {
            const t = dReq.links!.tests![drawer.test!];
            return (
              <>
                <div className="ssa-card__head">
                  <h3 className="ssa-mono">{t.id}</h3><span className="ssa-pill">{t.type}</span>
                  {t.manual && <span className="ssa-pill is-warn">Needs a tester</span>}
                  <span className="ssa-grow" /><button type="button" className="ssa-btn ssa-btn--sm" onClick={() => setDrawer(null)}>Close</button>
                </div>
                <div className="ssa-dsec"><b>{t.title}</b>
                  <p className="ssa-src">Verifies {dReq.id} · {dFeat.short} {dReq.where} · {t.fromSpec ? "from the test specification" : "written from the requirement's own words"}</p></div>
                <div className="ssa-dsec"><h4>Preconditions</h4><ul>{t.pre.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
                <div className="ssa-dsec"><h4>Test actions</h4><ol>{t.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></div>
                <div className="ssa-dsec"><h4>Expected results</h4><ul>{t.expected.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
                <div className="ssa-dsec"><h4>Pass criteria</h4><ul>{t.pass.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
                {t.fromSpec && <p className="ssa-dsec ssa-src">The Python and CAPL functions of {t.id} are in Automation; the whole sheet is in Test specification.</p>}
              </>
            );
          })() : dReq.links?.swr ? (() => {
            const w = dReq.links!.swr!;
            return (
              <>
                <div className="ssa-card__head">
                  <h3 className="ssa-mono">{w.id}</h3><span className="ssa-pill">Software requirement</span>{w.asil && <span className="ssa-pill">{w.asil}</span>}
                  <span className="ssa-grow" /><button type="button" className="ssa-btn ssa-btn--sm" onClick={() => setDrawer(null)}>Close</button>
                </div>
                <div className="ssa-dsec"><p className="ssa-src">Derived from {dReq.id} · {dFeat.short} {dReq.where}</p><p>{w.text}</p></div>
                <div className="ssa-dsec"><h4>Allocated to</h4><ul>
                  <li><span className="ssa-mono">{w.swc}</span> (application SWC), code file <span className="ssa-mono">{w.code}</span></li>
                  <li>Runnable <span className="ssa-mono">{w.runnable}</span>, {w.periodMs} ms timing event</li>
                  {w.dem.map((x) => <li key={x}>{x}</li>)}
                </ul></div>
                <div className="ssa-dsec"><h4>Ports and BSW routes</h4>
                  <div className="ssa-tablewrap"><table className="ssa-table"><thead><tr><th>Port</th><th>Direction</th><th>Route</th></tr></thead>
                    <tbody>{w.ports.map((p) => <tr key={p.port}><td className="ssa-mono">{p.port}</td><td>{p.direction === "provide" ? "Provide" : "Require"}</td><td className="ssa-src">{p.route}</td></tr>)}</tbody>
                  </table></div>
                  {!w.ports.length && <p className="ssa-src">The requirement names none of the feature's signals.</p>}
                </div>
              </>
            );
          })() : null}
        </aside>
      )}
    </section>
  );
}

/** System Engineering's side: the questions Software Design and V&V raised, answered here. */
export function SpecQuestionsPanel({ projectId }: { projectId: string }) {
  const [qs, setQs] = useState<import("../../api/specAnalysisClient").SpecQuestion[] | null>(null);
  const [text, setText] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  useEffect(() => {
    specAnalysisClient.questions(projectId).then((r) => setQs(r.questions)).catch(() => setQs([]));
  }, [projectId]);
  if (!qs || !qs.length) return null;
  const open = qs.filter((x) => x.status === "open");
  const answer = async (id: string, outcome: "no_change" | "changed") => {
    setBusy(id); setError("");
    try { setQs((await specAnalysisClient.answer(projectId, id, text[id] ?? "", outcome)).questions); }
    catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };
  return (
    <section className="ssa-card ssa-qpanel" aria-label="Questions from Software Design and V&V">
      <div className="ssa-card__head"><h3>Questions from Software Design and V&amp;V</h3><span className={`ssa-pill${open.length ? " is-warn" : " is-ok"}`}>{open.length} open</span></div>
      <p className="ssa-src">Asked in System specification analysis. A baseline waits until each is answered (or waived).
        "No change" closes it in the stage's baseline; "Requirement changes" means you change the requirement here, and it comes with the next baseline.</p>
      {error && <p className="ssa-error" role="alert">{error}</p>}
      <ul className="ssa-reqs">
        {qs.slice().reverse().map((x) => (
          <li key={x.id} className="ssa-req">
            <div className="ssa-req__top">
              <b className="ssa-mono">{x.id}</b><span className="ssa-rid">{x.reqId}</span><span className="ssa-pill">{x.stage === "vv" ? "V&V" : "Software Design"}</span>
              <span className="ssa-src">{x.feature} · {x.baselineLabel || "draft"} · {x.by}</span>
              <span className="ssa-req__state">{x.status === "open" ? <span className="ssa-pill is-warn">Open</span>
                : x.status === "withdrawn" ? <span className="ssa-pill">Withdrawn</span>
                  : <span className="ssa-pill is-ok">{x.outcome === "changed" ? "Answered · requirement changes" : "Answered · no change"}</span>}</span>
            </div>
            <p className="ssa-src">{x.requirement}</p>
            <p className="ssa-req__text">{x.text}</p>
            {x.status === "answered" && <p className="ssa-q__answer">{x.answer} <small>· {x.answeredBy}</small></p>}
            {x.status === "open" && (
              <div className="ssa-ask">
                <textarea aria-label={`Answer to ${x.id}`} placeholder="Answer" value={text[x.id] ?? ""} onChange={(e) => setText({ ...text, [x.id]: e.target.value })} />
                <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || !(text[x.id] ?? "").trim()} onClick={() => answer(x.id, "no_change")}>Answer · no change</button>
                <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy || !(text[x.id] ?? "").trim()} onClick={() => answer(x.id, "changed")}>Answer · requirement changes</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
