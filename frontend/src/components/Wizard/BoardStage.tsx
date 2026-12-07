import type { Application } from "../../api/workspaceClient";
import { FunctionBlocks, FunctionFlowChart, FunctionFlowDiagram } from "./FunctionViews";
import { Suspense, useEffect, useMemo, useState, useRef } from "react";
import { lazyWithReload } from "../../lazyWithReload";
import { Stage3DBoundary } from "./Stage3DBoundary";
import type {
  CanChannel,
  IoRequirement,
  KarnexVariant,
  LinChannel,
  VariantMatch,
} from "../../api/ecuSelectClient";
import { KIND, channelsOf, type AssignedPin, type Kind } from "./wizardModel";
import { SimPanel } from "../Sim/SimPanel";
import { BlockDiagram } from "./BlockDiagram";
import { evaluate, initialPhys, stepPhysics, type PhysState, initialSim, type SimState } from "../Sim/simModel";
import { DRIVER_NAME, colsOf, computePcb, layoutConnector } from "./pcbLayout";
import type { Scene3D } from "./Board3D";

// The 3D engine is large; load it only when the 3D view is opened.
// After a deployment an open page asks for the old file name: it reloads once instead of failing.
const Board3D = lazyWithReload(() => import("./Board3D"));

// Live hardware view. Four drawings of the same state:
//   3d     — the whole unit as a model you can turn through 360 degrees
//   sim    — the same model, live: switch things, inject faults, shake it
//   block  — the block diagram: supply, input stages, MCU, drivers, networks
//   board  — the PCB flat: MCU, driver stages, traces, connector pads
//   ecu    — the pin map: connector faces with every pin numbered
//   wiring — what is wired to it: inputs, loads and the buses
// Everything is derived from the wizard state, so it redraws as you type.

export type StageView = "3d" | "sim" | "block" | "board" | "ecu" | "wiring" | "fnblock" | "fnflow" | "fnchart";

export interface StageProps {
  projectName: string;
  ecuName: string;
  domain: string;
  variant: KarnexVariant | null;
  match: VariantMatch | null;
  req: IoRequirement | null;
  pins: AssignedPin[];
  can: CanChannel[];
  lin: LinChannel[];
  view: StageView;
  onView: (v: StageView) => void;
  /** Lid and viewpoint for the 3D view; the wizard step sets it. */
  scene3d?: Scene3D;
  selectedKey?: string | null;
  onSelectKey?: (key: string) => void;
  /** The board shown is only the best fit so far; the engineer has not confirmed it. */
  provisional?: boolean;
  /** The ticked functions with their inputs and outputs, for the function views. */
  apps?: Application[];
  /** The hardware views (3D, Simulate, Block diagram, Board, Pin map, Wiring) appear once the board step is reached. */
  hardwareTabs?: boolean;
  /** Name of the function shown alone in the function views ("" = all). */
  focus?: string;
  onFocus?: (name: string) => void;
  /** Open the editor of a function (id), at the clicked input or output. */
  onEditFn?: (id: string, focus?: string) => void;
}

const STATUS_TEXT: Record<string, string> = {
  full: "Fits",
  external: "Fits, with off-board hardware",
  partial: "Does not fully fit",
  not_applicable: "Not applicable",
};

// Supply pins are always present; they have no row to select.
const FIXED: Kind[] = ["power", "gnd", "ign", "supply"];

const VIEWS: { id: StageView; label: string }[] = [
  { id: "3d", label: "3D" },
  { id: "sim", label: "Simulate" },
  { id: "block", label: "Block diagram" },
  { id: "board", label: "Board" },
  { id: "ecu", label: "Pin map" },
  { id: "wiring", label: "Wiring" },
  { id: "fnblock", label: "Functions" },
  { id: "fnflow", label: "Flow diagram" },
  { id: "fnchart", label: "Flow chart" },
];
const FN_VIEWS: StageView[] = ["fnblock", "fnflow", "fnchart"];

