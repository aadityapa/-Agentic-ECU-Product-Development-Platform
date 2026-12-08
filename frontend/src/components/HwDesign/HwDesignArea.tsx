// Hardware Design phase: one screen per sub-stage, all made from one design the server generates from the
// System Engineering outputs (finalized H/W signals, buses, board). Hardware architecture is the Hardware
// Architecture Specification per Automotive SPICE 4.0 HWE.1 / HWE.2. Server: app/services/hw_design.py.

import { AltiumPanel } from "./AltiumPanel";
import { useEffect, useState, type ReactNode } from "react";
import type { Project } from "../../types/project";
import {
  hwDesignClient, staleBaseline, toCsv, type BoardMode, type HwDesign, type HwDesignState, type HwStage, type TraceCheck,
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

function Architecture({ d }: { d: HwDesign }) {
  const [sec, setSec] = useState<Section>("req");
  const crit = d.mcuStudy.criteria;
  return (
    <div className="hwd-arch">
      <nav className="hwd-arch__nav" aria-label="Specification sections">
        {ARCH_SECTIONS.map(([id, label, ref], i) => (
          <button key={id} type="button" className={`hwd-arch__sec${sec === id ? " is-on" : ""}`} onClick={() => setSec(id)}>
            <span>{i + 1} {label}</span><small>{ref}</small>
          </button>
        ))}
      </nav>
      <section className="hwd-card hwd-arch__body">
        {sec === "req" && (<>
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
        </>)}
        {sec === "if" && (<>
          <h3>3 Interfaces</h3>
          <p className="hwd-note">The hardware-software interface is the project's HSIS: every MCU pin, its function and limits.</p>
          <Table label="Interfaces" head={["ID", "Type", "Between", "Characteristics", "In HSIS"]}
            rows={d.interfaces.map((i) => [<code key="i">{i.id}</code>, i.kind, i.between, i.characteristics, i.inHsis ? "Yes" : "No"])} />
        </>)}
        {sec === "dyn" && (<>
          <h3>4 Dynamic behaviour</h3>
          <div className="hwd-modes">{d.modes.map((m) => <span key={m.mode} className="hwd-mode">{m.mode}</span>)}</div>
          <Table label="Power modes" head={["Mode", "Supplies on", "Current", "Entry / exit"]}
            rows={d.modes.map((m) => [m.mode, m.supplies, m.current, m.entry])} />
        </>)}
        {sec === "dec" && (<>
          <h3>5 Design decisions and alternatives</h3>
          <p className="hwd-note">{d.mcuStudy.rationale}</p>
          <Table label="MCU trade study" head={["MCU", ...crit.map((c) => `${c.name} (${c.weight})`), "Total", "Notes"]}
            rows={d.mcuStudy.candidates.map((c) => [
              <b key="p">{c.vendor} {c.part}{c.chosen ? " · chosen" : ""}</b>, ...crit.map((k) => c.scores[k.name] ?? 0), c.total, c.notes])} />
          <ul className="hwd-list">{d.decisions.map((x) => <li key={x}>{x}</li>)}</ul>
        </>)}
        {sec === "bud" && (<>
          <h3>6 Resource and power budgets</h3>
          <Table label="Budgets" head={["Resource", "Used", d.boardMode === "board" ? "On the board" : "Planned", "Reserve", "Note"]}
            rows={d.budgets.map((b) => [b.resource, b.used, b.available || "—", b.available ? `${b.reservePct} %` : "—",
              <span key="n" className={b.ok ? "" : "hwd-bad"}>{b.ok ? b.note : `Short: ${b.used - b.available}. ${b.note}`}</span>])} />
        </>)}
        {sec === "safety" && (<>
          <h3>7 Safety, robustness and standards</h3>
          <p className="hwd-note">ASIL target: {d.asilTarget}{d.asilStated ? "" : " (not stated: enter the ASIL from the HARA)"}</p>
          <Table label="Safety measures" head={["Topic", "Architecture measure", "Standard"]}
            rows={d.safety.map((s) => [s.topic, s.measure, s.standard])} />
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

function StageBody({ stage, d, projectName }: { stage: HwStage; d: HwDesign; projectName: string }) {
  switch (stage) {
    case "arch": return <Architecture d={d} />;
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
          {d && <button type="button" className="hwd-btn hwd-btn--primary" disabled={!!busy || state?.status === "approved"}
            onClick={() => run("ok", () => hwDesignClient.approve(project.id, stage))}>
            {state?.status === "approved" ? "Approved" : "Approve"}</button>}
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

      {d && <StageBody stage={stage} d={d} projectName={project.name.replace(/[^\w-]+/g, "_")} />}
      {stage === "schematic" && <AltiumPanel projectId={project.id} onOpenTab={onOpenTab} />}
    </div>
  );
}
