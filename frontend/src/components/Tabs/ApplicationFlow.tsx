import { useEffect, useMemo, useRef, useState } from "react";
import type { Application, AppSignal } from "../../api/workspaceClient";
import { KIND, type Kind } from "../Wizard/wizardModel";

// Two more views of the applications on the Dashboard.
// Flow diagram: how signals move from the ECU's inputs, through the
// applications, to its outputs (all applications at once).
// Flow chart: the order one application works in, step by step.
// Both are drawn from the inputs and outputs read from the requirement
// documents, so they follow any project, not one sample document.

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const KIND_TEXT: Record<string, string> = { supply: "Supply", can: "CAN", lin: "LIN", net: "Network", internal: "Internal" };
export const kindText = (k?: string) => (k ? KIND_TEXT[k] ?? KIND[k as Kind]?.label ?? "" : "");
export const kindColor = (k?: string) => (k === "supply" ? "#ff9db0" : k === "net" ? "#5aa2ff" : k === "internal" ? "#b79cff" : KIND[k as Kind]?.color ?? "#9fb3c8");
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

interface Group { key: string; label: string; color: string; total: number }
interface Edge { group: string; app: string; n: number }

const groupOf = (s: AppSignal, side: "in" | "out") => {
  const key = s.kind || (s.via === "hw" ? "hw" : s.via || "net");
  const label = kindText(s.kind) || (key === "hw" ? (side === "in" ? "Wired inputs" : "Wired outputs") : kindText(key) || "Network");
  return { key, label, color: kindColor(s.kind || (key === "hw" ? "" : key)) };
};

function collect(apps: Application[], side: "in" | "out") {
  const groups = new Map<string, Group>();
  const edges = new Map<string, Edge>();
  for (const a of apps)
    for (const s of side === "in" ? a.inputs : a.outputs) {
      const g = groupOf(s, side);
      const cur = groups.get(g.key) ?? { ...g, total: 0 };
      cur.total += 1;
      groups.set(g.key, cur);
      const id = `${g.key}|${a.id}`;
      const e = edges.get(id) ?? { group: g.key, app: a.id, n: 0 };
      e.n += 1;
      edges.set(id, e);
    }
  return { groups: [...groups.values()].sort((x, y) => y.total - x.total), edges: [...edges.values()] };
}

/** An output of one application that another application reads. */
export function handovers(apps: Application[]) {
  const out: { from: Application; to: Application; signal: string }[] = [];
  for (const a of apps)
    for (const s of a.outputs)
      for (const b of apps)
        if (b.id !== a.id && b.inputs.some((i) => slug(i.name) === slug(s.name))) out.push({ from: a, to: b, signal: s.name });
  return out;
}

const W = 960, NODE_W = 170, APP_X = 370, APP_W = 220, ROW = 34, GROUP_H = 40;