export function BoardStage(props: StageProps) {
  const { variant, match, view, onView, pins } = props;
  const [hover, setHover] = useState<AssignedPin | null>(null);
  const hwTabs = props.hardwareTabs ?? true;
  const allApps = props.apps ?? [];
  // only views with something in them get a tab (engineer, 2026-12-07): the functions views once there are
  // functions, the pin map once the counts are known, the board views once there is a board
  const tabs = VIEWS.filter((v) => (hwTabs || FN_VIEWS.includes(v.id))
    && (FN_VIEWS.includes(v.id) ? allApps.length > 0 : v.id === "ecu" ? !!variant || !!props.req : !!variant));
  const wanted: StageView = FN_VIEWS.includes(view) ? view : !hwTabs ? "fnflow" : variant ? view : "ecu";
  const shown: StageView = tabs.some((v) => v.id === wanted) ? wanted : tabs[0]?.id ?? wanted;
  const focused = allApps.find((a) => a.name === props.focus);
  const fnApps = focused ? [focused] : allApps;
  const [chartPick, setChartPick] = useState("");
  const usedCount = pins.filter((p) => p.used).length;

  // ---- simulation state: kept while you look at other tabs, reset with the hardware ----
  const channels = useMemo(() => channelsOf(pins), [pins]);
  const hardware = `${variant?.id}|${channels.map((c) => c.key).join(",")}`;
  const [sim, setSim] = useState<SimState | null>(null);
  const [shockTick, setShockTick] = useState(0);
  useEffect(() => { setSim(variant ? initialSim(variant, channels) : null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [hardware]);
  const simulating = shown === "sim" && !!variant && !!sim;
  // the supply parts live in time: they heat, cool and fail while you watch
  const [phys, setPhys] = useState<PhysState>(initialPhys);
  const simRef = useRef(sim);
  simRef.current = sim;
  useEffect(() => { setPhys(initialPhys()); }, [hardware]);
  useEffect(() => {
    if (!simulating) return;
    const id = window.setInterval(() => {
      const s = simRef.current;
      if (s) setPhys((p) => stepPhysics(p, s, 0.1));
    }, 100);
    return () => window.clearInterval(id);
  }, [simulating]);
  const down = phys.fuseBlown || phys.failed.reg || phys.failed.mcu;
  const result = useMemo(
    () => (variant && sim ? evaluate(sim, variant, channels, phys) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [variant, sim, channels, down],
  );
  const in3d = shown === "3d" || shown === "sim";

  return (
    <section className="stage" aria-label="Live hardware view">
      <header className="stage__bar">
        <div className="stage__tabs" role="tablist" aria-label="Hardware view">
          {tabs.map((v) => (
            <button
              key={v.id}
              role="tab"
              aria-selected={shown === v.id}
              className={`stage__tab ${shown === v.id ? "is-on" : ""}`}
              onClick={() => onView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
        {variant ? (
          <div className="stage__board">
            {props.provisional && <span className="stage__prov">Best fit so far, not confirmed</span>}
            <span className="stage__boardname">{variant.name}</span>
            {match && (
              <span className={`stage__fit stage__fit--${match.status}`}>
                {STATUS_TEXT[match.status]}
              </span>
            )}
          </div>
        ) : null}
      </header>

      <div className={`stage__canvas ${in3d && variant ? "stage__canvas--3d" : ""}`}>
        {in3d && variant && (
          <div className={`stage__3d ${simulating ? "has-sim" : ""}`}>
            <Stage3DBoundary>
            <Suspense fallback={<p className="stage__muted">Loading the 3D view…</p>}>
              <Board3D
                variant={variant}
                req={props.req}
                pins={pins}
                projectName={props.projectName}
                ecuName={props.ecuName}
                scene={simulating ? "open" : props.scene3d ?? "open"}
                selectedKey={props.selectedKey}
                onSelectKey={props.onSelectKey}
                onHover={setHover}
                sim={simulating ? result : null}
                mech={simulating ? sim!.mech : undefined}
                shockTick={simulating ? shockTick : 0}
                phys={simulating ? phys : null}
              />
            </Suspense>
            </Stage3DBoundary>
            {simulating && result && (
              <SimPanel
                variant={variant}
                channels={channels}
                state={sim!}
                result={result}
                onChange={setSim}
                onShock={() => setShockTick((n) => n + 1)}
                phys={phys}
                onRepair={() => setPhys(initialPhys())}
              />
            )}
          </div>
        )}
        {shown === "block" && variant && <BlockDiagram ecuName={props.ecuName} variant={variant} req={props.req} can={props.can} lin={props.lin} />}
        {shown === "board" && variant && <PcbView {...props} variant={variant} hover={hover} onHover={setHover} />}
        {shown === "ecu" && <EcuView {...props} hover={hover} onHover={setHover} />}
        {shown === "wiring" && variant && <WiringView {...props} variant={variant} />}
        {shown === "fnflow" && focused && (
          <div className="fnv__focus" role="status">
            Showing <strong>{focused.name}</strong>
            <button type="button" className="wiz__linkbtn" onClick={() => props.onFocus?.("")}>Show all functions</button>
            {props.onEditFn && focused && <button type="button" className="btn btn--sm" onClick={() => props.onEditFn?.(focused.id)}>Edit {focused.name}</button>}
          </div>
        )}
        {shown === "fnblock" && (
          // block diagram: the ports of every function, with internal links found among all of them
          <FunctionBlocks apps={allApps} only={focused?.id} title={props.ecuName || "This ECU"} onPick={(name) => props.onFocus?.(name)} onEdit={props.onEditFn} />
        )}
        {shown === "fnflow" && (
          <FunctionFlowDiagram apps={allApps} focus={focused?.id} title={props.ecuName || "This ECU"}
            onChart={(id) => { setChartPick(id); onView("fnchart"); }} />
        )}
        {shown === "fnchart" && <FunctionFlowChart key={`${chartPick}|${focused?.id ?? ""}`} apps={fnApps.length ? allApps : []} pick={focused?.id ?? chartPick} onEdit={props.onEditFn} />}
      </div>

      <footer className="stage__info" aria-live="polite">
        {hover ? (
          <>
            <span className="stage__dot" style={{ background: KIND[hover.kind].color }} />
            <strong>{hover.connector} {hover.pin}</strong>
            <span>{hover.boardSignal || "not connected"}</span>
            {hover.used && hover.kind !== "nc" ? (
              <span>
                {KIND[hover.kind].label}
                {hover.label && hover.label !== hover.boardSignal ? `, wired to ${hover.label}` : ""}
                {hover.option ? ` (${hover.option})` : ""}
              </span>
            ) : (
              <span className="stage__muted">{hover.kind === "nc" ? "No function on this pin" : "Free"}</span>
            )}
          </>
        ) : variant ? (
          <span className="stage__muted">
            {usedCount} of {pins.filter((p) => p.kind !== "nc").length} connector pins in use.{" "}
            {simulating ? "Switch inputs and outputs, inject a fault, and watch the board."
              : in3d ? "Drag to turn it, scroll to zoom, point at a pin to see what it does."
              : "Point at a pin to see what it does."}
          </span>
        ) : null}
      </footer>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* shared geometry                                                     */
/* ------------------------------------------------------------------ */

function usePinIndex(pins: AssignedPin[]) {
  return useMemo(() => {
    const m = new Map<string, AssignedPin>();
    for (const p of pins) m.set(`${p.connector}.${p.pin}`, p);
    return m;
  }, [pins]);
}

interface ViewExtras { hover: AssignedPin | null; onHover: (p: AssignedPin | null) => void }

/* ------------------------------------------------------------------ */
/* Board (PCB) view                                                    */
/* ------------------------------------------------------------------ */

function Chip({ x, y, w, h, color, label }: { x: number; y: number; w: number; h: number; color?: string; label?: string }) {
  const legs = Math.max(2, Math.floor(w / 6));
  return (
    <g>
      {Array.from({ length: legs }, (_, i) => {
        const lx = x + 3 + (i * (w - 6)) / (legs - 1) - 1;
        return (
          <g key={i}>
            <rect x={lx} y={y - 3} width={2} height={3} className="pcb-leg" />
            <rect x={lx} y={y + h} width={2} height={3} className="pcb-leg" />
          </g>
        );
      })}
      <rect x={x} y={y} width={w} height={h} rx={1.5} className="pcb-chip" style={color ? { stroke: color } : undefined} />
      <circle cx={x + 3.5} cy={y + h - 3.5} r={1.1} className="pcb-chipdot" />
      {label && <text x={x + w / 2} y={y + h / 2 + 3} className="pcb-chiptext" textAnchor="middle">{label}</text>}
    </g>
  );
}

function PcbView({ variant, req, pins, projectName, selectedKey, onSelectKey, hover, onHover }: StageProps & ViewExtras & { variant: KarnexVariant }) {
  const L = useMemo(() => computePcb(variant, req, pins), [variant, req, pins]);
  const { board, mcu, eth, rowY, pitch, padTop } = L;

  return (
    <svg className="pcb" viewBox="0 0 960 640" role="img" aria-label={`${variant.name} circuit board`}>
      <defs>
        <linearGradient id="pcb-mask" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#11503a" />
          <stop offset="1" stopColor="#0b3527" />
        </linearGradient>
        <pattern id="pcb-weave" width="14" height="14" patternUnits="userSpaceOnUse">
          <path d="M0 14 L14 0" stroke="#fff" strokeOpacity=".025" strokeWidth="1" />
        </pattern>
      </defs>

      {/* board */}
      <rect x={board.x} y={board.y + 6} width={board.w} height={board.h} rx={16} fill="#000" opacity=".35" />
      <rect x={board.x} y={board.y} width={board.w} height={board.h} rx={16} fill="url(#pcb-mask)" stroke="#1c6a4d" strokeWidth="1.5" />
      <rect x={board.x} y={board.y} width={board.w} height={board.h} rx={16} fill="url(#pcb-weave)" />
      {L.holes.map(([x, y]) => (
        <g key={`${x}${y}`}>
          <circle cx={x} cy={y} r={11} className="pcb-ring" />
          <circle cx={x} cy={y} r={6} className="pcb-hole" />
        </g>
      ))}

      {/* silkscreen title */}
      <text x={96} y={56} className="pcb-silk pcb-silk--title">{variant.name.replace("—", "").replace(/\s+/g, " ").toUpperCase()}</text>
      <text x={96} y={72} className="pcb-silk">{(projectName || "UNNAMED PROJECT").toUpperCase().slice(0, 44)}</text>
      <text x={96} y={86} className="pcb-silk">SUPPLY {variant.supply.replace(/\s*\(.*\)/, "").toUpperCase()}</text>

      {/* traces (under the parts) */}
      <g fill="none" strokeLinejoin="round" strokeLinecap="round">
        {L.traces.map((t, i) => (
          <path
            key={i}
            d={"M" + t.pts.map((p) => p.join(" ")).join(" L")}
            className={`pcb-trace ${t.lit ? "is-lit" : ""} ${t.flow ? "pcb-flow" : ""} ${t.weight === "signal" ? "" : `pcb-trace--${t.weight}`}`}
            style={t.lit && t.weight === "signal" ? { stroke: KIND[t.kind].color } : undefined}
          />
        ))}
      </g>

      {/* debug header */}
      <g>
        {Array.from({ length: 10 }, (_, i) => (
          <rect key={i} x={786 + (i % 5) * 14} y={84 + Math.floor(i / 5) * 14} width={8} height={8} rx={1.5} className="pcb-pad pcb-pad--idle" />
        ))}
        <text x={786} y={126} className="pcb-silk">DEBUG</text>
      </g>

      {/* status LEDs */}
      {variant.id !== "abs" && (
        <g>
          {[0, 1, 2, 3].map((i) => (
            <rect key={i} x={360 + i * 20} y={66} width={11} height={6} rx={1} className={`pcb-led ${i === 0 ? "is-on" : ""}`} />
          ))}
          <text x={360} y={86} className="pcb-silk">LD1-4</text>
        </g>
      )}

      {/* MCU */}
      <g>
        {!mcu.bga &&
          Array.from({ length: 22 }, (_, i) => {
            const o = mcu.s / 2;
            const t = -o + 9 + (i * (mcu.s - 18)) / 21;
            return (
              <g key={i}>
                <rect x={mcu.cx + t - 1} y={mcu.cy - o - 5} width={2} height={5} className="pcb-leg" />
                <rect x={mcu.cx + t - 1} y={mcu.cy + o} width={2} height={5} className="pcb-leg" />
                <rect x={mcu.cx - o - 5} y={mcu.cy + t - 1} width={5} height={2} className="pcb-leg" />
                <rect x={mcu.cx + o} y={mcu.cy + t - 1} width={5} height={2} className="pcb-leg" />
              </g>
            );
          })}
        <rect x={mcu.cx - mcu.s / 2} y={mcu.cy - mcu.s / 2} width={mcu.s} height={mcu.s} rx={mcu.bga ? 6 : 3} className="pcb-mcu" />
        <circle cx={mcu.cx - mcu.s / 2 + 10} cy={mcu.cy + mcu.s / 2 - 10} r={3} className="pcb-chipdot" />
        <text x={mcu.cx} y={mcu.cy - 10} textAnchor="middle" className="pcb-mcutext pcb-mcutext--vendor">{variant.mcuVendor.toUpperCase()}</text>
        <text x={mcu.cx} y={mcu.cy + 10} textAnchor="middle" className="pcb-mcutext">{mcuPart(variant)}</text>
        <text x={mcu.cx} y={mcu.cy + 28} textAnchor="middle" className="pcb-mcutext pcb-mcutext--sub">{mcu.bga ? "BGA" : "100-pin QFP"}</text>
        <text x={mcu.cx - mcu.s / 2} y={mcu.cy - mcu.s / 2 - 10} className="pcb-silk">U1 MCU</text>
        <rect x={mcu.cx + mcu.s / 2 + 22} y={mcu.cy + 26} width={30} height={13} rx={6} className="pcb-xtal" />
        <text x={mcu.cx + mcu.s / 2 + 22} y={mcu.cy + 54} className="pcb-silk">Y1</text>
        {variant.id === "abs" && (
          <>
            <Chip x={mcu.cx - mcu.s / 2 - 70} y={mcu.cy + 14} w={30} h={18} />
            <text x={mcu.cx - mcu.s / 2 - 70} y={mcu.cy + 48} className="pcb-silk">EEPROM</text>
          </>
        )}
      </g>

      {/* Ethernet PHY + jack */}
      {eth.present && (
        <g>
          <Chip {...eth.phy} color={eth.on ? KIND.ethernet.color : undefined} label="PHY" />
          <rect x={eth.jack.x} y={eth.jack.y} width={eth.jack.w} height={eth.jack.h} rx={4} className="pcb-conn" />
          <text x={810} y={mcu.cy - 26} className="pcb-silk">ETHERNET</text>
        </g>
      )}

      {/* driver stages */}
      {L.blocks.map((b) => {
        const color = KIND[b.kind].color;
        return (
          <g key={b.kind}>
            {b.chips.map((c, i) => <Chip key={i} x={c.x} y={c.y} w={c.w} h={c.h} color={c.on ? color : undefined} />)}
            {b.kind === "power" && (
              <>
                <circle cx={b.cx + 14} cy={rowY + 19} r={10} className="pcb-cap" />
                <path d={`M${b.cx + 4} ${rowY + 19} A10 10 0 0 1 ${b.cx + 14} ${rowY + 9}`} className="pcb-capmark" />
              </>
            )}
            <text x={b.cx - 7} y={rowY - 7} textAnchor="end" className="pcb-silk">
              {DRIVER_NAME[b.kind]}
              {b.kind !== "power" && (
                <tspan className="pcb-count" dx="5" style={b.lit ? { fill: color } : undefined}>{b.used}/{b.avail}</tspan>
              )}
            </text>
          </g>
        );
      })}

      {/* connectors */}
      {L.conns.map((c) => (
        <g key={c.id}>
          <rect x={c.x - 9} y={padTop - 9} width={c.width + 18} height={c.height + 62} rx={7} className="pcb-conn" />
          <rect x={c.x + c.width / 2 - 26} y={padTop + c.height + 30} width={52} height={12} rx={3} className="pcb-latch" />
          <text x={c.x} y={padTop + c.height + 40} className="pcb-silk pcb-silk--title">{c.id}</text>
          <text x={c.x + c.width} y={padTop + c.height + 40} textAnchor="end" className="pcb-silk">{c.width > 150 ? c.title.toUpperCase() : ""}</text>
          {c.cells.map(({ pin: p, x, y }) => {
            const s = pitch * 0.62;
            const selected = !!selectedKey && p.key === selectedKey && p.used;
            const cls = p.kind === "nc" ? "pcb-pad pcb-pad--nc" : p.used ? "pcb-pad is-used" : "pcb-pad pcb-pad--idle";
            return (
              <rect
                key={p.pin}
                x={x - s / 2} y={y - s / 2} width={s} height={s} rx={2}
                className={`${cls} ${selected ? "is-selected" : ""} ${hover === p ? "is-hover" : ""}`}
                style={p.used ? { fill: KIND[p.kind].color } : undefined}
                onMouseEnter={() => onHover(p)}
                onMouseLeave={() => onHover(null)}
                onClick={() => p.used && !FIXED.includes(p.kind) && onSelectKey?.(p.key)}
              />
            );
          })}
        </g>
      ))}
    </svg>
  );
}

export const mcuPart = (v: KarnexVariant) => v.mcu.replace(v.mcuVendor, "").replace(/\(.*\)/, "").trim();

/* ------------------------------------------------------------------ */
/* ECU (housing + connector faces) view                                */
/* ------------------------------------------------------------------ */

function EcuView({ variant, pins, projectName, ecuName, domain, selectedKey, onSelectKey, hover, onHover }: StageProps & ViewExtras) {
  const byPin = usePinIndex(pins);
  const conns = variant?.connectors ?? [];
  const maxCols = Math.max(1, ...conns.map(colsOf));
  const maxRows = Math.max(2, ...conns.flatMap((c) => c.blocks.map((b) => b.rows)));
  const gap = 22;
  const pitch = Math.min(maxRows > 2 ? 40 : 38, (760 - gap) / maxCols);
  const connH = maxRows * pitch + 26;
  const top = 232;
  const kindsUsed = [...new Set(pins.filter((p) => p.used).map((p) => p.kind))];
  const widths = conns.map((c) => layoutConnector(c, pitch, gap).width);
  const rowW = widths.reduce((a, w) => a + w, 0) + (conns.length - 1) * 70;
  const sideBySide = conns.length > 1 && rowW <= 720;

  return (
    <svg className="ecu" viewBox="0 0 960 640" role="img" aria-label="ECU housing and connectors">
      <defs>
        <linearGradient id="ecu-metal" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#39424d" />
          <stop offset=".5" stopColor="#262d36" />
          <stop offset="1" stopColor="#1a2027" />
        </linearGradient>
      </defs>

      {/* mounting ears */}
      {[[14, 86], [14, 440], [902, 86], [902, 440]].map(([x, y]) => (
        <g key={`${x}${y}`}>
          <rect x={x} y={y} width={44} height={64} rx={10} className="ecu-ear" />
          <circle cx={x + 22} cy={y + 32} r={9} className="ecu-hole" />
        </g>
      ))}
      {/* housing */}
      <rect x={46} y={36} width={868} height={520} rx={26} fill="#000" opacity=".3" transform="translate(0 7)" />
      <rect x={46} y={36} width={868} height={520} rx={26} fill="url(#ecu-metal)" stroke="#4a5562" strokeWidth="1.5" />
      <rect x={58} y={48} width={844} height={496} rx={18} fill="none" stroke="#fff" strokeOpacity=".05" />
      {/* cooling fins */}
      {Array.from({ length: 9 }, (_, i) => (
        <rect key={i} x={560} y={70 + i * 14} width={316} height={7} rx={3.5} className="ecu-fin" />
      ))}

      {/* type label */}
      <g>
        <rect x={84} y={66} width={440} height={132} rx={6} className="ecu-label" />
        <text x={102} y={94} className="ecu-label__brand">KARNEX</text>
        <text x={506} y={94} textAnchor="end" className="ecu-label__small">{variant ? variant.tier.toUpperCase() : "—"}</text>
        <line x1={102} y1={104} x2={506} y2={104} className="ecu-label__rule" />
        <text x={102} y={130} className="ecu-label__name">{(ecuName || "ECU not selected").slice(0, 38)}</text>
        <text x={102} y={152} className="ecu-label__line">{(projectName || "Unnamed project").slice(0, 52)}</text>
        <text x={102} y={170} className="ecu-label__line">{variant ? variant.mcu : domain || "Pick a domain and an ECU"}</text>
        <text x={102} y={187} className="ecu-label__line">{variant ? `Supply ${variant.supply}` : ""}</text>
      </g>

      {/* connectors */}
      {!variant &&
        [0, 1].map((i) => (
          <rect key={i} x={100} y={top + i * 128} width={760} height={100} rx={12} className="ecu-socket ecu-socket--ghost" />
        ))}
      {conns.map((c, i) => {
        const laid = layoutConnector(c, pitch, gap);
        // narrow connectors sit side by side, wide ones are stacked
        const ox = sideBySide ? 480 - rowW / 2 + widths.slice(0, i).reduce((a, w) => a + w + 70, 0) : 480 - laid.width / 2;
        const oy = sideBySide ? top + 14 : top + i * (connH + 34);
        return (
          <g key={c.id}>
            <text x={ox - 12} y={oy - 8} className="ecu-conn__title">{c.id}</text>
            <text x={ox + 22} y={oy - 8} className="ecu-conn__sub">{c.title}</text>
            <rect x={ox - 14} y={oy} width={laid.width + 28} height={connH} rx={12} className="ecu-socket" />
            <rect x={ox + laid.width / 2 - 18} y={oy - 5} width={36} height={8} rx={3} className="ecu-key" />
            {laid.cells.map((cell) => {
              const p = byPin.get(`${cell.conn}.${cell.pin}`);
              if (!p) return null;
              const s = pitch - 5;
              const x = ox + cell.x + 2.5;
              const y = oy + 13 + cell.y + 2.5;
              const selected = !!selectedKey && p.key === selectedKey && p.used;
              const live = p.used && p.kind !== "nc";
              return (
                <g
                  key={cell.pin}
                  className={`ecu-pin ${live ? "is-used" : ""} ${p.kind === "nc" ? "is-nc" : ""} ${selected ? "is-selected" : ""} ${hover === p ? "is-hover" : ""}`}
                  onMouseEnter={() => onHover(p)}
                  onMouseLeave={() => onHover(null)}
                  onClick={() => live && !FIXED.includes(p.kind) && onSelectKey?.(p.key)}
                >
                  <rect x={x} y={y} width={s} height={s} rx={4} style={live ? { fill: KIND[p.kind].color } : undefined} />
                  <text x={x + s / 2} y={y + 10} textAnchor="middle" className="ecu-pin__no">{cell.pin}</text>
                  {live && <text x={x + s / 2} y={y + s - 6} textAnchor="middle" className="ecu-pin__kind">{KIND[p.kind].short}</text>}
                </g>
              );
            })}
          </g>
        );
      })}

      {/* legend: only the kinds that are in use */}
      <g>
        {kindsUsed.map((k, i) => (
          <g key={k} transform={`translate(${60 + (i % 6) * 146} ${588 + Math.floor(i / 6) * 22})`}>
            <rect width={12} height={12} rx={3} fill={KIND[k].color} />
            <text x={18} y={10.5} className="ecu-legend">{KIND[k].label}</text>
          </g>
        ))}
      </g>
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Wiring view                                                         */
/* ------------------------------------------------------------------ */

function Symbol({ kind }: { kind: Kind }) {
  // Small schematic symbols, drawn around (0,0).
  switch (kind) {
    case "power":
      return <path d="M-10 -9 V9 M-3 -5 V5 M4 -9 V9 M11 -5 V5" />;
    case "gnd":
      return <path d="M0 -8 V0 M-10 0 H10 M-6 5 H6 M-2.5 10 H2.5" />;
    case "ign":
      return <><circle r="7" /><path d="M7 0 H16 M12 0 V4 M16 0 V5" /></>;
    case "di":
      return <><circle cx="-9" r="2" /><circle cx="9" r="2" /><path d="M-7 -1 L7 -9" /></>;
    case "ai":
      return <><circle r="10" /><path d="M-6 2 Q-3 -6 0 2 T6 2" /></>;
    case "wss":
      return <><circle r="9" /><path d="M0 -13 V-9 M0 9 V13 M-13 0 H-9 M9 0 H13 M-9.2 -9.2 L-6.4 -6.4 M9.2 9.2 L6.4 6.4 M9.2 -9.2 L6.4 -6.4 M-9.2 9.2 L-6.4 6.4" /></>;
    case "hsOut":
      return <><circle r="10" /><path d="M-7 -7 L7 7 M7 -7 L-7 7" /></>;
    case "lsOut":
      return <><rect x="-10" y="-7" width="20" height="14" /><path d="M-10 7 L10 -7" /></>;
    case "hbridge":
      return <><circle r="10" /><path d="M-5 5 V-5 L0 1 L5 -5 V5" /></>;
    case "pwmOut":
      return <path d="M-12 6 H-6 V-6 H0 V6 H6 V-6 H12" />;
    case "supply":
      return <><path d="M0 9 V-3 M-7 -3 H7" /><path d="M-4 -8 H4" /></>;
    default:
      return <circle r="6" />;
  }
}

const LEFT: Kind[] = ["power", "gnd", "ign", "di", "ai", "wss"];
const RIGHT: Kind[] = ["hsOut", "lsOut", "hbridge", "pwmOut", "supply"];
const DEVICE: Partial<Record<Kind, string>> = {
  power: "Battery", gnd: "Chassis ground", ign: "Ignition switch", di: "Switches", ai: "Sensors",
  wss: "Wheel-speed sensors", hsOut: "Loads to ground", lsOut: "Loads to battery", hbridge: "Motors",
  pwmOut: "Proportional loads", supply: "Sensor supply",
};

function pinRange(list: AssignedPin[]): string {
  const by = new Map<string, string[]>();
  for (const p of list) by.set(p.connector, [...(by.get(p.connector) ?? []), p.pin]);
  return [...by.entries()]
    .map(([c, ps]) => `${c} ${ps.length > 3 ? `${ps[0]}…${ps[ps.length - 1]}` : ps.join(", ")}`)
    .join("  ");
}

function WiringView({ variant, req, pins, can, lin }: StageProps & { variant: KarnexVariant }) {
  const group = (k: Kind) => pins.filter((p) => p.kind === k && p.used);
  const channels = (k: Kind) => new Set(group(k).map((p) => p.group)).size;
  const left = LEFT.filter((k) => group(k).length > 0);
  const right = RIGHT.filter((k) => group(k).length > 0);

  const ecu = { x: 392, y: 34, w: 176, h: 372 };
  const rowY = (i: number, n: number) => ecu.y + 34 + ((ecu.h - 68) * (i + 0.5)) / Math.max(n, 1);

  const side = (kinds: Kind[], leftSide: boolean) =>
    kinds.map((k, i) => {
      const y = rowY(i, kinds.length);
      const sx = leftSide ? 96 : 864;
      const ex = leftSide ? ecu.x : ecu.x + ecu.w;
      const n = k === "power" || k === "gnd" || k === "ign" || k === "supply" ? group(k).length : channels(k);
      const names = [...new Set(group(k).map((p) => p.label))].filter((l) => !group(k).some((p) => p.boardSignal === l));
      const color = KIND[k].color;
      const tx = leftSide ? sx + 30 : sx - 30;
      return (
        <g key={k}>
          <path d={`M${leftSide ? sx + 20 : sx - 20} ${y} H${ex}`} stroke={color} strokeWidth={n > 1 ? 3 : 1.8} fill="none" />
          {n > 1 && (
            <>
              <path d={`M${ex + (leftSide ? -52 : 42)} ${y + 7} l10 -14`} stroke={color} strokeWidth="1.4" />
              <text x={ex + (leftSide ? -36 : 30)} y={y - 8} textAnchor={leftSide ? "start" : "end"} className="wire-count" style={{ fill: color }}>{n}</text>
            </>
          )}
          <g transform={`translate(${sx} ${y})`} className="wire-symbol" style={{ stroke: color }}><Symbol kind={k} /></g>
          <text x={tx} y={y - 9} textAnchor={leftSide ? "start" : "end"} className="wire-title">{DEVICE[k]}</text>
          <text x={tx} y={y + 17} textAnchor={leftSide ? "start" : "end"} className="wire-sub">
            {(names.length ? names.slice(0, 2).join(", ") + (names.length > 2 ? ` +${names.length - 2}` : "") : KIND[k].label).slice(0, 34)}
          </text>
          <text x={leftSide ? ecu.x + 8 : ecu.x + ecu.w - 8} y={y + 4} textAnchor={leftSide ? "start" : "end"} className="wire-port">
            {pinRange(group(k)).slice(0, 22)}
          </text>
        </g>
      );
    });

  // buses
  type Bus = { kind: Kind; title: string; detail: string; pins: string; nodes: number; term: boolean | null };
  const buses: Bus[] = [];
  can.slice(0, req?.can ?? 0).forEach((c, i) => {
    const ps = pins.filter((p) => p.kind === "can" && p.used && p.group === [...new Set(group("can").map((g) => g.group))][i]);
    buses.push({
      kind: "can", title: c.name || `CAN ${i}`,
      detail: `${c.bitrate}${c.canFd ? ", CAN FD" : ""}, ${c.protocol}`,
      pins: pinRange(ps), nodes: 2, term: c.terminated,
    });
  });
  lin.slice(0, req?.lin ?? 0).forEach((c, i) => {
    const ps = group("lin").filter((p) => p.group === [...new Set(group("lin").map((g) => g.group))][i]);
    buses.push({ kind: "lin", title: c.name || `LIN ${i}`, detail: `${c.role}, ${c.bitrate}`, pins: pinRange(ps), nodes: Math.min(c.nodes, 4), term: null });
  });
  if (group("flexray").length) buses.push({ kind: "flexray", title: "FlexRay", detail: "Channel A", pins: pinRange(group("flexray")), nodes: 2, term: null });
  if (group("kline").length) buses.push({ kind: "kline", title: "K-Line", detail: "Diagnostic tester", pins: pinRange(group("kline")), nodes: 1, term: null });
  if ((req?.ethernet ?? 0) > 0 && (variant.resources.ethernet ?? 0) > 0)
    buses.push({ kind: "ethernet", title: "Ethernet", detail: "Point to point", pins: "separate connector", nodes: 1, term: null });

  const busTop = 446;
  const step = buses.length ? Math.min(42, 180 / buses.length) : 0;

  return (
    <svg className="wire" viewBox="0 0 960 640" role="img" aria-label="Wiring of the ECU">
      {/* drops from the ECU to each bus */}
      {buses.map((b, i) => {
        const x = ecu.x + 24 + i * ((ecu.w - 48) / Math.max(1, buses.length - 1 || 1));
        const y = busTop + i * step;
        return <path key={`d${i}`} d={`M${x} ${ecu.y + ecu.h} V${y}`} stroke={KIND[b.kind].color} strokeWidth="2" fill="none" />;
      })}

      {/* ECU */}
      <rect x={ecu.x} y={ecu.y} width={ecu.w} height={ecu.h} rx={12} className="wire-ecu" />
      <text x={ecu.x + ecu.w / 2} y={ecu.y + 22} textAnchor="middle" className="wire-ecu__name">{variant.tier === "ABS" ? "Karnex ABS ECU" : `Karnex ${variant.tier}`}</text>

      {side(left, true)}
      {side(right, false)}

      {/* buses */}
      {buses.map((b, i) => {
        const y = busTop + i * step;
        const color = KIND[b.kind].color;
        const pair = b.kind === "can" || b.kind === "flexray";
        const nodeXs = Array.from({ length: b.nodes }, (_, n) => 640 + n * 62);
        return (
          <g key={`b${i}`}>
            <path d={`M150 ${y} H870`} stroke={color} strokeWidth="2.2" fill="none" />
            {pair && <path d={`M150 ${y + 5} H870`} stroke={color} strokeWidth="2.2" strokeOpacity=".45" fill="none" />}
            {b.term !== null &&
              [150, 870].map((x, e) => (
                <g key={x}>
                  <rect x={x - 7} y={y - 6} width={14} height={17} rx={2} className="wire-term" style={{ stroke: color }} />
                  {e === 0 && (
                    <text x={x - 12} y={y + 6} textAnchor="end" className="wire-sub">
                      {b.term ? "120 Ω in this ECU" : "120 Ω external"}
                    </text>
                  )}
                </g>
              ))}
            {nodeXs.map((x, n) => (
              <g key={n}>
                <path d={`M${x} ${y} v-9`} stroke={color} strokeWidth="1.6" />
                <rect x={x - 21} y={y - 25} width={42} height={16} rx={3} className="wire-node" />
                <text x={x} y={y - 13.5} textAnchor="middle" className="wire-node__text">{b.kind === "kline" ? "Tester" : b.kind === "lin" ? `Node ${n + 1}` : `ECU ${n + 2}`}</text>
              </g>
            ))}
            <text x={170} y={y - 7} className="wire-title">{b.title}</text>
            <text x={170 + b.title.length * 7.2 + 10} y={y - 7} className="wire-sub">{b.detail} ({b.pins})</text>
          </g>
        );
      })}
      {buses.length === 0 && (
        <text x={480} y={busTop + 40} textAnchor="middle" className="wire-sub">No network connected yet.</text>
      )}
    </svg>
  );
}
