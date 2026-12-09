// System specification analysis: one screen in Software Design and in Validation & Verification (KARNEX, 2026-12-08,
// approved mock-up https://claude.ai/artifact/FD3hMb4wf8q9Wn7UUQ1MDa). Per feature of the stage's System Engineering
// baseline: a block diagram of its inputs and outputs, and its requirements to review (accept, question, not testable /
// not for software). Accepted requirements get test cases (V&V) or a software requirement allocated to a SWC,
// runnable and ports (Software Design); every requirement links to them. Server: app/services/spec_analysis.py.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../../types/project";
import {
  designSent, specAnalysisClient, type DeltaItem, type RetiredRequirement, type SpecFeature, type SpecRequirement, type SpecSignal, type SpecStage, type SpecView,
} from "../../api/specAnalysisClient";

const COVERAGE_TEXT: Record<string, string> = {
  covered: "Covered", no_tests: "Pending test specification · no test case", draft: "Pending test specification · test cases in draft",
  in_review: "Pending test specification · test cases in review",
};
const TEST_STATE: Record<string, string> = { draft: "draft", changed: "changed", reviewed: "reviewed", approved: "approved", retired: "retired" };

function coveragePill(r: SpecRequirement) {
  if (!r.coverage || r.coverage === "na") return null;
  return <span className={`ssa-pill ${r.coverage === "covered" ? "is-ok" : "is-warn"}`}>{COVERAGE_TEXT[r.coverage]}</span>;
}

/** The stage moved to a newer baseline: analyse the changes since the one its work was on. The changes are shown on the
 *  requirements of the register (KARNEX, 2026-12-08: "System Specification Analysis should be created and mainted, it
 *  shouldn't be deleted and show the replica of the system specification"): this is only their summary. */
function SyncPanel({ view, busy, onlyChanges, onOnlyChanges, onSync, onAccept }: {
  view: SpecView; busy: string; onlyChanges: boolean; onOnlyChanges: (on: boolean) => void; onSync: () => void; onAccept: (keys: string[] | null) => void;
}) {
  const d = view.delta;
  const behind = view.sync?.behind;
  if (!behind && !d) return null;
  const n = (k: DeltaItem["kind"]) => (d ? d.items.filter((i) => i.kind === k).length : 0);
  return (
    <section className="ssa-card ssa-sync" aria-label="Baseline changes">
      {behind && (
        <div className="ssa-sync__behind">
          <span>{view.stageLabel} now works on <b>{view.baselineLabel}</b>; its analysis is still on <b>{view.sync!.basisLabel}</b>.</span>
          <button type="button" className="ssa-btn ssa-btn--primary" disabled={!!busy} onClick={onSync}>
            {busy === "sync" ? "Analysing…" : `Analyse changes since ${view.sync!.basisLabel}`}</button>
        </div>
      )}
      {d && (d.first ? (
        <p className="ssa-delta__counts" aria-label="Change counts">
          First analysis on <b>{d.toLabel}</b>: {d.fromLabel} held no requirement, so there is nothing to compare. Every requirement
          below is in the register with its own ID, to review.
        </p>
      ) : (
        <div className="ssa-card__head">
          <p className="ssa-delta__counts" aria-label="Change counts">
            Changes from <b>{d.fromLabel}</b> to <b>{d.toLabel}</b>: <span className="is-add">{n("added")} new</span> ·{" "}
            <span className="is-chg">{n("changed")} changed</span> · <span className="is-del">{n("removed")} removed</span> · {d.unchanged} unchanged
            {view.stage === "vv" ? ` · ${d.carried} reviewed or approved test cases carried over` : ""}
            {d.open ? ` · ${d.open} to accept` : " · all accepted"}. Each change is marked on its requirement below.
          </p>
          <span className="ssa-grow" />
          <label className="ssa-src"><input type="checkbox" checked={onlyChanges} onChange={(e) => onOnlyChanges(e.target.checked)} /> Show only changed requirements</label>
          <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || !d.open} onClick={() => onAccept(null)}>
            Accept all changes ({d.open})</button>
        </div>
      ))}
    </section>
  );
}

/** The change the last sync made to a requirement, on its row. */
function ChangeMark({ r }: { r: SpecRequirement }) {
  const c = r.change;
  if (!c) return null;
  return (
    <div className={`ssa-change is-${c.kind}`} aria-label={`Change of ${r.id}`}>
      <span className={`ssa-pill is-${c.kind === "added" ? "added" : "changed"}`}>{c.kind === "added" ? `New in ${c.toLabel}` : `Changed in ${c.toLabel}`}</span>
      {c.status === "accepted" ? <span className="ssa-src"> change accepted{c.by ? ` by ${c.by}` : ""}</span>
        : <span className="ssa-src"> reviewing it accepts the change</span>}
      {c.kind === "changed" && (
        <p className="ssa-diff" aria-label={`Difference of ${r.id}`}>
          {c.diff.map((p, k) => (p.t === "del" ? <del key={k}>{p.s} </del> : p.t === "add" ? <ins key={k}>{p.s} </ins> : <span key={k}>{p.s} </span>))}
        </p>
      )}
    </div>
  );
}

