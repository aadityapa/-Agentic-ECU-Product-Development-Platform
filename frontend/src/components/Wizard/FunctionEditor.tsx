import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AppSignal, AppState, AppTransition, Application } from "../../api/workspaceClient";
import { BUS_TEXT, DETAIL_NAMES, type Draft, type EditReview, type Fact, factsOf, infoOf, reviewEdit } from "./functionEdits";

// Correct a function after the analysis: its inputs, outputs and, when the document has one, its
// state machine. Saving is two steps: the change and what it touches are shown first, and only a
// confirmed change is applied.

const VIAS = ["hw", "can", "lin", "internal"] as const;

/** The details of one signal: bit position, length, data type, range and whatever else the document gives it. */
function Details({ label, info, onChange }: { label: string; info: string; onChange: (info: string) => void }) {
  const { text, facts } = factsOf(info);
  const put = (next: Fact[]) => onChange(infoOf(text, next));
  const free = DETAIL_NAMES.filter((n) => !facts.some((f) => f.key.toLowerCase() === n.toLowerCase()));
  return (
    <div className="fned__details" role="group" aria-label={`Details of ${label}`}>
      {facts.length === 0 && <p className="wiz__hint">No details yet. Add the bit position, the length, the data type or any other detail.</p>}
      {facts.map((f, i) => (
        <div key={i} className="fned__fact">
          <input aria-label={`${label} detail ${i + 1} name`} value={f.key} list="fned-details" onChange={(e) => put(facts.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} placeholder="Detail" />
          <input aria-label={`${label} ${f.key || `detail ${i + 1}`}`} value={f.value} onChange={(e) => put(facts.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} placeholder="Value" />
          <button type="button" className="btn btn--sm" aria-label={`Remove ${f.key || "detail"} of ${label}`} onClick={() => put(facts.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <div className="fned__addfact">
        <span>Add:</span>
        {free.slice(0, 7).map((n) => <button key={n} type="button" className="wiz__linkbtn" onClick={() => onChange([infoOf(text, facts), `${n}: `].filter(Boolean).join(" | "))}>{n}</button>)}
        <button type="button" className="wiz__linkbtn" onClick={() => onChange([infoOf(text, facts), "Detail: "].filter(Boolean).join(" | "))}>Other…</button>
      </div>
      <datalist id="fned-details">{DETAIL_NAMES.map((n) => <option key={n} value={n} />)}</datalist>
    </div>
  );
}

function Rows({ side, list, onChange, focus }: { side: "Input" | "Output"; list: Draft[]; onChange: (next: Draft[]) => void; focus?: string }) {
  const first = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState<number | null>(() => { const i = list.findIndex((s) => focus && s.name === focus); return i >= 0 ? i : null; });
  useEffect(() => { first.current?.focus(); first.current?.select(); }, []);
  const set = (i: number, patch: Partial<Draft>) => onChange(list.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <fieldset className="fned__side">
      <legend>{side}s <span>{list.length}</span></legend>
      {list.length === 0 && <p className="wiz__hint">None.</p>}
      <ul>
        {list.map((s, i) => {
          const { text, facts } = factsOf(s.info);
          const label = `${side} ${i + 1}`;
          return (
            <li key={i} className={open === i ? "is-open" : ""}>
              <input aria-label={`${label} name`} value={s.name} ref={focus && s.name === focus ? first : undefined}
                onChange={(e) => set(i, { name: e.target.value })} placeholder="Signal name" />
              <select aria-label={`${label} type`} value={VIAS.includes((s.via ?? "hw") as typeof VIAS[number]) ? s.via ?? "hw" : "can"}
                onChange={(e) => set(i, { via: e.target.value as AppSignal["via"], kind: e.target.value === "hw" ? s.kind : e.target.value })}>
                {VIAS.map((v) => <option key={v} value={v}>{BUS_TEXT[v]}</option>)}
              </select>
              <input aria-label={`${label} description`} value={text} onChange={(e) => set(i, { info: infoOf(e.target.value, facts) })} placeholder="What it is" />
              <button type="button" className="btn btn--sm" aria-expanded={open === i} aria-label={`Details of ${side.toLowerCase()} ${s.name || i + 1}`}
                onClick={() => setOpen(open === i ? null : i)}>Details{facts.length ? ` (${facts.length})` : ""}</button>
              <button type="button" className="btn btn--sm" aria-label={`Remove ${side.toLowerCase()} ${s.name || i + 1}`} onClick={() => { onChange(list.filter((_, j) => j !== i)); setOpen(null); }}>Remove</button>
              {open === i && <Details label={label} info={s.info ?? ""} onChange={(info) => set(i, { info })} />}
            </li>
          );
        })}
      </ul>
      <button type="button" className="btn btn--sm" onClick={() => { onChange([...list, { name: "", via: "hw", kind: "", info: "" }]); setOpen(list.length); }}>Add {side.toLowerCase()}</button>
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
  const [extra, setExtra] = useState<string[]>(app.extra ?? []);
  const [review, setReview] = useState<EditReview | null>(null);
  const [sure, setSure] = useState(false);
  const after: Application = { ...app, inputs, outputs, states, transitions, extra };
  const live = useMemo(() => reviewEdit(app, after, apps, network), [app, inputs, outputs, states, transitions, extra, apps, network]);  // eslint-disable-line react-hooks/exhaustive-deps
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
            Correct what the analysis found: rename a signal, change its type or its details (bit position, length, data type, range…), add or
            remove one, add requirements{states.length ? ", or correct the states and transitions" : ""}.
            Nothing is saved until you have seen what the change does and confirmed it.
          </p>
          <div className="fned__body">
            <Rows side="Input" list={inputs} onChange={setInputs} focus={focus} />
            <Rows side="Output" list={outputs} onChange={setOutputs} focus={focus} />
            <fieldset className="fned__side fned__side--wide">
              <legend>Additional requirements and preconditions <span>{extra.length}</span></legend>
              <p className="wiz__hint">Anything the documents do not say and the software must respect: a precondition, a timing, a limit, a safety rule.</p>
              <ul>
                {extra.map((x, i) => (
                  <li key={i} className="fned__req">
                    <textarea aria-label={`Requirement ${i + 1}`} rows={2} value={x} onChange={(e) => setExtra(extra.map((y, j) => (j === i ? e.target.value : y)))}
                      placeholder="For example: the output is only driven when the ignition is on and the supply is above 9 V." />
                    <button type="button" className="btn btn--sm" aria-label={`Remove requirement ${i + 1}`} onClick={() => setExtra(extra.filter((_, j) => j !== i))}>Remove</button>
                  </li>
                ))}
              </ul>
              <button type="button" className="btn btn--sm" onClick={() => setExtra([...extra, ""])}>Add requirement</button>
            </fieldset>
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
              onClick={() => onSave({ ...app, inputs: strip(inputs), outputs: strip(outputs), states, transitions, extra: extra.map((x) => x.trim()).filter(Boolean) }, review,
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
