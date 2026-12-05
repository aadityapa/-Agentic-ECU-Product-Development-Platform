import { useState } from "react";
import type { Application } from "../../api/workspaceClient";
import { FlowChart, FlowDiagram } from "../Tabs/ApplicationFlow";
import { PortDiagram } from "../Tabs/PortDiagram";

// The ticked functions of the ECU, drawn three ways in the wizard's live view.
// They follow the selection: tick, untick, rename or add a function and the
// diagrams change at once.

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function Empty() {
  return (
    <p className="stage__muted fnv__empty">
      No functions are ticked yet. Pick the ECU, then tick its functions on the Functions step; add requirement
      documents to give them their inputs and outputs.
    </p>
  );
}

/** Every ticked function as a port diagram: Require ports left, the feature, Provide ports right. */
/** `onEdit(function id, clicked input / output)` opens the editor: every port and every function can be corrected. */
type OnEdit = (id: string, focus?: string) => void;

export function FunctionBlocks({ apps, title, only, onPick, onEdit }: { apps: Application[]; title: string; only?: string; onPick?: (name: string) => void; onEdit?: OnEdit }) {
  const [sel, setSel] = useState("");               // "" = the first function; "*" = all of them
  if (!apps.length) return <Empty />;
  const id = only ?? sel;
  const shown = id === "*" ? apps : [apps.find((a) => a.id === id) ?? apps[0]];
  return (
    <div className="fnv" aria-label={`Function block diagram of ${title}`}>
      <label className="fnv__pick">
        <span>Function</span>
        <select aria-label="Function for the block diagram" value={id === "*" ? "*" : shown[0].id}
          onChange={(e) => { setSel(e.target.value); onPick?.(e.target.value === "*" ? "" : apps.find((a) => a.id === e.target.value)?.name ?? ""); }}>
          {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          {apps.length > 1 && <option value="*">All {apps.length} functions</option>}
        </select>
        <span>{title}: {count(apps.length, "function")} ticked. Point at an input or output to see what it is{onEdit ? "; click it to edit" : ""}.</span>
        {onEdit && id !== "*" && <button type="button" className="btn btn--sm" onClick={() => onEdit(shown[0].id)}>Edit this function</button>}
      </label>
      <ul className="fnv__list">
        {shown.map((a) => <li key={a.id}><PortDiagram app={a} apps={apps} compact onEdit={onEdit ? (name) => onEdit(a.id, name) : undefined} /></li>)}
      </ul>
    </div>
  );
}

export function FunctionFlowDiagram({ apps, title, onChart, focus }: { apps: Application[]; title: string; onChart: (id: string) => void; focus?: string }) {
  if (!apps.length) return <Empty />;
  return <div className="fnv"><FlowDiagram apps={apps} title={title} onChart={onChart} focus={focus} /></div>;
}

export function FunctionFlowChart({ apps, pick, onEdit }: { apps: Application[]; pick?: string; onEdit?: OnEdit }) {
  const [id, setId] = useState(pick ?? "");
  if (!apps.length) return <Empty />;
  const app = apps.find((a) => a.id === (pick && id === "" ? pick : id)) ?? apps[0];
  return (
    <div className="fnv">
      <label className="fnv__pick">
        <span>Function</span>
        <select aria-label="Function for the flow chart" value={app.id} onChange={(e) => setId(e.target.value)}>
          {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        {onEdit && <button type="button" className="btn btn--sm" onClick={() => onEdit(app.id)}>Edit this function</button>}
        {onEdit && <span>Inputs, outputs{app.states?.length ? ", states and transitions" : ""} can be corrected.</span>}
      </label>
      <FlowChart app={app} />
    </div>
  );
}