/** Requirements a newer baseline removed: kept in the register, struck through, with their last baseline. */
function RemovedList({ list, busy, onAccept }: { list: RetiredRequirement[]; busy: string; onAccept: (key: string) => void }) {
  return (
    <ul className="ssa-reqs ssa-removed" aria-label="Removed requirements">
      {list.map((x) => (
        <li key={x.key} className="ssa-req is-removed">
          <div className="ssa-req__top">
            <b className="ssa-mono">{x.id}</b>{x.sysRef && <span className="ssa-pill ssa-mono">↑ {x.sysRef}</span>}
            <span className="ssa-pill is-removed">Removed in {x.removedIn}</span>
            <span className="ssa-src">last in {x.lastIn || "the earlier baseline"}{x.lastStatus ? ` · was ${x.lastStatus}` : ""}</span>
            <span className="ssa-grow" />
            {x.accepted ? <span className="ssa-pill is-ok">Removal accepted</span>
              : <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy} onClick={() => onAccept(x.key)}>Accept removal</button>}
          </div>
          <p className="ssa-req__text"><del>{x.text}</del></p>
        </li>
      ))}
    </ul>
  );
}

import "./specAnalysis.css";

const LABEL: Record<SpecStage, { accept: string; na: string; gen: string; genAll: string; linked: string; meter: string; busy: string; cov: string; role: string }> = {
  vv: { accept: "Accept for test", na: "Not testable", gen: "Generate test cases", genAll: "Generate tests for all accepted", linked: "Test cases",
    meter: "Tested", busy: "Writing test cases…", cov: "with test cases", role: "tester" },
  swdesign: { accept: "Accept for development", na: "Not for software", gen: "Generate software design", genAll: "Generate design for all accepted",
    linked: "Software design", meter: "Allocated", busy: "Allocating to SWC, runnable and ports…", cov: "allocated to software",
    role: "software engineer" },
  hwdesign: { accept: "Accept for hardware", na: "Not for hardware", gen: "Generate hardware requirement", genAll: "Generate HW requirements for all accepted",
    linked: "Hardware requirement", meter: "Allocated", busy: "Allocating to the hardware architecture…", cov: "allocated to hardware",
    role: "hardware engineer" },
};
const ACCEPTED: Record<SpecStage, string> = { vv: "accepted for test", swdesign: "accepted for development", hwdesign: "accepted for hardware" };

/**
 * The whole stage at once, shown in every view (KARNEX, 2026-12-09: "We have should have one button "Accept All" for
 * Accept for Development for all requirement under the system specification analysis in software design .same button
 * proposed under Hardware and Validation too"; "Then it can show generate software design for all and then move into
 * software requirements"): 1 accept every open requirement of every feature, 2 generate the software design (test
 * cases in V&V) of every accepted one that has none, 3 (Software Design) confirm every draft into Software requirements.
 * Hardware Design accepts only: its hardware requirements are made in Hardware architecture.
 */
function StageFlow({ stage, feats, busy, onAccept, onGenerate, onConfirm, onOpenTab }: {
  stage: SpecStage; feats: SpecFeature[]; busy: string; onAccept: (keys: string[]) => void; onGenerate: (keys: string[]) => void;
  onConfirm: (keys: string[]) => void; onOpenTab?: (tab: string) => void;
}) {
  const L = LABEL[stage];
  const every = feats.flatMap((f) => f.requirements);
  const open = every.filter(toAccept);
  const accepted = every.filter((r) => r.status === "accepted");
  const gen = stage === "hwdesign" ? [] : accepted.filter((r) => !r.links || r.suspect);
  const drafts = stage === "swdesign" ? accepted.filter((r) => r.links?.swr && !r.suspect && !designSent(r.links)) : [];
  const sent = stage === "swdesign" ? accepted.filter((r) => r.links?.swr && !r.suspect && designSent(r.links)).length : 0;
  const left = every.filter((r) => r.status === "question" || r.status === "deferred").length;
  const off = !!busy;
  const step = (n: number) => <span className="ssa-flow__n" aria-hidden>{n}</span>;
  return (
    <div className="ssa-flow" role="group" aria-label="All features at once">
      <button type="button" className={`ssa-btn ssa-btn--sm${open.length ? " ssa-btn--primary" : ""}`} disabled={off || !open.length}
        onClick={() => onAccept(open.map((r) => r.key))}>
        {step(1)}{busy === "accept-all" ? "Accepting…" : `${L.accept.replace(/^Accept /, "Accept all ")} (${open.length})`}</button>
      {stage !== "hwdesign" && <>
        <span className="ssa-flow__arrow" aria-hidden>→</span>
        <button type="button" className={`ssa-btn ssa-btn--sm${!open.length && gen.length ? " ssa-btn--primary" : ""}`} disabled={off || !gen.length}
          onClick={() => onGenerate(gen.map((r) => r.key))}>
          {step(2)}{busy === "gen-stage" ? L.busy : `${stage === "vv" ? "Generate test cases" : "Generate software design"} for all accepted (${gen.length})`}</button>
      </>}
      {stage === "swdesign" && <>
        <span className="ssa-flow__arrow" aria-hidden>→</span>
        <button type="button" className={`ssa-btn ssa-btn--sm${!gen.length && drafts.length ? " ssa-btn--primary" : ""}`} disabled={off || !drafts.length}
          onClick={() => onConfirm(drafts.map((r) => r.key))}>
          {step(3)}{busy === "confirm-stage" ? "Sending to Software requirements…" : `Confirm all drafts into Software requirements (${drafts.length})`}</button>
        {sent > 0 && onOpenTab && <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => onOpenTab("swreq")}>Open Software requirements ({sent})</button>}
      </>}
      {stage === "hwdesign" && !open.length && accepted.length > 0 && (
        <span className="ssa-src" role="status" aria-label="Hardware requirements decided">Every hardware requirement is decided ({accepted.length} accepted).{" "}
          {onOpenTab && <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => onOpenTab("hwarch")}>Open Hardware architecture</button>}</span>
      )}
      {left > 0 && <span className="ssa-src">{left} with an open question or deferred are left as they are.</span>}
    </div>
  );
}