export function FlowDiagram({ apps, title, onChart, focus }: { apps: Application[]; title: string; onChart: (id: string) => void; focus?: string }) {
  const [zoom, setZoom] = useState(1);
  const pane = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const [grabbing, setGrabbing] = useState(false);
  // the mouse wheel zooms around the pointer; holding the button and moving drags the diagram
  useEffect(() => {
    const el = pane.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top;
      setZoom((z) => {
        const next = Math.min(4, Math.max(0.5, +(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15)).toFixed(3)));
        const k = next / z, left = (el.scrollLeft + px) * k - px, top = (el.scrollTop + py) * k - py;
        requestAnimationFrame(() => { el.scrollLeft = left; el.scrollTop = top; });
        return next;
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  const step = (by: number) => setZoom((z) => Math.min(4, Math.max(0.5, +(z + by).toFixed(2))));
  const [hot, setHot] = useState(focus ?? "");
  useEffect(() => { setHot(focus ?? ""); }, [focus]);
  const ins = useMemo(() => collect(apps, "in"), [apps]);
  const outs = useMemo(() => collect(apps, "out"), [apps]);
  const links = useMemo(() => handovers(apps), [apps]);

  const H = Math.max(apps.length * ROW, Math.max(ins.groups.length, outs.groups.length) * (GROUP_H + 14)) + 16;
  const appY = (id: string) => 8 + apps.findIndex((a) => a.id === id) * ROW + ROW / 2;
  const groupY = (list: Group[], key: string) => {
    const i = list.findIndex((g) => g.key === key);
    return ((i + 0.5) * H) / list.length;
  };
  const sel = apps.find((a) => a.id === hot);
  const lit = (e: Edge) => !hot || e.app === hot;
  const curve = (x1: number, y1: number, x2: number, y2: number) => {
    const m = (x1 + x2) / 2;
    return `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}`;
  };
  const describe = (list: AppSignal[], side: "in" | "out") => {
    const m = new Map<string, number>();
    for (const s of list) { const g = groupOf(s, side).label; m.set(g, (m.get(g) ?? 0) + 1); }
    return [...m.entries()].map(([g, n]) => `${g} × ${n}`).join(", ") || "none";
  };

  return (
    <div className="appf">
      <div className="appf__zoom" role="group" aria-label="Zoom">
        <button type="button" className="btn btn--sm" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => step(-0.25)}>−</button>
        <span aria-live="polite">{Math.round(zoom * 100)}%</span>
        <button type="button" className="btn btn--sm" aria-label="Zoom in" disabled={zoom >= 4} onClick={() => step(0.25)}>+</button>
        <button type="button" className="btn btn--sm" disabled={zoom === 1} onClick={() => setZoom(1)}>Reset</button>
        <span className="appf__zoom-tip">Turn the mouse wheel to zoom. Hold the mouse button and move to drag the diagram.</span>
      </div>
      <div ref={pane} className={`appf__scroll appf__scroll--pan${grabbing ? " is-grabbing" : ""}`}
        onPointerDown={(e) => { if (e.button !== 0) return; const el = e.currentTarget; drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false }; }}
        onPointerMove={(e) => {
          const d = drag.current; if (!d) return;
          const dx = e.clientX - d.x, dy = e.clientY - d.y;
          if (!d.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
          if (!d.moved) { d.moved = true; setGrabbing(true); e.currentTarget.setPointerCapture?.(e.pointerId); }
          e.currentTarget.scrollLeft = d.left - dx; e.currentTarget.scrollTop = d.top - dy;
        }}
        onPointerUp={() => { setGrabbing(false); setTimeout(() => { drag.current = null; }, 0); }}
        onPointerCancel={() => { setGrabbing(false); drag.current = null; }}
        onClickCapture={(e) => { if (drag.current?.moved) { e.stopPropagation(); e.preventDefault(); } }}>
        <svg className="appf__svg" viewBox={`0 0 ${W} ${H}`} role="img" style={{ width: `${zoom * 100}%`, minWidth: `${720 * zoom}px` }}
          aria-label={`Flow diagram of ${title}: ${count(ins.groups.length, "input group")}, ${count(apps.length, "application")}, ${count(outs.groups.length, "output group")}`}>
          <defs>
            <marker id="appf-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0,0 L8,4 L0,8 z" className="appf__arrow" />
            </marker>
          </defs>
          {ins.edges.map((e) => (
            <path key={`i${e.group}${e.app}`} className={`appf__edge${lit(e) ? "" : " is-dim"}`}
              d={curve(NODE_W, groupY(ins.groups, e.group), APP_X - 3, appY(e.app))}
              stroke={ins.groups.find((g) => g.key === e.group)?.color} strokeWidth={Math.min(1 + e.n * 0.7, 6)} markerEnd="url(#appf-arrow)" />
          ))}
          {outs.edges.map((e) => (
            <path key={`o${e.group}${e.app}`} className={`appf__edge${lit(e) ? "" : " is-dim"}`}
              d={curve(APP_X + APP_W, appY(e.app), W - NODE_W - 3, groupY(outs.groups, e.group))}
              stroke={outs.groups.find((g) => g.key === e.group)?.color} strokeWidth={Math.min(1 + e.n * 0.7, 6)} markerEnd="url(#appf-arrow)" />
          ))}
          {[[ins.groups, 0, "in"], [outs.groups, W - NODE_W, "out"]].map(([list, x, side]) =>
            (list as Group[]).map((g) => {
              const y = groupY(list as Group[], g.key) - GROUP_H / 2;
              return (
                <g key={`${side}${g.key}`} transform={`translate(${x},${y})`}>
                  <rect className="appf__node" width={NODE_W} height={GROUP_H} rx="8" style={{ stroke: g.color }} />
                  <text className="appf__node-t" x={NODE_W / 2} y="17" textAnchor="middle">{clip(g.label, 22)}</text>
                  <text className="appf__node-s" x={NODE_W / 2} y="31" textAnchor="middle">
                    {count(g.total, side === "in" ? "input" : "output")}
                  </text>
                </g>
              );
            }))}
          {apps.map((a) => (
            <g key={a.id} transform={`translate(${APP_X},${appY(a.id) - (ROW - 8) / 2})`}
              className={`appf__app${hot === a.id ? " is-on" : hot ? " is-dim" : ""}`} role="button" tabIndex={0}
              aria-pressed={hot === a.id} aria-label={`${a.name}: show its signal flow`}
              onClick={() => setHot(hot === a.id ? "" : a.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setHot(hot === a.id ? "" : a.id); } }}>
              <title>{a.name}</title>
              <rect width={APP_W} height={ROW - 8} rx="6" />
              <text x={APP_W / 2} y={(ROW - 8) / 2 + 4} textAnchor="middle">{clip(a.name, 30)}</text>
            </g>
          ))}
        </svg>
      </div>
      <div className="appf__legend" aria-hidden>
        <span>Inputs of the ECU</span><span>Applications</span><span>Outputs of the ECU</span>
      </div>

      {sel ? (
        <p className="appf__detail" role="status">
          <strong>{sel.name}</strong> reads {describe(sel.inputs, "in")} and drives {describe(sel.outputs, "out")}.{" "}
          <button type="button" className="appd__link" onClick={() => onChart(sel.id)}>Show its flow chart</button>
        </p>
      ) : (
        <p className="appd__hint">
          Signals flow from left to right. A thicker line carries more signals. Click an application to see only its flow.
        </p>
      )}

      {links.length > 0 && (
        <div className="appf__links">
          <span className="appf__links-h">Passed from one application to another</span>
          <ul>
            {links.slice(0, 12).map((l) => (
              <li key={`${l.from.id}${l.to.id}${l.signal}`}>
                {l.from.name} <span aria-hidden>→</span><span className="sr-only"> passes </span> <em>{l.signal}</em> <span aria-hidden>→</span><span className="sr-only"> to </span> {l.to.name}
              </li>
            ))}
          </ul>
          {links.length > 12 && <span className="appd__more">and {links.length - 12} more</span>}
        </div>
      )}
    </div>
  );
}

interface Step { shape: "end" | "io" | "work" | "note"; title: string; items?: string[]; tone?: "in" | "out" }

/** The steps one application works through, from what the documents name. */
export function chartSteps(app: Application): Step[] {
  const names = (list: AppSignal[], test: (s: AppSignal) => boolean) => list.filter((s) => !s.notConsidered && test(s)).map((s) => s.name);
  const hw = (s: AppSignal) => s.via === "hw", own = (s: AppSignal) => s.via === "internal", net = (s: AppSignal) => !hw(s) && !own(s);
  const steps: Step[] = [{ shape: "end", title: "Start (each cycle)" }];
  const add = (list: string[], tone: "in" | "out", title: (n: number) => string) => { if (list.length) steps.push({ shape: "io", tone, title: title(list.length), items: list }); };
  add(names(app.inputs, hw), "in", (n) => `Read ${count(n, "wired input")}`);
  add(names(app.inputs, net), "in", (n) => `Receive ${count(n, "network signal")}`);
  add(names(app.inputs, own), "in", (n) => `Take ${count(n, "internal signal")} from other features`);
  steps.push({ shape: "work", title: `${app.name}: decide the outputs from the inputs` });
  if (app.note) steps.push({ shape: "note", title: "Open point in the document", items: [app.note] });
  add(names(app.outputs, hw), "out", (n) => `Drive ${count(n, "output")}`);
  add(names(app.outputs, net), "out", (n) => `Send ${count(n, "network signal")}`);
  add(names(app.outputs, own), "out", (n) => `Give ${count(n, "internal signal")} to other features`);
  steps.push({ shape: "end", title: "End of cycle" });
  return steps;
}

const sameState = (a: string, b: string) => slug(a) === slug(b);
/** "READY / DRIVE" or "Any" in a transition table → the states it means. */
function statesOf(cell: string, all: string[]): string[] {
  if (/^(any|all|\*|any state)/i.test(cell.trim())) return all;
  const exact = all.find((s) => sameState(s, cell));
  if (exact) return [exact];
  const parts = cell.split(/\s*(?:\/|,|\bor\b|\band\b)\s*/i).map((p) => all.find((s) => sameState(s, p))).filter(Boolean) as string[];
  return parts;
}

/** The state machine the requirement document defines for the feature, drawn as it is written. */
export function StateChart({ app }: { app: Application }) {
  const states = app.states ?? [], transitions = app.transitions ?? [];
  const [hot, setHot] = useState("");
  const names = states.map((s) => s.name);
  const ROW = 78, BOX_W = 250, BOX_H = 44, CX = 430, TOP = 20, LANE = 26;
  const y = (name: string) => TOP + names.findIndex((n) => n === name) * ROW + BOX_H / 2;
  const isAny = (cell: string) => /^(any|all|\*)/i.test(cell.trim());
  // "from any state" would be an arrow from every box: it is written under the target instead
  const edges = transitions.filter((t) => !isAny(t.source)).flatMap((t, ti) => statesOf(t.source, names).flatMap((a) => statesOf(t.target, names).map((b) => ({ t, ti, a, b }))));
  const fromAny = names.map((n) => ({ n, list: transitions.filter((t) => isAny(t.source) && statesOf(t.target, names).includes(n) && statesOf(t.target, names).length === 1) })).filter((x) => x.list.length);
  // straight down for a step to the next state; otherwise a side lane, forward on the right, backward on the left
  let right = 0, left = 0;
  const drawn = edges.map((e) => {
    const ia = names.indexOf(e.a), ib = names.indexOf(e.b);
    if (ib === ia + 1) return { ...e, d: `M${CX},${y(e.a) + BOX_H / 2} L${CX},${y(e.b) - BOX_H / 2 - 2}`, lx: CX + 8, ly: (y(e.a) + y(e.b)) / 2 + 4, anchor: "start" as const };
    const fwd = ib > ia;
    const lane = fwd ? ++right : ++left;
    const x0 = CX + (fwd ? BOX_W / 2 : -BOX_W / 2), x1 = x0 + (fwd ? 1 : -1) * (18 + lane * LANE);
    const ya = y(e.a) + (ia === ib ? -8 : 0), yb = y(e.b) + (ia === ib ? 8 : 0);
    return { ...e, d: `M${x0},${ya} L${x1},${ya} L${x1},${yb} L${x0 + (fwd ? 2 : -2)},${yb}`, lx: x1 + (fwd ? 4 : -4), ly: (ya + yb) / 2 + 4, anchor: (fwd ? "start" : "end") as "start" | "end" };
  });
  const H = TOP * 2 + Math.max(1, names.length) * ROW;
  const pad = 50 + Math.max(left, right) * LANE;
  const VW = BOX_W + pad * 2;
  const sel = transitions.find((t) => t.id === hot || `${t.source}>${t.target}` === hot);
  const key = (t: { id: string; source: string; target: string }) => t.id || `${t.source}>${t.target}`;
  return (
    <div className="appc appc--sm">
      <p className="appd__hint">
        Drawn from the state and transition tables of {app.document || "the requirement document"}: {count(states.length, "state")}, {count(transitions.length, "transition")}.
        Point at a transition, or pick it in the table, to see its condition and action.
      </p>
      <div className="appf__scroll">
        <svg className="appc__sm" viewBox={`${CX - VW / 2} 0 ${VW} ${H}`} style={{ width: VW }} role="img" aria-label={`State machine of ${app.name}`}>
          <defs>
            <marker id="appc-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L8,4 L0,8 z" className="appf__arrow" /></marker>
            <marker id="appc-arrow-on" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L8,4 L0,8 z" className="appc__arrow-on" /></marker>
          </defs>
          {drawn.map((e, i) => {
            const on = hot === key(e.t);
            return (
              <g key={i} className={`appc__edge${on ? " is-on" : hot ? " is-dim" : ""}`} onMouseEnter={() => setHot(key(e.t))} onMouseLeave={() => setHot("")}>
                <title>{`${e.t.id ? e.t.id + ": " : ""}${e.t.source} → ${e.t.target}\nWhen: ${e.t.condition || "not stated"}\nThen: ${e.t.action || "not stated"}`}</title>
                <path d={e.d} markerEnd={`url(#appc-arrow${on ? "-on" : ""})`} />
                <path d={e.d} className="appc__hit" />
                {e.t.id && <text x={e.lx} y={e.ly} textAnchor={e.anchor}>{e.t.id}</text>}
              </g>
            );
          })}
          {fromAny.map(({ n, list }) => (
            <text key={n} className="appc__any" x={CX - 10} y={y(n) + BOX_H / 2 + 14} textAnchor="end">
              {list.map((t, i) => (
                <tspan key={i} className={hot === key(t) ? "is-on" : ""} onMouseEnter={() => setHot(key(t))} onMouseLeave={() => setHot("")}>{i ? ", " : "▲ "}{t.id || "from"}</tspan>
              ))}
              <tspan> from any state</tspan>
            </text>
          ))}
          {states.map((s) => {
            const on = sel && (statesOf(sel.source, names).includes(s.name) || statesOf(sel.target, names).includes(s.name));
            return (
              <g key={s.name} className={`appc__state${on ? " is-on" : ""}`} transform={`translate(${CX - BOX_W / 2},${y(s.name) - BOX_H / 2})`}>
                <title>{s.description}</title>
                <rect width={BOX_W} height={BOX_H} rx="22" />
                <text x={BOX_W / 2} y={BOX_H / 2 + 5} textAnchor="middle">{clip(s.name, 28)}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <p className="appf__detail" role="status">
        {sel ? <><strong>{sel.id ? `${sel.id}: ` : ""}{sel.source} → {sel.target}.</strong> When: {sel.condition || "not stated"}. Then: {sel.action || "not stated"}.</>
          : "No transition selected."}
      </p>
      <div className="mdv__scroll">
        <table className="reqf__table" aria-label={`Transitions of ${app.name}`}>
          <thead><tr><th>ID</th><th>From</th><th>To</th><th>Condition</th><th>Action</th></tr></thead>
          <tbody>
            {transitions.map((t, i) => (
              <tr key={i} className={hot === key(t) ? "is-on" : ""} onMouseEnter={() => setHot(key(t))} onMouseLeave={() => setHot("")} onClick={() => setHot(key(t))}>
                <td>{t.id}</td><td>{t.source}</td><td>{t.target}</td><td>{t.condition}</td><td>{t.action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="appc__states">
        <summary>What each state means</summary>
        <dl>{states.map((s) => <div key={s.name}><dt>{s.name}</dt><dd>{s.description}</dd></div>)}</dl>
      </details>
    </div>
  );
}

export function FlowChart({ app }: { app: Application }) {
  const hasMachine = (app.states?.length ?? 0) >= 2 && (app.transitions?.length ?? 0) >= 1;
  const [view, setView] = useState<"doc" | "io">("doc");
  if (hasMachine)
    return (
      <div>
        <div className="appd__seg appc__switch" role="tablist" aria-label="Flow chart source">
          <button role="tab" aria-selected={view === "doc"} className={view === "doc" ? "is-on" : ""} onClick={() => setView("doc")}>From the document</button>
          <button role="tab" aria-selected={view === "io"} className={view === "io" ? "is-on" : ""} onClick={() => setView("io")}>Inputs to outputs</button>
        </div>
        {view === "doc" ? <StateChart app={app} /> : <IoChart app={app} />}
      </div>
    );
  return <IoChart app={app} />;
}

function IoChart({ app }: { app: Application }) {
  const steps = chartSteps(app);
  const skipped = [...app.inputs, ...app.outputs].filter((s) => s.notConsidered).length;
  return (
    <div className="appc">
      <ol className="appc__list" aria-label={`Flow chart of ${app.name}`}>
        {steps.map((s, i) => (
          <li key={i} className={`appc__step appc__step--${s.shape}${s.tone ? ` appc__step--${s.tone}` : ""}`}>
            <div className="appc__shape">
              <span className="appc__title">{s.title}</span>
              {s.items && (
                <span className="appc__items">
                  {s.items.slice(0, 8).join(" · ")}{s.items.length > 8 ? ` · and ${s.items.length - 8} more` : ""}
                </span>
              )}
            </div>
          </li>
        ))}
      </ol>
      <p className="appd__hint">
        The chart shows the order of work that the documents give: which signals are read, and which are driven.
        The conditions inside the application are not drawn, because the documents list signals and not rules.
        {skipped > 0 && ` ${count(skipped, "signal")} marked "not considered" ${skipped === 1 ? "is" : "are"} left out.`}
      </p>
    </div>
  );
}
