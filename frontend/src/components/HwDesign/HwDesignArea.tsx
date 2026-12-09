// Hardware Design phase: one screen per sub-stage, all made from one design the server generates from the
// System Engineering outputs (finalized H/W signals, buses, board). Hardware architecture is the Hardware
// Architecture Specification per Automotive SPICE 4.0 HWE.1 / HWE.2. Server: app/services/hw_design.py.

import { AltiumPanel } from "./AltiumPanel";
import { HwSpecPanel } from "./HwSpecPanel";
import type { HwSpecView } from "../../api/hwSpecClient";
import { useEffect, useState, type ReactNode } from "react";
import type { Project } from "../../types/project";
import {
  hwDesignClient, staleBaseline, toCsv, type ArchDecision, type ArchPoints, type BoardMode, type HwDesign, type HwDesignState,
  type HwSpecFrozen, type HwStage, type TraceCheck,
} from "../../api/hwDesignClient";
import "./hwdesign.css";

export const AREA_STAGE: Record<string, HwStage> = {
  hwarch: "arch", circuit: "circuit", schematic: "schematic", pcb: "pcb", pcblayout: "layout", bom: "bom",
};

const STAGE_TITLE: Record<HwStage, string> = {
  arch: "Hardware architecture", circuit: "Circuit design", schematic: "Schematic design",
  pcb: "PCB design", layout: "PCB layout", bom: "BOM",
};

