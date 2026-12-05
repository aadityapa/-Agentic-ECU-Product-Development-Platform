import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AppSignal, AppState, AppTransition, Application } from "../../api/workspaceClient";
import { BUS_TEXT, type Draft, type EditReview, reviewEdit } from "./functionEdits";

// Correct a function after the analysis: its inputs, outputs and, when the document has one, its
// state machine. Saving is two steps: the change and what it touches are shown first, and only a
// confirmed change is applied.

const VIAS = ["hw", "can", "lin", "internal"] as const;

function Rows({ side, list, onChange, focus }: { side: "Input" | "Output"; list: Draft[]; onChange: (next: Draft[]) => void; focus?: string }) {
  const first = useRef<HTMLInputElement | null>(null);
  useEffect(() => { first.current?.focus(); first.current?.select(); }, []);
  const set = (i: number, patch: Partial<Draft>) => onChange(list.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <fieldset className="fned__side">
      <legend>{side}s <span>{list.length}</span></legend>
      {list.length === 0 && <p className="wiz__hint">None.</p>}
      <ul>
        {list.map((s, i) => (
          <li key={i}>
            <input aria-label={`${side} ${i + 1} name`} value={s.name} ref={focus && s.name === focus ? first : undefined}
              onChange={(e) => set(i, { name: e.target.value })} placeholder="Signal name" />
            <select aria-label={`${side} ${i + 1} type`} value={VIAS.includes((s.via ?? "hw") as typeof VIAS[number]) ? s.via ?? "hw" : "can"}
              onChange={(e) => set(i, { via: e.target.value as AppSignal["via"], kind: e.target.value === "hw" ? s.kind : e.target.value })}>
              {VIAS.map((v) => <option key={v} value={v}>{BUS_TEXT[v]}</option>)}
            </select>
            <input aria-label={`${side} ${i + 1} description`} value={(s.info ?? "").split(" | ")[0]}
              onChange={(e) => set(i, { info: [e.target.value, ...(s.info ?? "").split(" | ").slice(1)].filter(Boolean).join(" | ") })} placeholder="What it is" />
            <button type="button" className="btn btn--sm" aria-label={`Remove ${side.toLowerCase()} ${s.name || i + 1}`} onClick={() => onChange(list.filter((_, j) => j !== i))}>Remove</button>
          </li>
        ))}
      </ul>
      <button type="button" className="btn btn--sm" onClick={() => onChange([...list, { name: "", via: "hw", kind: "", info: "" }])}>Add {side.toLowerCase()}</button>
    </fieldset>
  );
}

