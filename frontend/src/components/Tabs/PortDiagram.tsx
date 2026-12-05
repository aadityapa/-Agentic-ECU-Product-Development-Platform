import type { Application } from "../../api/workspaceClient";
import { kindColor, kindText } from "./ApplicationFlow";
import { CATEGORY_LABEL, portsOf, type Port, type PortGroup } from "./ports";

// LEFT = Require ports, CENTER = the feature, RIGHT = Provide ports.
// Used on the Dashboard (one feature at a time, with Correct) and in the wizard (all features).

const CAT_COLOR: Record<string, string> = { can: "#5aa2ff", lin: "#c6e14b", hw: "#38d6ee", internal: "#b79cff", net: "#9fb3c8" };

/** "Potentiometer (0–5 V; sensor ground)" → name and remark. */
function splitName(name: string): [string, string] {
  const m = name.match(/^(.{3,}?)\s*\((.+)\)\s*$/);
  return m ? [m[1], m[2]] : [name, ""];
}

export interface PortMove {
  /** Other features a port can be moved to while correcting. */
  targets: { id: string; name: string }[];
  onMove: (side: "inputs" | "outputs", name: string, to: string) => void;
}

function PortSide({ side, groups, move, onEdit }: { side: "require" | "provide"; groups: PortGroup[]; move?: PortMove; onEdit?: (name: string) => void }) {
  const title = side === "require" ? "Require ports" : "Provide ports";
  return (
    <section className={`ports__side ports__side--${side}`} aria-label={title}>
      <h4 className="ports__side-h">{title}<span>{side === "require" ? "inputs" : "outputs"}</span></h4>
      {groups.length === 0 && <p className="ports__none">None in the source data</p>}
      {groups.map((g) => (
        <div key={g.category} className="ports__group" style={{ ["--c" as string]: CAT_COLOR[g.category] }}>
          <span className="ports__group-h">{g.label} <span>({g.ports.length})</span></span>
          <ul aria-label={`${title}: ${g.label}`}>
            {g.ports.map((p) => <PortRow key={p.name} port={p} side={side} move={move} onEdit={onEdit} />)}
          </ul>
        </div>
      ))}
    </section>
  );
}

function PortRow({ port, side, move, onEdit }: { port: Port; side: "require" | "provide"; move?: PortMove; onEdit?: (name: string) => void }) {
  const s = port.signal;
  const [core, rest] = splitName(port.name);
  const kind = kindText(s.kind);
  // what the port is: the document's description first, then its other columns
  const [what, ...facts] = (s.info ?? "").split(" | ").filter(Boolean);
  const tipId = `tip-${side}-${port.name.replace(/[^a-zA-Z0-9]+/g, "-")}`;
  return (
    <li className={`ports__port${s.notConsidered ? " is-skipped" : ""}${s.info ? " has-tip" : ""}`} style={{ ["--k" as string]: kindColor(s.kind) }}>
      <span className="ports__pin" aria-hidden />
      {s.info && (
        <span className="ports__tip" role="tooltip" id={tipId}>
          <strong>{port.name}</strong>
          <span className="ports__tip-cat">{side === "require" ? "Input" : "Output"} · {CATEGORY_LABEL[port.category]}</span>
          {what && <span>{what}</span>}
          {facts.length > 0 && <span className="ports__tip-facts">{facts.map((f) => <span key={f}>{f}</span>)}</span>}
        </span>
      )}
      <div className={`ports__box${onEdit ? " is-editable" : ""}`} tabIndex={s.info ? 0 : undefined} aria-describedby={s.info ? tipId : undefined}
        onClick={onEdit ? () => onEdit(port.name) : undefined} title={onEdit ? "Click to edit" : undefined}>
        <span className="ports__name">{core}</span>
        {rest && <span className="ports__rest">{rest}</span>}
        <span className="ports__tags">
          {s.origin === "ai" && <span className="ports__tag ports__tag--ai" title="Not in the requirement documents: suggested for this function">new</span>}
          {kind && port.category === "hw" && <span className="ports__tag">{kind}</span>}
          {s.pin && <span className="ports__tag">pin {s.pin}</span>}
          {port.peers.length > 0 && (
            <span className="ports__tag ports__tag--dep" title={port.peers.join(", ")}>
              {side === "require" ? "from " : "to "}{port.peers.slice(0, 2).join(", ")}{port.peers.length > 2 ? ` +${port.peers.length - 2}` : ""}
            </span>
          )}
          {(s.shared ?? 0) > 1 && <span className="ports__tag" title={`Used by ${s.shared} features`}>shared ×{s.shared}</span>}
          {s.notConsidered && <span className="ports__tag ports__tag--off">not considered</span>}
          {onEdit && <button type="button" className="ports__edit" aria-label={`Edit ${port.name}`} onClick={(e) => { e.stopPropagation(); onEdit(port.name); }}>Edit</button>}
        </span>
        {move && (
          <select className="ports__move" aria-label={`Move ${port.name}`} value=""
            onChange={(e) => e.target.value && move.onMove(side === "require" ? "inputs" : "outputs", port.name, e.target.value)}>
            <option value="">Move to…</option>
            {move.targets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            <option value="-">Remove</option>
          </select>
        )}
      </div>
    </li>
  );
}

export function PortDiagram({ app, apps, compact, center, move, onEdit }: {
  app: Application;
  apps: Application[];
  compact?: boolean;
  /** Replaces the feature name in the center (the rename box while correcting). */
  center?: React.ReactNode;
  move?: PortMove;
  /** Makes every port editable: called with the port's name when it is clicked. */
  onEdit?: (name: string) => void;
}) {
  const p = portsOf(app, apps);
  return (
    <div className={`ports${compact ? " ports--compact" : ""}`} aria-label={`Port diagram of ${app.name}`}>
      <PortSide side="require" groups={p.require} move={move} onEdit={onEdit} />
      <div className="ports__feature">
        <span className="ports__feature-k">Feature</span>
        {center ?? <strong>{app.name}</strong>}
        <span className="ports__feature-n">{p.requireCount} require · {p.provideCount} provide</span>
      </div>
      <PortSide side="provide" groups={p.provide} move={move} onEdit={onEdit} />
    </div>
  );
}