const ARCH_SECTIONS = [
  ["req", "Hardware requirements", "HWE.1"],
  ["static", "Static architecture", "HWE.2 BP1"],
  ["if", "Interfaces", "HWE.2 BP1"],
  ["dyn", "Dynamic behaviour", "HWE.2 BP2"],
  ["dec", "Design decisions", "HWE.2 BP1"],
  ["bud", "Budgets", "HWE.2"],
  ["safety", "Safety and standards", "ISO 26262-5"],
  ["trace", "Traceability and review", "HWE.2 BP3 / BP4"],
] as const;
type Section = (typeof ARCH_SECTIONS)[number][0];

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Table({ head, rows, label }: { head: string[]; rows: ReactNode[][]; label: string }) {
  return (
    <div className="hwd-tablewrap">
      <table className="hwd-table" aria-label={label}>
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Checks({ items }: { items: TraceCheck[] }) {
  return (
    <ul className="hwd-checks">
      {items.map((t) => (
        <li key={t.check} className={t.ok ? "is-ok" : "is-bad"}>
          <span className="hwd-checks__mark" aria-hidden>{t.ok ? "✓" : "!"}</span>
          <span>{t.check}{t.detail ? <small> · {t.detail}</small> : null}</span>
        </li>
      ))}
    </ul>
  );
}

const GROUP_ORDER = ["power", "input", "mcu", "output", "network", "connector"];

function BlockDiagram({ d }: { d: HwDesign }) {
  const col = (groups: string[]) => d.elements.filter((e) => groups.includes(e.group));
  const box = (e: HwDesign["elements"][number]) => (
    <div key={e.id} className={`hwd-block hwd-block--${e.group}`}>
      <b>{e.id} {e.name}</b>
      <span>{e.responsibility}</span>
    </div>
  );
  return (
    <div className="hwd-diagram" role="img" aria-label="Hardware block diagram">
      <div className="hwd-diagram__col">{col(["power", "input"]).map(box)}</div>
      <div className="hwd-diagram__col hwd-diagram__col--mid">
        {col(["mcu"]).map(box)}
        <span className="hwd-diagram__bus">SPI · ADC · PWM · CAN / LIN</span>
      </div>
      <div className="hwd-diagram__col">{col(["output", "network", "connector"]).map(box)}</div>
    </div>
  );
}

const SECTION_POINTS: Partial<Record<Section, string[]>> = {
  static: ["Elements"], if: ["Interfaces"], dyn: ["Power modes"], dec: ["MCU trade study", "Design decisions"], bud: ["Budgets"], safety: ["Safety"],
};
const DECISION_TEXT: Record<ArchDecision, string> = { accept: "Accepted", include: "Included", exclude: "Excluded" };

/** The engineer's decision on each point of a section: Accept (or Include for an alternative) or Exclude with a reason. */
function PointDecisions({ points, sections, onDecide, busy }: {
  points: ArchPoints; sections: string[]; busy: boolean; onDecide: (ids: string[], d: ArchDecision | "", reason?: string) => void;
}) {
  const [excl, setExcl] = useState<{ id: string; reason: string } | null>(null);
  const pts = points.points.filter((p) => sections.includes(p.section));
  if (!pts.length) return null;
  const open = pts.filter((p) => !p.decision);
  return (
    <div className="hwd-points" aria-label={`Decisions: ${sections.join(", ")}`}>
      <div className="hwd-row">
        <h4>Your decision on each point ({pts.length - open.length} of {pts.length} decided)</h4>
        <button type="button" className="hwd-btn hwd-btn--primary" disabled={busy || !open.length}
          onClick={() => onDecide(open.map((p) => p.id), "accept")}>Accept all{open.length ? ` (${open.length})` : ""}</button>
      </div>
      <ul className="hwd-points__list">{pts.map((p) => (
        <li key={p.id} className={p.decision ? `is-${p.decision.decision}` : "is-open"} aria-label={p.id}>
          <span className="hwd-points__id">{p.id}</span>
          <span className="hwd-points__text">{p.text}{p.kind === "option" && <em> · alternative</em>}{p.changed && <em> · changed: decide again</em>}
            {p.decision?.decision === "exclude" && p.decision.reason && <small> · Excluded: {p.decision.reason}</small>}</span>
          {p.decision && <span className={`hwd-points__pill is-${p.decision.decision}`}>{DECISION_TEXT[p.decision.decision]}</span>}
          {excl?.id === p.id ? (
            <span className="hwd-points__ask">
              <input aria-label={`Why ${p.id} is excluded`} value={excl.reason} onChange={(e) => setExcl({ ...excl, reason: e.target.value })} placeholder="Why" />
              <button type="button" className="hwd-btn" disabled={!excl.reason.trim()} onClick={() => { onDecide([p.id], "exclude", excl.reason); setExcl(null); }}>Exclude</button>
              <button type="button" className="hwd-btn" onClick={() => setExcl(null)}>Cancel</button>
            </span>
          ) : (
            <span className="hwd-points__btns">
              <button type="button" className="hwd-btn" disabled={busy || p.decision?.decision === "accept"} onClick={() => onDecide([p.id], "accept")}
                title={p.kind === "option" ? "Accept it as an evaluated alternative, not chosen" : undefined}>Accept</button>
              {p.kind === "option" && <button type="button" className="hwd-btn" disabled={busy || p.decision?.decision === "include"} onClick={() => onDecide([p.id], "include")}>Include</button>}
              <button type="button" className="hwd-btn" disabled={busy} onClick={() => setExcl({ id: p.id, reason: "" })}>Exclude</button>
            </span>
          )}
        </li>
      ))}</ul>
    </div>
  );
}

/** n of m decided per section (section 1: the hardware requirements and standards; 8: nothing to decide). */
export function sectionCounts(points: ArchPoints | undefined, specOpen: { undecided?: number; total?: number } | undefined): Record<string, { done: number; total: number }> {
  const out: Record<string, { done: number; total: number }> = {};
  for (const [id] of ARCH_SECTIONS) {
    const names = SECTION_POINTS[id] ?? [];
    const pts = (points?.points ?? []).filter((p) => names.includes(p.section));
    out[id] = { done: pts.filter((p) => p.decision).length, total: pts.length };
  }
  if (specOpen?.total) out.req = { done: specOpen.total - (specOpen.undecided ?? 0), total: specOpen.total };
  return out;
}

function Architecture({ d, spec, points, onDecide, busy, sec, setSec, specFlow, projectId, onOpenTab, onSpec, specOpen }: {
  d: HwDesign; spec?: HwSpecFrozen | null; points?: ArchPoints; busy: boolean;
  onDecide: (ids: string[], d: ArchDecision | "", reason?: string) => void;
  sec: Section; setSec: (s: Section) => void; specFlow: boolean; projectId: string; onOpenTab?: (tab: string) => void;
  onSpec: (v: HwSpecView) => void; specOpen?: { undecided?: number; total?: number };
}) {
  const crit = d.mcuStudy.criteria;
  const counts = sectionCounts(points, specOpen);
  const decide = (s: Section) => points && SECTION_POINTS[s] ? <PointDecisions points={points} sections={SECTION_POINTS[s]!} onDecide={onDecide} busy={busy} /> : null;
  return (
    <div className="hwd-arch">
      <nav className="hwd-arch__nav" aria-label="Specification sections">
        {ARCH_SECTIONS.map(([id, label, ref], i) => {
          const c = counts[id];
          const done = c && c.total > 0 && c.done === c.total;
          return (
            <button key={id} type="button" className={`hwd-arch__sec${sec === id ? " is-on" : ""}${done ? " is-done" : ""}`} onClick={() => setSec(id)}>
              <span>{done ? "✓ " : ""}{i + 1} {label}</span><small>{ref}{c && c.total ? ` · ${c.done}/${c.total}` : ""}</small>
            </button>
          );
        })}
      </nav>
      <section className="hwd-card hwd-arch__body">
        {sec === "req" && specFlow && (<>
          <h3>1 Hardware requirements</h3>
          <p className="hwd-note">The hardware requirements of the system requirements accepted in System specification analysis, each allocated to the
            architecture, with the automotive hardware standards. Accept, edit or exclude them here; Approve freezes them with the architecture.</p>
          <HwSpecPanel projectId={projectId} onOpenTab={onOpenTab} inArch onView={onSpec} />
        </>)}
        {sec === "req" && !specFlow && spec && (<>
          <h3>1 Hardware requirements</h3>
          <p className="hwd-note">From the hardware specification <b>v{spec.version}</b>, frozen {spec.at.slice(0, 10)}{spec.by ? ` by ${spec.by}` : ""}
            {spec.current ? "" : " (the specification has changed since: freeze a new version in System specification analysis)"}. The requirements are
            kept and reviewed there; the architecture is made from them. {spec.requirements.length} requirements, {spec.standards.filter((x) => x.state !== "excluded").length} standards applied.</p>
          <Table label="Hardware requirements" head={["ID", "Requirement", "From", "Allocated to", "ASIL"]}
            rows={spec.requirements.map((r) => [<code key="i">{r.id}</code>, r.text, r.source,
              r.allocation.map((a) => [a.element, a.interface, a.pin && `pin ${a.pin}`].filter(Boolean).join(" · ")).join("; "), r.asil])} />
          <Table label="Standards applied" head={["Item", "Standard", "Topic", "Decision"]}
            rows={spec.standards.map((x) => [<code key="i">{x.id}</code>, x.standard, x.topic, x.state === "excluded" ? "Excluded" : "Applies"])} />
        </>)}
        {sec === "req" && !specFlow && !spec && (<>
          <h3>1 Hardware requirements</h3>
          <p className="hwd-note">Derived from the finalized H/W signals and buses; each is traced back, allocated to an element and has a verification criterion. {d.requirements.length} requirements.</p>
          <Table label="Hardware requirements" head={["ID", "Requirement", "Derived from", "Verification", "ASIL", "Element"]}
            rows={d.requirements.map((r) => [<code key="i">{r.id}</code>, <>{r.text}{r.assumed && <em className="hwd-assumed"> assumed</em>}</>, r.source, r.verification, r.asil, r.element])} />
        </>)}
        {sec === "static" && (<>
          <h3>2 Static architecture</h3>
          <BlockDiagram d={d} />
          <Table label="Hardware elements" head={["Element", "Name", "Responsibility", "Requirements", "ASIL"]}
            rows={[...d.elements].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group))
              .map((e) => [<code key="i">{e.id}</code>, e.name, e.responsibility, e.requirements.join(", "), e.asil])} />
          {decide("static")}
        </>)}
        {sec === "if" && (<>
          <h3>3 Interfaces</h3>
          <p className="hwd-note">The hardware-software interface is the project's HSIS: every MCU pin, its function and limits.</p>
          <Table label="Interfaces" head={["ID", "Type", "Between", "Characteristics", "In HSIS"]}
            rows={d.interfaces.map((i) => [<code key="i">{i.id}</code>, i.kind, i.between, i.characteristics, i.inHsis ? "Yes" : "No"])} />
          {decide("if")}
        </>)}
        {sec === "dyn" && (<>
          <h3>4 Dynamic behaviour</h3>
          <div className="hwd-modes">{d.modes.map((m) => <span key={m.mode} className="hwd-mode">{m.mode}</span>)}</div>
          <Table label="Power modes" head={["Mode", "Supplies on", "Current", "Entry / exit"]}
            rows={d.modes.map((m) => [m.mode, m.supplies, m.current, m.entry])} />
          {decide("dyn")}
        </>)}
        {sec === "dec" && (<>
          <h3>5 Design decisions and alternatives</h3>
          <p className="hwd-note">{d.mcuStudy.rationale}</p>
          <Table label="MCU trade study" head={["MCU", ...crit.map((c) => `${c.name} (${c.weight})`), "Total", "Notes"]}
            rows={d.mcuStudy.candidates.map((c) => [
              <b key="p">{c.vendor} {c.part}{c.chosen ? " · chosen" : ""}</b>, ...crit.map((k) => c.scores[k.name] ?? 0), c.total, c.notes])} />
          <ul className="hwd-list">{d.decisions.map((x) => <li key={x}>{x}</li>)}</ul>
          {decide("dec")}
        </>)}
        {sec === "bud" && (<>
          <h3>6 Resource and power budgets</h3>
          <Table label="Budgets" head={["Resource", "Used", d.boardMode === "board" ? "On the board" : "Planned", "Reserve", "Note"]}
            rows={d.budgets.map((b) => [b.resource, b.used, b.available || "—", b.available ? `${b.reservePct} %` : "—",
              <span key="n" className={b.ok ? "" : "hwd-bad"}>{b.ok ? b.note : `Short: ${b.used - b.available}. ${b.note}`}</span>])} />
          {decide("bud")}
        </>)}
        {sec === "safety" && (<>
          <h3>7 Safety, robustness and standards</h3>
          <p className="hwd-note">ASIL target: {d.asilTarget}{d.asilStated ? "" : " (not stated: enter the ASIL from the HARA)"}</p>
          <Table label="Safety measures" head={["Topic", "Architecture measure", "Standard"]}
            rows={d.safety.map((s) => [s.topic, s.measure, s.standard])} />
          {decide("safety")}
        </>)}
        {sec === "trace" && (<>
          <h3>8 Traceability, verification and review</h3>
          <Checks items={d.trace} />
          {d.assumptions.length > 0 && (<><h4>Assumptions</h4><ul className="hwd-list">{d.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></>)}
          <p className="hwd-note">Approve records the review and baselines the specification. A later regeneration makes a new draft version.</p>
        </>)}
      </section>
    </div>
  );
}

function StageBody({ stage, d, projectName, st, onDecide, busy, arch }: {
  stage: HwStage; d: HwDesign; projectName: string; st?: HwDesignState | null; busy?: boolean;
  onDecide?: (ids: string[], d: ArchDecision | "", reason?: string) => void;
  arch?: { sec: Section; setSec: (s: Section) => void; projectId: string; onOpenTab?: (tab: string) => void; onSpec: (v: HwSpecView) => void };
}) {
  switch (stage) {
    case "arch": return <Architecture d={d} spec={st?.spec} points={st?.archPoints} busy={!!busy} onDecide={onDecide ?? (() => undefined)}
      sec={arch?.sec ?? "req"} setSec={arch?.setSec ?? (() => undefined)} projectId={arch?.projectId ?? ""} onOpenTab={arch?.onOpenTab}
      onSpec={arch?.onSpec ?? (() => undefined)} specFlow={!!st?.specOpen?.total} specOpen={st?.specOpen} />;
    case "circuit": return (
      <section className="hwd-card">
        <p className="hwd-note">One circuit block per finalized signal and bus. Rows marked "verify" use typical driver figures to confirm against the datasheet.</p>
        <Table label="Circuit blocks" head={["Signal", "Circuit block", "Values", "Protection", "Diagnosis", "MCU resource", "Element"]}
          rows={d.circuits.map((c) => [<code key="s">{c.signal}</code>, <>{c.block}{c.verify && <em className="hwd-assumed"> verify</em>}</>,
            c.values, c.protection, c.diagnosis, c.mcuResource, c.element])} />
      </section>
    );
    case "schematic": return (<>
      <div className="hwd-sheets">
        {d.sheets.map((s) => (
          <div key={s.no} className="hwd-card hwd-sheet"><b>{s.no} {s.name}</b><span>{s.content}</span><small>{s.elements.join(", ")}</small></div>
        ))}
      </div>
      <section className="hwd-card">
        <div className="hwd-row"><h3>Net list</h3>
          <button type="button" className="hwd-btn" onClick={() => download(`${projectName}-netlist.csv`,
            toCsv([["Net", "Connector pin", "Circuit", "MCU resource"], ...d.nets.map((n) => [n.net, n.connector, n.circuit, n.mcu])]))}>Download CSV</button>
        </div>
        <Table label="Net list" head={["Net", "Connector pin", "Circuit", "MCU resource"]} rows={d.nets.map((n) => [<code key="n">{n.net}</code>, n.connector || "—", n.circuit, n.mcu])} />
        <h3>Electrical rule check</h3>
        <Checks items={d.erc} />
      </section>
    </>);
    case "pcb": return (
      <section className="hwd-card">
        <Table label="PCB design rules" head={["Item", "Proposal", "Reason"]} rows={d.pcb.map((r) => [r.item, r.value, r.reason])} />
      </section>
    );
    case "layout": return (
      <section className="hwd-card">
        <div className="hwd-floor" role="img" aria-label="Placement floorplan">
          {d.layout.map((z, i) => <div key={z.zone} className={`hwd-zone hwd-zone--${i}`}><b>{z.zone}</b><span>{z.contents}</span></div>)}
        </div>
        <Table label="Placement zones" head={["Zone", "Contents", "Placement rule"]} rows={d.layout.map((z) => [z.zone, z.contents, z.rule])} />
        <h3>Layout rules</h3>
        <ul className="hwd-list">{d.layoutRules.map((r) => <li key={r}>{r}</li>)}</ul>
        <p className="hwd-note">Routing is done in the PCB tool from this floorplan, the net list and the PCB design rules.</p>
      </section>
    );
    case "bom": return (
      <section className="hwd-card">
        <div className="hwd-row"><span className="hwd-note">{d.bom.reduce((a, b) => a + b.qty, 0)} parts in {d.bom.length} lines.</span>
          <button type="button" className="hwd-btn" onClick={() => download(`${projectName}-bom.csv`,
            toCsv([["Qty", "Function", "Part", "Supplier", "Status", "Note"], ...d.bom.map((b) => [b.qty, b.function, b.part, b.supplier, b.status, b.note])]))}>Download CSV</button>
        </div>
        <Table label="Bill of materials" head={["Qty", "Function", "Suggested part", "Supplier", "Status", "Note"]}
          rows={d.bom.map((b) => [b.qty, b.function, b.part || "—", b.supplier || "—", <span key="s" className={`hwd-status hwd-status--${b.status}`}>{b.status}</span>, b.note])} />
      </section>
    );
  }
}

export function HwDesignArea({ project, areaId, onOpenTab }: { project: Project; areaId: string; onOpenTab?: (tab: string) => void }) {
  const stage = AREA_STAGE[areaId] ?? "arch";
  const [st, setSt] = useState<HwDesignState | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [sec, setSec] = useState<Section>("req");

  useEffect(() => {
    let live = true;
    hwDesignClient.get(project.id).then((s) => { if (live) setSt(s); }).catch((e: Error) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [project.id]);

  const run = async (what: string, f: () => Promise<HwDesign>) => {
    setBusy(what); setErr("");
    try {
      const design = await f();
      setSt((s) => ({ ...(s ?? { ready: true, boardFixed: false, board: "", reason: "" }), design }));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(""); }
  };

  const d = st?.design ?? null;
  const state = d?.stages?.[stage];
  const findings = (d?.review ?? []).filter((f) => f.stage === stage);
  const mode: BoardMode = d?.boardMode ?? (st?.boardFixed ? "board" : "new");
  const locked = stage === "arch" && st?.archOpen === false;
  const undecided = stage === "arch" ? st?.archPoints?.undecided ?? 0 : 0;
  const specUndecided = stage === "arch" ? st?.specOpen?.undecided ?? 0 : 0;
  const open = undecided + specUndecided;
  const onSpec = (v: HwSpecView) => setSt((s) => (s ? { ...s, specOpen: { undecided: v.counts.undecided, openIds: v.openIds ?? [], total: v.counts.total,
    requirements: v.counts.requirements } } : s));
  const approve = () => run("ok", async () => {
    const res = await hwDesignClient.approve(project.id, stage);
    if (stage === "arch") {
      setSt(await hwDesignClient.get(project.id));
      onOpenTab?.("circuit");          // approved: on to Circuit design (KARNEX, 2026-12-09)
    }
    return res;
  });
  /** Jump to the first section with an open point. */
  const openList = stage === "arch" ? [
    ...(st?.specOpen?.openIds ?? []).map((id) => ({ id, sec: "req" as Section })),
    ...(st?.archPoints?.points ?? []).filter((p) => !p.decision).map((p) => ({
      id: p.id, sec: (Object.entries(SECTION_POINTS).find(([, names]) => names?.includes(p.section))?.[0] ?? "static") as Section })),
  ] : [];
  const decide = async (ids: string[], decision: ArchDecision | "", reason = "") => {
    setBusy("decide"); setErr("");
    try {
      const archPoints = await hwDesignClient.decide(project.id, ids, decision, reason);
      setSt((s) => (s ? { ...s, archPoints } : s));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(""); }
  };
  if (locked) {
    return (
      <div className="hwd" data-testid="hw-design">
        <header className="hwd-head"><div><h2 className="hwd-title">{STAGE_TITLE[stage]}</h2></div></header>
        <div className="hwd-banner" role="status" aria-label="Hardware architecture is locked">
          <p>{st?.archWhy || "Accept the hardware-related requirements in System specification analysis first."}</p>
          <button type="button" className="hwd-btn hwd-btn--primary" onClick={() => onOpenTab?.("hwspec")}>Open System specification analysis</button>
        </div>
      </div>
    );
  }

  return (
    <div className="hwd" data-testid="hw-design">
      <header className="hwd-head">
        <div>
          <h2 className="hwd-title">{STAGE_TITLE[stage]}</h2>
          {d ? (
            <p className="hwd-sub"><code>{d.docId}</code> v{state?.version} ·{" "}
              <span className={`hwd-status hwd-status--${state?.status}`}>{state?.status === "approved" ? "Approved" : "Draft"}</span>
              {" "}· {d.board} · {d.mcu}</p>
          ) : <p className="hwd-sub">Designed by AI from the System Engineering outputs.</p>}
        </div>
        <div className="hwd-actions">
          {st?.ready && (
            <label className="hwd-mode-pick">Board
              <select value={mode} disabled={!!busy} onChange={(e) => run("gen", () => hwDesignClient.generate(project.id, e.target.value as BoardMode))}>
                <option value="board" disabled={!st.boardFixed}>Fixed: {st.board || "none picked"}</option>
                <option value="new">Not fixed: choose / design here</option>
              </select>
            </label>
          )}
          <button type="button" className="hwd-btn" disabled={!st?.ready || !!busy}
            onClick={() => run("gen", () => hwDesignClient.generate(project.id, mode))}>
            {busy === "gen" ? "Designing…" : d ? "Regenerate" : "Design with AI"}
          </button>
          {d && <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => run("rev", () => hwDesignClient.review(project.id))}>
            {busy === "rev" ? "Reviewing…" : "AI review"}</button>}
          {d && stage === "arch" && (open === 0 || state?.status === "approved") && <>
            <a className="hwd-btn" href={hwDesignClient.exportUrl(project.id, "pdf")} download>Download PDF</a>
            <a className="hwd-btn" href={hwDesignClient.exportUrl(project.id, "docx")} download>Download Word</a>
          </>}
          {d && <button type="button" className="hwd-btn hwd-btn--primary" disabled={!!busy || state?.status === "approved" || open > 0}
            title={open ? `Decide every point first: ${open} still open` : ""}
            onClick={() => void approve()}>
            {state?.status === "approved" ? "Approved" : "Approve"}</button>}
          {d && stage === "arch" && state?.status === "approved" && onOpenTab &&
            <button type="button" className="hwd-btn" onClick={() => onOpenTab("circuit")}>Next: Circuit design</button>}
        </div>
      </header>

      {err && <p className="hwd-error" role="alert">{err}</p>}
      {st && !st.ready && <p className="hwd-banner">{st.reason}</p>}
      {staleBaseline(st) && (
        <div className="hwd-stale" role="status">
          <span>Made from {d?.baselineLabel || "the live System Engineering draft"}. Hardware Design now uses{" "}
            <b>{st?.stageBaselineLabel || st?.stageBaselineId}</b>: regenerate to design from it (a new draft version).</span>
          <button type="button" className="hwd-btn hwd-btn--primary" disabled={!!busy}
            onClick={() => run("gen", () => hwDesignClient.generate(project.id, mode))}>Regenerate from {st?.stageBaselineLabel || st?.stageBaselineId}</button>
        </div>
      )}
      {d && <p className="hwd-banner">Made from {d.basedOn}. Values marked "verify" or "assumed" are for an engineer to confirm.</p>}
      {st?.ready && !d && <p className="hwd-empty">No hardware design yet. Choose whether the board is fixed, then press Design with AI: it builds all six sub-stages from the finalized signals.</p>}

      {findings.length > 0 && (
        <section className="hwd-card hwd-review" aria-label="AI review findings">
          <h3>Review findings ({d?.reviewProvider === "openai" ? "AI" : "built-in checks"})</h3>
          <ul className="hwd-list">{findings.map((f, i) => (
            <li key={i}><span className={`hwd-sev hwd-sev--${f.severity}`}>{f.severity}</span> {f.finding}{f.suggestion && <small> → {f.suggestion}</small>}</li>
          ))}</ul>
        </section>
      )}

      {stage === "arch" && d && st?.archPoints && st.archPoints.points.length > 0 && (
        <div className={open ? "hwd-banner" : "hwd-ok"} role="status" aria-label="Architecture decisions">
          {open ? <>
            <span>{open} point{open === 1 ? "" : "s"} still to decide (accept, include or exclude with a reason): Approve waits for {open === 1 ? "it" : "them"}.</span>
            <span className="hwd-open">{openList.slice(0, 12).map((x) => (
              <button key={x.id} type="button" className="hwd-link" onClick={() => setSec(x.sec)}>{x.id}</button>))}{openList.length > 12 ? " …" : ""}</span>
            {undecided > 0 && <button type="button" className="hwd-btn hwd-btn--primary" disabled={!!busy}
              onClick={() => void decide((st.archPoints?.points ?? []).filter((p) => !p.decision).map((p) => p.id), "accept")}>
              Accept all open points of sections 2–7 ({undecided})</button>}
          </> : <span>Every point is decided: {state?.status === "approved" ? "the architecture is approved." : "press Approve."}</span>}
        </div>
      )}
      {d && <StageBody stage={stage} d={d} projectName={project.name.replace(/[^\w-]+/g, "_")} st={st} busy={!!busy} onDecide={(ids, x, r) => void decide(ids, x, r)}
        arch={{ sec, setSec, projectId: project.id, onOpenTab, onSpec }} />}
      {stage === "schematic" && <AltiumPanel projectId={project.id} onOpenTab={onOpenTab} />}
    </div>
  );
}