export function FunctionEditor({ app, apps, network, focus, onSave, onClose }: {
  app: Application;
  apps: Application[];
  /** names of the signals in the network databases and matrix, lower case without separators */
  network: Set<string>;
  /** the input, output or transition the reviewer clicked */
  focus?: string;
  onSave: (after: Application, review: EditReview, drafts: { inputs: Draft[]; outputs: Draft[] }) => void;
  onClose: () => void;
}) {
  const start = useMemo(() => ({
    inputs: app.inputs.map((s) => ({ ...s, uid: s.name })) as Draft[], outputs: app.outputs.map((s) => ({ ...s, uid: s.name })) as Draft[],
    states: (app.states ?? []).map((s) => ({ ...s })), transitions: (app.transitions ?? []).map((t) => ({ ...t })),
  }), [app]);
  const [inputs, setInputs] = useState<Draft[]>(start.inputs);
  const [outputs, setOutputs] = useState<Draft[]>(start.outputs);
  const [states, setStates] = useState<AppState[]>(start.states);
  const [transitions, setTransitions] = useState<AppTransition[]>(start.transitions);
  const [review, setReview] = useState<EditReview | null>(null);
  const [sure, setSure] = useState(false);
  const after: Application = { ...app, inputs, outputs, states, transitions };
  const live = useMemo(() => reviewEdit(app, after, apps, network), [app, inputs, outputs, states, transitions, apps, network]);  // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = live.changes.length > 0;
  const setT = (i: number, patch: Partial<AppTransition>) => setTransitions(transitions.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const strip = (list: Draft[]) => list.map(({ uid: _uid, ...s }) => ({ ...s, name: s.name.trim() }));

  return createPortal(
    <div className="fned__veil" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !dirty) onClose(); }}>
      <div className="fned" role="dialog" aria-modal="true" aria-label={`Edit ${app.name}`}>
        <header>
          <h2>{review ? "Check the change before saving" : `Edit ${app.name}`}</h2>
          <button type="button" className="btn btn--sm" onClick={onClose}>{dirty ? "Discard and close" : "Close"}</button>
        </header>

        {!review && (<>
          <p className="wiz__hint">
            Correct what the analysis found: rename a signal, change its type, add or remove one{states.length ? ", or correct the states and transitions" : ""}.
            Nothing is saved until you have seen what the change does and confirmed it.
          </p>
          <div className="fned__body">
            <Rows side="Input" list={inputs} onChange={setInputs} focus={focus} />
            <Rows side="Output" list={outputs} onChange={setOutputs} focus={focus} />
            {(states.length > 0 || transitions.length > 0) && (
              <fieldset className="fned__side fned__side--wide">
                <legend>States <span>{states.length}</span></legend>
                <ul>
                  {states.map((s, i) => (
                    <li key={i} className="fned__state">
                      <input aria-label={`State ${i + 1} name`} value={s.name} onChange={(e) => setStates(states.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                      <input aria-label={`State ${i + 1} description`} value={s.description} onChange={(e) => setStates(states.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                      <button type="button" className="btn btn--sm" aria-label={`Remove state ${s.name || i + 1}`} onClick={() => setStates(states.filter((_, j) => j !== i))}>Remove</button>
                    </li>
                  ))}
                </ul>
                <button type="button" className="btn btn--sm" onClick={() => setStates([...states, { name: "", description: "" }])}>Add state</button>
              </fieldset>
            )}
            {(states.length > 0 || transitions.length > 0) && (
              <fieldset className="fned__side fned__side--wide">
                <legend>Transitions <span>{transitions.length}</span></legend>
                <ul>
                  {transitions.map((t, i) => (
                    <li key={i} className="fned__tr">
                      <input aria-label={`Transition ${i + 1} ID`} value={t.id} onChange={(e) => setT(i, { id: e.target.value })} placeholder="ID" />
                      <input aria-label={`Transition ${i + 1} from`} value={t.source} onChange={(e) => setT(i, { source: e.target.value })} placeholder="From" list="fned-states" />
                      <input aria-label={`Transition ${i + 1} to`} value={t.target} onChange={(e) => setT(i, { target: e.target.value })} placeholder="To" list="fned-states" />
                      <input aria-label={`Transition ${i + 1} condition`} value={t.condition} onChange={(e) => setT(i, { condition: e.target.value })} placeholder="Condition" />
                      <input aria-label={`Transition ${i + 1} action`} value={t.action} onChange={(e) => setT(i, { action: e.target.value })} placeholder="Action" />
                      <button type="button" className="btn btn--sm" aria-label={`Remove transition ${t.id || i + 1}`} onClick={() => setTransitions(transitions.filter((_, j) => j !== i))}>Remove</button>
                    </li>
                  ))}
                </ul>
                <datalist id="fned-states">{states.map((s) => <option key={s.name} value={s.name} />)}<option value="Any" /></datalist>
                <button type="button" className="btn btn--sm" onClick={() => setTransitions([...transitions, { id: "", source: "", target: "", condition: "", action: "" }])}>Add transition</button>
              </fieldset>
            )}
          </div>
          <footer>
            <span role="status">{dirty ? `${live.changes.length} change${live.changes.length === 1 ? "" : "s"} not saved` : "No changes"}</span>
            <button type="button" className="btn btn--primary" disabled={!dirty} onClick={() => { setSure(false); setReview(live); }}>Check and save…</button>
          </footer>
        </>)}

        {review && (<>
          <div className="fned__body fned__review">
            <section aria-label="What changes">
              <h3>What changes</h3>
              <ul>{review.changes.map((c) => <li key={c}>{c}</li>)}</ul>
            </section>
            <section aria-label="Impact on the system">
              <h3>Impact on the system</h3>
              <ul>{review.impact.map((c) => <li key={c}>{c}</li>)}</ul>
            </section>
            {review.blocking.length > 0 && (
              <section aria-label="Must be corrected" className="fned__block" role="alert">
                <h3>Must be corrected before saving</h3>
                <ul>{review.blocking.map((c) => <li key={c}>{c}</li>)}</ul>
              </section>
            )}
            {review.warnings.length > 0 && (
              <section aria-label="Warnings" className="fned__warn" role="alert">
                <h3>This looks wrong</h3>
                <ul>{review.warnings.map((c) => <li key={c}>{c}</li>)}</ul>
                {review.blocking.length === 0 && (
                  <label><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I have checked this and want to save it anyway</label>
                )}
              </section>
            )}
          </div>
          <footer>
            <button type="button" className="btn" onClick={() => setReview(null)}>Back to editing</button>
            <button type="button" className="btn btn--primary" disabled={review.blocking.length > 0 || (review.warnings.length > 0 && !sure)}
              onClick={() => onSave({ ...app, inputs: strip(inputs), outputs: strip(outputs), states, transitions }, review,
                { inputs: inputs.map((s) => ({ ...s, name: s.name.trim() })), outputs: outputs.map((s) => ({ ...s, name: s.name.trim() })) })}>
              Confirm and save
            </button>
          </footer>
        </>)}
      </div>
    </div>,
    document.body,
  );
}