const VIA_COLOR: Record<string, string> = { can: "#3b82f6", lin: "#a78bfa", hw: "#f59e0b", internal: "#64748b", net: "#22d3ee" };
const VIA_NAME: Record<string, string> = { can: "CAN", lin: "LIN", hw: "Hardwired", internal: "Internal", net: "Other network" };

function where(s: SpecSignal): string {
  if (s.via === "hw") return [s.pin ? `Pin ${s.pin}` : "Pin", s.pinName, s.debounce ? `debounce ${s.debounce} ms` : ""].filter(Boolean).join(" · ");
  if (s.via === "internal") return s.out ? "to other features" : "from another feature";
  return [s.bus, [s.msgId, s.msg].filter(Boolean).join(" "), s.cycle ? `${s.cycle} ms` : ""].filter(Boolean).join(" · ");
}

/** What an "Accept all" takes: a requirement not reviewed yet (or changed since its review), or one whose question System
 *  Engineering answered with no change ("review again"). An open question, a deferred requirement and one already
 *  decided (accepted, not for software / hardware, not testable) stay as they are. */
const toAccept = (r: SpecRequirement) => (!r.status && r.question?.status !== "open") || r.status === "answered";

function statusPill(r: SpecRequirement, stage: SpecStage) {
  if (r.status === "accepted") return <span className="ssa-pill is-ok">Accepted</span>;
  if (r.status === "na") return <span className="ssa-pill is-err">{LABEL[stage].na}</span>;
  if (r.status === "deferred") return <span className="ssa-pill is-warn">Deferred · not supported in this baseline, decided in a future release</span>;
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

// the last analysis shown per project and stage: opening the stage again shows it at once while it is read again
// (KARNEX, 2026-12-09: "Reading the requirements" every time the stage is opened)
const SEEN = new Map<string, SpecView>();
export const forgetSeenAnalysis = () => SEEN.clear();

export function SpecAnalysisArea({ project, stage, onChanged, onOpenTab }: {
  project: Project; stage: SpecStage; onChanged?: () => void; onOpenTab?: (tab: string) => void;
}) {
  const L = LABEL[stage];
  const [view, setView] = useState<SpecView | null>(() => SEEN.get(`${project.id}:${stage}`) ?? null);
  useEffect(() => { if (view) SEEN.set(`${project.id}:${stage}`, view); }, [view, project.id, stage]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [code, setCode] = useState("");
  // every requirement of the baseline, grouped by feature, is the first view (KARNEX, 2026-12-08)
  const [mode, setMode] = useState<"all" | "analysis" | "trace">("all");
  const [sig, setSig] = useState("");
  const [sel, setSel] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState<Record<string, boolean>>({});
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [q, setQ] = useState("");
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [onlyChanges, setOnlyChanges] = useState(false);

  // a newly chosen baseline is synchronised and analysed straight away (KARNEX, 2026-12-08: "When user select the base
  // line … should start the synchronization and start the Analysis for all features"); the changes found are shown,
  // and accepting them stays the engineer's (in V&V accepting marks requirements pending test specification)
  const autoSynced = useRef("");
  const load = useCallback(() => {
    setError("");
    specAnalysisClient.get(project.id, stage).then(async (v) => {
      setView(v);
      if (v.sync?.behind && v.baselineId && autoSynced.current !== v.baselineId) {
        autoSynced.current = v.baselineId;
        setBusy("sync");
        try { setView(await specAnalysisClient.sync(project.id, stage)); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
      }
    }).catch((e: Error) => setError(e.message));
  }, [project.id, stage]);
  useEffect(load, [load]);

  const run = async (what: string, fn: () => Promise<SpecView>) => {
    setBusy(what); setError("");
    try { setView(await fn()); onChanged?.(); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };

  // each requirement's buttons work on their own (KARNEX, 2026-12-09: "All the requirement related buttons must be
  // handled independently"): a click marks only its requirement busy and shows its new state at once; the server's
  // answer is taken when no other requirement is waiting (after overlapping clicks the analysis is read again)
  const [rowBusy, setRowBusy] = useState<Record<string, string>>({});
  const inflight = useRef(0);
  const overlapped = useRef(false);
  const runRow = async (key: string, what: string, patch: Partial<SpecRequirement> | null, fn: () => Promise<SpecView>) => {
    setRowBusy((b) => ({ ...b, [key]: what })); setError("");
    if (patch) setView((v) => v && { ...v, features: v.features.map((f) => ({ ...f, requirements: f.requirements.map((x) => (x.key === key ? { ...x, ...patch } : x)) })) });
    if (inflight.current > 0) overlapped.current = true;
    inflight.current += 1;
    let got: SpecView | null = null;
    try { got = await fn(); onChanged?.(); } catch (e) { setError((e as Error).message); overlapped.current = true; }
    inflight.current -= 1;
    if (inflight.current === 0) {
      if (overlapped.current) {
        overlapped.current = false;
        try { got = await specAnalysisClient.get(project.id, stage); } catch { /* keep what is shown */ }
      }
      if (got) setView(got);
    }
    setRowBusy((b) => { const n = { ...b }; delete n[key]; return n; });
  };
  const anyRow = Object.keys(rowBusy).length > 0;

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
        <p className="ssa-empty" role="status">{view.empty || "No features yet: System Engineering reads them from the feature specifications in Collect system specifications and Analysis."}</p>
      </section>
    );
  }

  const selReq = cur?.requirements.find((r) => r.key === sel);
  const hl = new Set<string>(sig ? [sig] : selReq?.signals ?? []);
  const reqs = (cur?.requirements ?? []).filter((r) => (!sig || r.signals.includes(sig)) && (!onlyOpen || !(r.status === "accepted" && r.links && !r.suspect) && r.status !== "na"));
  const acceptable = (cur?.requirements ?? []).filter(toAccept);
  const generatable = (cur?.requirements ?? []).filter((r) => r.status === "accepted" && (!r.links || r.suspect));
  const confirmable = stage === "swdesign" ? (cur?.requirements ?? []).filter((r) => r.status === "accepted" && r.links?.swr && !r.suspect && !designSent(r.links)) : [];
  const stat = (f: SpecFeature) => {
    const t = f.requirements.length;
    return { t, rv: f.requirements.filter((r) => r.status === "accepted" || r.status === "na").length,
      c: f.requirements.filter((r) => (stage === "vv" ? r.coverage === "covered" : !!r.links && !r.suspect)).length };
  };
  const pct = (a: number, b: number) => (b ? Math.round((a * 100) / b) : 0);
  const dReq = drawer ? feats.flatMap((f) => f.requirements).find((r) => r.key === drawer.key) : undefined;
  const dFeat = drawer ? feats.find((f) => f.requirements.some((r) => r.key === drawer.key)) : undefined;

  const linkChips = (r: SpecRequirement) => {
    if (!r.links) return null;
    if (stage === "vv") {
      return (r.links.tests ?? []).map((t, i) => (
        <button key={t.id} type="button" className={`ssa-tc${t.manual ? " is-man" : ""}`} title={t.title} onClick={() => setDrawer({ key: r.key, test: i })}>
          {t.id}{r.testStates?.[t.id] ? <small className={`ssa-ts is-${r.testStates[t.id]}`}> · {TEST_STATE[r.testStates[t.id]] ?? r.testStates[t.id]}</small> : null}
        </button>
      ));
    }
    const h = r.links.hwr;
    if (h) {
      return (
        <>
          <button type="button" className="ssa-tc" onClick={() => setDrawer({ key: r.key })}>{h.id}</button>
          <span aria-hidden>→</span>
          {h.allocation.map((a, i) => (
            <button key={i} type="button" className="ssa-tc" title={a.what} onClick={() => setDrawer({ key: r.key })}>
              {[a.element, a.interface, a.pin && `pin ${a.pin}`].filter(Boolean).join(" · ") || a.what}</button>
          ))}
        </>
      );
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
    const decided = r.status === "accepted" || r.status === "na";
    const mine = !!rowBusy[r.key];
    return (
      <li key={r.key} id={`ssa-${r.key}`} className={`ssa-req${sel === r.key ? " is-sel" : ""}`}>
        <div className="ssa-req__top">
          <button type="button" className="ssa-rid" onClick={() => { setSel(sel === r.key ? "" : r.key); setSig(""); }}>{r.id}</button>
          <span className="ssa-pill">{r.type}</span>
          {r.asil && <span className="ssa-pill">{r.asil}</span>}
          {r.sysRef && <span className="ssa-pill ssa-mono" title="System requirement this requirement traces to">↑ {r.sysRef}</span>}
          <span className="ssa-src">{f.short} · {r.where}{r.derived ? " · from the state machine (no numbered requirement)" : ""}</span>
          <span className="ssa-req__state">{statusPill(r, stage)}{stage === "vv" && coveragePill(r)}</span>
        </div>
        <p className="ssa-req__text">{r.text}</p>
        <ChangeMark r={r} />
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
                <small> · {r.question.outcome === "changed" ? "the requirement must change: deferred, decided in a future release" : "no change to the requirement"}</small>
              </div>
            ) : (
              <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy || !!rowBusy[r.key]}
                onClick={() => void runRow(r.key, "withdraw", null, () => specAnalysisClient.withdraw(project.id, r.question!.id))}>Withdraw question</button>
            )}
          </div>
        )}
        {r.changed && <p className="ssa-banner">The requirement's text changed in {view.baselineLabel || "the draft"} since it was reviewed: review it again{r.suspect ? `; its ${L.linked.toLowerCase()} are suspect until they are generated again` : ""}.</p>}
        <div className="ssa-actions">
          {decided ? (
            <>
              {/* decided: the decision stays, its button is off; Withdraw takes it back (KARNEX, 2026-12-09) */}
              <button type="button" className={`ssa-btn ssa-btn--sm ${r.status === "accepted" ? "is-ok" : "is-err"}`} disabled
                aria-label={`${r.id}: ${r.status === "accepted" ? "Accepted" : L.na}`}>{r.status === "accepted" ? "✓ Accepted" : `✓ ${L.na}`}</button>
              <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy || mine}
                title={r.status === "accepted" ? "Take the acceptance back: the requirement is not reviewed again" : undefined}
                onClick={() => void runRow(r.key, "undo", { status: "" }, () => specAnalysisClient.review(project.id, stage, [r.key], ""))}>Withdraw</button>
            </>
          ) : (
            <>
              <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy || mine || qOpen || r.status === "deferred" || (r.status === "question" && r.question?.outcome === "changed")}
                onClick={() => void runRow(r.key, "accept", { status: "accepted" }, () => specAnalysisClient.review(project.id, stage, [r.key], "accepted"))}>{L.accept}</button>
              <button type="button" className={`ssa-btn ssa-btn--sm${qOpen || askOpen ? " is-warn" : ""}`} disabled={!!busy || mine || qOpen || r.status === "deferred"}
                onClick={() => setAsking({ ...asking, [r.key]: !asking[r.key] })}>Question</button>
              <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy || mine || qOpen || r.status === "deferred"}
                onClick={() => void runRow(r.key, "na", { status: "na" }, () => specAnalysisClient.review(project.id, stage, [r.key], "na"))}>{L.na}</button>
            </>
          )}
          {mine && rowBusy[r.key] !== "gen" && <span className="ssa-src"><span className="ssa-spin" aria-hidden /> {rowBusy[r.key] === "confirm" ? "Sending to Software requirements…" : "Saving…"}</span>}
          <span className="ssa-grow" />
          {stage === "hwdesign" ? null : rowBusy[r.key] === "gen" ? <span className="ssa-src"><span className="ssa-spin" aria-hidden /> {L.busy}</span> : (
            <button type="button" className={`ssa-btn ssa-btn--sm${r.links && !r.suspect ? "" : " ssa-btn--primary"}`}
              disabled={!!busy || mine || r.status !== "accepted"} title={r.status !== "accepted" ? "Accept the requirement first" : undefined}
              onClick={() => void runRow(r.key, "gen", null, () => specAnalysisClient.generate(project.id, stage, [r.key]))}>
              {r.links ? (r.suspect ? `${L.gen} again` : "Regenerate") : L.gen}
            </button>
          )}
        </div>
        {askOpen && (
          <div className="ssa-ask">
            <textarea aria-label={`Question on ${r.id}`} placeholder="Question for System Engineering"
              value={drafts[r.key] ?? (r.notes[0] ?? "")} onChange={(e) => setDrafts({ ...drafts, [r.key]: e.target.value })} />
            <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || mine || !(drafts[r.key] ?? r.notes[0] ?? "").trim()}
              onClick={() => void runRow(r.key, "ask", null, async () => {
                const v = await specAnalysisClient.ask(project.id, stage, r.key, drafts[r.key] ?? r.notes[0] ?? "");
                setAsking({ ...asking, [r.key]: false });
                return v;
              })}>Send to System Engineering</button>
          </div>
        )}
        {/* Hardware Design: the hardware requirements are made and shown in Hardware architecture, not here (KARNEX, 2026-12-09) */}
        {r.links && stage !== "hwdesign" && <div className={`ssa-links${r.suspect ? " is-suspect" : ""}`}>{L.linked}: {linkChips(r)}{r.suspect && <span className="ssa-pill is-warn">Suspect</span>}
          {stage === "swdesign" && r.links.swr && (designSent(r.links)
            ? <span className="ssa-pill is-ok" title={r.links.confirmedBy ? `Confirmed by ${r.links.confirmedBy}` : undefined}>In Software requirements</span>
            : <span className="ssa-pill is-warn">Draft · not in Software requirements yet</span>)}
          {stage === "swdesign" && designSent(r.links) && onOpenTab && (
            <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => onOpenTab("swreq")}>Open in Software requirements</button>)}
        </div>}
        {stage === "swdesign" && r.links?.swr && !designSent(r.links) && (
          // the generated software design, shown in full to confirm before it goes to Software requirements (KARNEX, 2026-12-09)
          <div className="ssa-draft" role="group" aria-label={`Software design of ${r.id}`}>
            <p className="ssa-draft__h"><b className="ssa-mono">{r.links.swr.id}</b> · traces to {r.id}{r.sysRef ? ` · ↑ ${r.sysRef}` : ""}</p>
            <p className="ssa-draft__t">{r.links.swr.text}</p>
            <p className="ssa-src">SWC <b className="ssa-mono">{r.links.swr.swc}</b> · runnable <b className="ssa-mono">{r.links.swr.runnable}</b>
              {r.links.swr.periodMs ? ` (${r.links.swr.periodMs} ms)` : ""}{r.links.swr.asil ? ` · ${r.links.swr.asil}` : ""}</p>
            {r.links.swr.ports.length > 0 && <p className="ssa-src">Ports: {r.links.swr.ports.map((p) => `${p.port} (${p.direction === "provide" ? "out" : "in"})`).join(", ")}</p>}
            {r.links.swr.dem.length > 0 && <p className="ssa-src">{r.links.swr.dem.join(", ")}</p>}
            <div className="ssa-actions">
              <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || !!rowBusy[r.key] || r.suspect || r.status !== "accepted"}
                onClick={() => void runRow(r.key, "confirm", { links: { ...r.links!, confirmed: true } }, () => specAnalysisClient.confirmDesign(project.id, stage, [r.key]))}>
                Confirm and send to Software requirements</button>
              <span className="ssa-src">Not right? Regenerate it, or send a question to System Engineering.</span>
            </div>
          </div>
        )}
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
        <div><b>{stage === "vv" ? `${s.coverage ?? 0}%` : `${pct(s.linked, s.total)}%`}</b><span>{stage === "vv" ? "Test coverage (approved tests)" : stage === "hwdesign" ? "Allocated to hardware" : "Allocated to software"}</span></div>
        <div><b>{stage === "vv" ? all.reduce((n, x) => n + (x.r.links?.tests?.length ?? 0), 0) : all.filter((x) => x.r.links?.swr || x.r.links?.hwr).length}</b>
          <span>{stage === "vv" ? "Test cases" : stage === "hwdesign" ? "Hardware requirements" : "Software requirements"}, each from a requirement</span></div>
      </div>
      <div className="ssa-tablewrap">
        <table className="ssa-table" aria-label="Traceability">
          <thead><tr><th>Feature</th><th>Requirement</th><th>Type</th><th>Review</th>
            {stage === "vv" ? <><th>Test cases</th><th>Kind</th></> : stage === "hwdesign" ? <><th>Hardware requirement</th><th>Element · interface · pin</th><th>Circuit</th></>
              : <><th>Software requirement</th><th>SWC · runnable</th><th>Code</th></>}</tr></thead>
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
                ) : stage === "hwdesign" ? (
                  <>
                    <td>{r.links?.hwr ? <button type="button" className="ssa-tc" onClick={() => setDrawer({ key: r.key })}>{r.links.hwr.id}</button> : <span className="ssa-src">none</span>}</td>
                    <td className="ssa-mono">{r.links?.hwr ? r.links.hwr.allocation.map((a) => [a.element, a.interface, a.pin].filter(Boolean).join(" · ")).join("; ") : ""}</td>
                    <td className="ssa-src">{r.links?.hwr ? r.links.hwr.allocation.map((a) => a.circuit).filter(Boolean).join("; ") : ""}</td>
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
      {busy === "sync" && <p className="ssa-banner" role="status">Synchronising with {view.baselineLabel} and analysing every feature…</p>}
      {s.review && (
        <p className="ssa-review" aria-label="Review status">
          <b>{s.review.pending}</b> pending review · <b>{s.review.accepted}</b> {ACCEPTED[stage]}
          {" "}· <b>{s.review.question}</b> with a question · <b>{s.review.na}</b> {L.na.toLowerCase()}
          {" "}· <b>{s.review.deferred}</b> deferred · of <b>{s.total}</b> requirements{view.baselineLabel ? ` in ${view.baselineLabel}` : ""}
        </p>
      )}
      <StageFlow stage={stage} feats={feats} busy={busy || (anyRow ? "row" : "")}
        onAccept={(keys) => void run("accept-all", () => specAnalysisClient.review(project.id, stage, keys, "accepted"))}
        onGenerate={(keys) => void run("gen-stage", () => specAnalysisClient.generate(project.id, stage, keys))}
        onConfirm={(keys) => void run("confirm-stage", () => specAnalysisClient.confirmDesign(project.id, stage, keys))}
        onOpenTab={onOpenTab} />
      {stage === "vv" && (
        <p className="ssa-coverage" aria-label="Test coverage">
          Test coverage <b>{s.covered ?? 0} / {s.testable ?? 0}</b> accepted requirements ({s.coverage ?? 0} %) have an approved test case
          {" "}· <b>{s.pending ?? 0}</b> pending test specification · {s.questions} questions open
        </p>
      )}
      <SyncPanel view={view} busy={busy || (anyRow ? "row" : "")} onlyChanges={onlyChanges} onOnlyChanges={(on) => { setOnlyChanges(on); if (on) setMode("all"); }}
        onSync={() => void run("sync", () => specAnalysisClient.sync(project.id, stage))}
        onAccept={(keys) => void run("accept-changes", () => specAnalysisClient.acceptChanges(project.id, stage, keys))} />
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
            <h3>{mode === "trace" ? `Traceability${view.baselineLabel ? `, ${view.baselineLabel}` : ""}`
              : mode === "all" ? `All requirements${view.baselineLabel ? ` of ${view.baselineLabel}` : ""}, by feature` : cur?.name}</h3>
            {mode === "analysis" && cur && <span className="ssa-pill ssa-mono">{cur.short}_{cur.code}</span>}
            <span className="ssa-grow" />
            <div className="ssa-seg" role="group" aria-label="View">
              <button type="button" aria-pressed={mode === "all"} className={mode === "all" ? "is-on" : ""} onClick={() => setMode("all")}>All requirements</button>
              <button type="button" aria-pressed={mode === "analysis"} className={mode === "analysis" ? "is-on" : ""} onClick={() => setMode("analysis")}>Feature analysis</button>
              <button type="button" aria-pressed={mode === "trace"} className={mode === "trace" ? "is-on" : ""} onClick={() => setMode("trace")}>Traceability</button>
            </div>
          </div>
          {mode === "all" ? (
            <div className="ssa-all">
              {view.empty && <p className="ssa-banner" role="status">{view.empty}</p>}
              <p className="ssa-src">The register of {view.baselineLabel || "the live draft"}: every requirement of the system specification, with the ID it gives it
                (and ↑ the system requirement it traces to). It is kept from baseline to baseline: a change is marked on its requirement, and a requirement a
                newer baseline removes stays listed as removed. {L.accept}, mark it {L.na.toLowerCase()}, or send a question to System Engineering.
                A requirement System Engineering must change is deferred: not supported in this baseline, decided in a future release.</p>
              {shown.map((f) => {
                const st = stat(f);
                const d = f.requirements.filter((r) => r.status === "deferred").length;
                const rows = onlyChanges ? f.requirements.filter((r) => r.change) : f.requirements;
                const gone = (view.retired ?? []).filter((x) => x.featureCode === f.code);
                if (onlyChanges && !rows.length && !gone.length) return null;
                return (
                  <section key={f.code} className="ssa-group" aria-label={`Requirements of ${f.name}`}>
                    <div className="ssa-card__head">
                      <h4><span className="ssa-mono ssa-cyan">{f.short} · {f.code}</span> {f.name}</h4><span className="ssa-grow" />
                      <span className="ssa-src">{f.requirements.length} requirements · {st.rv} reviewed{d ? ` · ${d} deferred` : ""}{gone.length ? ` · ${gone.length} removed` : ""}</span>
                      {(() => {
                        const open = f.requirements.filter(toAccept);
                        return open.length > 0 && (
                          <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy} aria-label={`Accept all of ${f.name}`}
                            onClick={() => void run("accept-all", () => specAnalysisClient.review(project.id, stage, open.map((r) => r.key), "accepted"))}>
                            Accept all ({open.length})</button>
                        );
                      })()}
                      <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => { setCode(f.code); setMode("analysis"); setSig(""); setSel(""); }}>Block diagram</button>
                    </div>
                    <ul className="ssa-reqs">{rows.map((r) => reqRow(f, r))}</ul>
                    {gone.length > 0 && <RemovedList list={gone} busy={busy} onAccept={(k) => void run("accept-changes", () => specAnalysisClient.acceptChanges(project.id, stage, [k]))} />}
                  </section>
                );
              })}
              {(() => {
                const codes = new Set(feats.map((f) => f.code));
                const lost = (view.retired ?? []).filter((x) => !codes.has(x.featureCode));
                return lost.length > 0 && (
                  <section className="ssa-group" aria-label="Requirements of features no longer in the baseline">
                    <div className="ssa-card__head"><h4>Features no longer in {view.baselineLabel || "the draft"}</h4></div>
                    <RemovedList list={lost} busy={busy} onAccept={(k) => void run("accept-changes", () => specAnalysisClient.acceptChanges(project.id, stage, [k]))} />
                  </section>
                );
              })()}
            </div>
          ) : mode === "trace" || !cur ? trace : (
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
                  <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy || anyRow || !acceptable.length}
                    onClick={() => run("accept-all", () => specAnalysisClient.review(project.id, stage, acceptable.map((r) => r.key), "accepted"))}>
                    Accept all of this feature ({acceptable.length})</button>
                  <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || anyRow || !generatable.length}
                    onClick={() => run("gen-all", () => specAnalysisClient.generate(project.id, stage, generatable.map((r) => r.key)))}>
                    {busy === "gen-all" ? L.busy : `${L.genAll} (${generatable.length})`}</button>
                  {stage === "swdesign" && (
                    <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || anyRow || !confirmable.length}
                      onClick={() => run("confirm-all", () => specAnalysisClient.confirmDesign(project.id, stage, confirmable.map((r) => r.key)))}>
                      {busy === "confirm-all" ? "Sending…" : `Confirm drafts to Software requirements (${confirmable.length})`}</button>
                  )}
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
        <aside className="ssa-drawer" aria-label={stage === "vv" ? "Test case" : stage === "hwdesign" ? "Hardware requirement" : "Software requirement"}>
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
          })() : dReq.links?.hwr ? (() => {
            const w = dReq.links!.hwr!;
            return (
              <>
                <div className="ssa-card__head">
                  <h3 className="ssa-mono">{w.id}</h3><span className="ssa-pill">Hardware requirement</span>{w.asil && <span className="ssa-pill">{w.asil}</span>}
                  <span className="ssa-grow" /><button type="button" className="ssa-btn ssa-btn--sm" onClick={() => setDrawer(null)}>Close</button>
                </div>
                <div className="ssa-dsec"><p className="ssa-src">Derived from {dReq.id}{w.sysRef && w.sysRef !== dReq.id ? ` (↑ ${w.sysRef})` : ""} · {dFeat.short} {dReq.where}</p><p>{w.text}</p></div>
                <div className="ssa-dsec"><h4>Allocated to the hardware architecture{w.designDoc ? ` (${w.designDoc})` : ""}</h4>
                  {w.note && <p className="ssa-src">{w.note}</p>}
                  <div className="ssa-tablewrap"><table className="ssa-table"><thead><tr><th>What</th><th>Element</th><th>Interface</th><th>Pin</th><th>Circuit</th></tr></thead>
                    <tbody>{w.allocation.map((a, i) => <tr key={i}><td>{a.what}</td><td className="ssa-mono">{a.element}{a.elementName ? ` ${a.elementName}` : ""}</td>
                      <td className="ssa-mono">{a.interface}</td><td className="ssa-mono">{a.pin}</td><td className="ssa-src">{a.circuit}</td></tr>)}</tbody>
                  </table></div>
                </div>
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
        "Clarified · no change" closes it in the stage's baseline and the requirement is reviewed again; "Must change · defer" means the requirement is not supported in this baseline: it is deferred and decided in a future release (change it here; the next baseline brings it back for review).</p>
      {error && <p className="ssa-error" role="alert">{error}</p>}
      <ul className="ssa-reqs">
        {qs.slice().reverse().map((x) => (
          <li key={x.id} className="ssa-req">
            <div className="ssa-req__top">
              <b className="ssa-mono">{x.id}</b><span className="ssa-rid">{x.reqId}</span><span className="ssa-pill">{x.stage === "vv" ? "V&V" : x.stage === "hwdesign" ? "Hardware Design" : "Software Design"}</span>
              <span className="ssa-src">{x.feature} · {x.baselineLabel || "draft"} · {x.by}</span>
              <span className="ssa-req__state">{x.status === "open" ? <span className="ssa-pill is-warn">Open</span>
                : x.status === "withdrawn" ? <span className="ssa-pill">Withdrawn</span>
                  : <span className="ssa-pill is-ok">{x.outcome === "changed" ? "Answered · deferred to a future release" : "Answered · no change"}</span>}</span>
            </div>
            <p className="ssa-src">{x.requirement}</p>
            <p className="ssa-req__text">{x.text}</p>
            {x.status === "answered" && <p className="ssa-q__answer">{x.answer} <small>· {x.answeredBy}</small></p>}
            {x.status === "open" && (
              <div className="ssa-ask">
                <textarea aria-label={`Answer to ${x.id}`} placeholder="Answer" value={text[x.id] ?? ""} onChange={(e) => setText({ ...text, [x.id]: e.target.value })} />
                <button type="button" className="ssa-btn ssa-btn--sm ssa-btn--primary" disabled={!!busy || !(text[x.id] ?? "").trim()} onClick={() => answer(x.id, "no_change")}>Clarified · no change</button>
                <button type="button" className="ssa-btn ssa-btn--sm" disabled={!!busy || !(text[x.id] ?? "").trim()} onClick={() => answer(x.id, "changed")}>Must change · defer</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
