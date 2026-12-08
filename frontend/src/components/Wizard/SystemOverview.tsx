import { useRef } from "react";
import type { AppSignal, Application } from "../../api/workspaceClient";

// System architecture overview (KARNEX, 2026-12-08): every feature of the ECU together in one hardware and software
// system diagram (hardwired inputs and outputs with their pins on the sides, the features inside the ECU, the
// buses underneath), then one diagram per feature. Export to PDF prints the whole system first, then one page per
// feature (the browser's print dialog: "Save as PDF").

interface Bus { name: string; kind: "CAN" | "LIN" }
/** The ECU's hardwired signals from HW Signals, with their connector pins. */
export interface Hardwired { inputs: AppSignal[]; outputs: AppSignal[] }

const VIA: Record<AppSignal["via"], string> = { hw: "Hardwired", can: "CAN", lin: "LIN", net: "Network", internal: "Internal" };
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const sigLabel = (s: AppSignal) => (s.via === "hw" ? (s.pin ? `${s.name} · ${s.pin}` : s.name) : `${s.name} · ${VIA[s.via]}`);

/** The whole ECU: hardwired signals on the sides, every feature inside, the buses below. */
function WholeSystem({ ecuName, apps, buses, wired }: { ecuName: string; apps: Application[]; buses: Bus[]; wired: Hardwired }) {
  // every hardwired signal of the ECU (the HW Signals list), also those no feature uses yet, then the features' own
  const ins = uniq([...wired.inputs, ...apps.flatMap((a) => a.inputs.filter((s) => s.via === "hw"))]);
  const outs = uniq([...wired.outputs, ...apps.flatMap((a) => a.outputs.filter((s) => s.via === "hw"))]);
  const row = 22, top = 70, fH = 34, fGap = 10;
  const sideH = Math.max(ins.length, outs.length) * row;
  const featH = apps.length * (fH + fGap);
  const bodyH = Math.max(sideH, featH, 120);
  const busY = top + bodyH + 40;
  const H = busY + (buses.length ? 70 : 20);
  const W = 1000, lx = 20, lw = 230, ex = 300, ew = 400, rx = 760, rw = 220;
  const fx = ex + 40, fw = ew - 80;
  const yIn = (i: number) => top + i * row + row / 2;
  const yF = (i: number) => top + i * (fH + fGap) + fH / 2;
  const fIndex = new Map(apps.map((a, i) => [a.id, i]));
  return (
    <svg className="sysov__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${ecuName}: complete system`}>
      <text x={W / 2} y={28} textAnchor="middle" className="sysov__title">{ecuName}: complete system</text>
      <text x={lx} y={56} className="sysov__head">Hardwired inputs ({ins.length})</text>
      <text x={rx} y={56} className="sysov__head">Hardwired outputs ({outs.length})</text>
      <rect x={ex} y={top - 16} width={ew} height={bodyH + 24} rx={10} className="sysov__ecu" />
      <text x={ex + ew / 2} y={top - 22} textAnchor="middle" className="sysov__head">ECU software: {apps.length} feature{apps.length === 1 ? "" : "s"}</text>
      {/* the wires: each hardwired signal to every feature that uses it */}
      <g className="sysov__wires">
        {apps.flatMap((a) => a.inputs.filter((s) => s.via === "hw").map((s) => {
          const i = ins.findIndex((x) => x.name === s.name);
          return <path key={`i${a.id}${s.name}`} d={`M${lx + lw} ${yIn(i)} C ${ex} ${yIn(i)}, ${fx - 40} ${yF(fIndex.get(a.id)!)}, ${fx} ${yF(fIndex.get(a.id)!)}`} />;
        }))}
        {apps.flatMap((a) => a.outputs.filter((s) => s.via === "hw").map((s) => {
          const i = outs.findIndex((x) => x.name === s.name);
          return <path key={`o${a.id}${s.name}`} d={`M${fx + fw} ${yF(fIndex.get(a.id)!)} C ${fx + fw + 40} ${yF(fIndex.get(a.id)!)}, ${rx - 40} ${yIn(i)}, ${rx} ${yIn(i)}`} />;
        }))}
      </g>
      {ins.map((s, i) => (
        <g key={`in${s.name}`}><rect x={lx} y={yIn(i) - 9} width={lw} height={18} rx={4} className="sysov__sig" />
          <text x={lx + 6} y={yIn(i) + 4} className="sysov__small">{short(sigLabel(s), 34)}</text></g>
      ))}
      {outs.map((s, i) => (
        <g key={`out${s.name}`}><rect x={rx} y={yIn(i) - 9} width={rw} height={18} rx={4} className="sysov__sig" />
          <text x={rx + 6} y={yIn(i) + 4} className="sysov__small">{short(sigLabel(s), 32)}</text></g>
      ))}
      {apps.map((a, i) => {
        const net = [...a.inputs, ...a.outputs].filter((s) => s.via === "can" || s.via === "lin" || s.via === "net").length;
        return (
          <g key={a.id}>
            <rect x={fx} y={yF(i) - fH / 2} width={fw} height={fH} rx={6} className="sysov__feat" />
            <text x={fx + 8} y={yF(i) - 2} className="sysov__name">{short(a.name, 40)}</text>
            <text x={fx + 8} y={yF(i) + 11} className="sysov__small">{a.inputs.length} in · {a.outputs.length} out{net ? ` · ${net} on the buses` : ""}</text>
          </g>
        );
      })}
      {buses.length > 0 && (
        <g>
          <line x1={lx} x2={rx + rw} y1={busY} y2={busY} className="sysov__bus" />
          <line x1={ex + ew / 2} x2={ex + ew / 2} y1={top + bodyH + 8} y2={busY} className="sysov__bus" />
          {buses.map((b, i) => (
            <text key={b.name + i} x={lx + ((rx + rw - lx) / buses.length) * (i + 0.5)} y={busY + 22} textAnchor="middle" className="sysov__small">{b.kind}: {short(b.name, 24)}</text>
          ))}
        </g>
      )}
    </svg>
  );
}

/** One feature: its inputs on the left, the feature, its outputs on the right. */
function OneFeature({ app }: { app: Application }) {
  const row = 24, top = 56;
  const n = Math.max(app.inputs.length, app.outputs.length, 1);
  const H = top + n * row + 30, W = 1000;
  const cx = 380, cw = 240, cy = top, ch = n * row;
  return (
    <svg className="sysov__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Feature ${app.name}`}>
      <text x={20} y={30} className="sysov__title">{app.name}</text>
      <text x={W - 20} y={30} textAnchor="end" className="sysov__small">{app.inputs.length} inputs · {app.outputs.length} outputs{app.states?.length ? ` · ${app.states.length} states` : ""}</text>
      <rect x={cx} y={cy} width={cw} height={ch} rx={8} className="sysov__feat" />
      <text x={cx + cw / 2} y={cy + ch / 2 + 4} textAnchor="middle" className="sysov__name">{short(app.name, 30)}</text>
      {app.inputs.map((s, i) => {
        const y = top + i * row + row / 2;
        return (
          <g key={`i${s.name}${i}`}>
            <line x1={330} x2={cx} y1={y} y2={y} className="sysov__wire" />
            <text x={325} y={y + 4} textAnchor="end" className="sysov__small">{short(s.name, 40)}</text>
            <text x={20} y={y + 4} className="sysov__tag">{s.via === "hw" ? s.pin || "pin" : VIA[s.via]}</text>
          </g>
        );
      })}
      {app.outputs.map((s, i) => {
        const y = top + i * row + row / 2;
        return (
          <g key={`o${s.name}${i}`}>
            <line x1={cx + cw} x2={cx + cw + 50} y1={y} y2={y} className="sysov__wire" />
            <text x={cx + cw + 55} y={y + 4} className="sysov__small">{short(s.name, 40)}</text>
            <text x={W - 20} y={y + 4} textAnchor="end" className="sysov__tag">{s.via === "hw" ? s.pin || "pin" : VIA[s.via]}</text>
          </g>
        );
      })}
    </svg>
  );
}

function uniq(list: AppSignal[]): AppSignal[] {
  const seen = new Map<string, AppSignal>();
  for (const s of list) if (!seen.has(s.name)) seen.set(s.name, s);
  return [...seen.values()];
}

export function SystemOverview({ ecuName, apps, buses, projectName, wired = { inputs: [], outputs: [] }, version = "" }: {
  ecuName: string; apps: Application[]; buses: Bus[]; projectName: string; wired?: Hardwired;
  /** which baseline this is: "SYS-BL v1.0 · approved …", "Based on SYS-BL v1.0, with changes …" or "Draft, not in a baseline" */
  version?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const exportPdf = () => {
    const html = box.current?.innerHTML ?? "";
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><title>${esc(projectName)} - System architecture overview${version ? ` - ${esc(version)}` : ""}</title><style>${PRINT_CSS}</style></head><body>${html}</body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  };
  if (!apps.length) return <p className="wiz__empty">No feature ticked yet. Tick the features on the Features tab first.</p>;
  // every page (on screen and in the PDF) says which baseline it shows
  const pageHead = <p className="sysov__ver">{projectName} · System architecture{version ? ` · ${version}` : ""}</p>;
  return (
    <section className="sysov" aria-label="System architecture overview">
      <div className="sysov__bar">
        <p className="wiz__help">All {apps.length} features together with their hardware and network signals, then each feature on its own.</p>
        <button type="button" className="btn" onClick={exportPdf}>Export to PDF</button>
      </div>
      <div ref={box}>
        <div className="sysov__page">{pageHead}<WholeSystem ecuName={ecuName} apps={apps} buses={buses} wired={wired} /></div>
        {apps.map((a) => <div key={a.id} className="sysov__page">{pageHead}<OneFeature app={a} /></div>)}
      </div>
    </section>
  );
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const PRINT_CSS = `
body{margin:0;font-family:system-ui,sans-serif;color:#111}
.sysov__ver{margin:0 0 6px;font-size:11px;color:#444;border-bottom:1px solid #ccc;padding-bottom:4px}
.sysov__page{page-break-after:always;padding:12mm}
.sysov__page:last-child{page-break-after:auto}
svg{width:100%;height:auto}
.sysov__title{font-size:18px;font-weight:600;fill:#111}
.sysov__head{font-size:13px;font-weight:600;fill:#333}
.sysov__name{font-size:12px;font-weight:600;fill:#111}
.sysov__small,.sysov__tag{font-size:10.5px;fill:#333}
.sysov__ecu{fill:none;stroke:#888;stroke-width:1.2}
.sysov__feat{fill:#eef3fb;stroke:#4a6fa5;stroke-width:1.2}
.sysov__sig{fill:#f6f6f6;stroke:#aaa}
.sysov__wires path,.sysov__wire{fill:none;stroke:#8aa;stroke-width:.8}
.sysov__bus{stroke:#444;stroke-width:3}
@page{size:A4 landscape;margin:8mm}`;
