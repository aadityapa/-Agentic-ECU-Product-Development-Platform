import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ecuSelectClient, type DeepJob, type RequirementIssue, type RequirementScan } from "../../api/ecuSelectClient";
import { MiniMarkdown } from "./MiniMarkdown";
import { filterIssues, NO_FILTER, options, type IssueFilter } from "./requirementIssues";
import { choicesOf, docLabel, netKey, NOT_ON } from "./networkNodes";

// The requirement step of the wizard, after the ECU and its functions:
//   add      "Do you have any requirement documents?" and Start analysis
//   run      which file is analysed now, and what is read in it
//   result   everything the analysis found
//   sync     the files move into the Sync button; the result goes into the project setup
//   issues   what needs the engineer's attention, with filters, a response box and Skip

export type ReqPhase = "add" | "run" | "result" | "sync" | "issues";
export interface FileRun {
  name: string;
  state: "wait" | "send" | "read" | "done" | "bad" | "skip";
  sent: number;            // share sent to the server, 0..1 (measured)
  found: string;           // what was found in it, or why it failed
}
export interface AiRun { state: "wait" | "now" | "done" | "failed" | "skipped"; started: number }

const ACCEPT = ".pdf,.docx,.xlsx,.xlsm,.xls,.csv,.txt,.md,.json,.yaml,.yml,.xml,.arxml,.zip,.dbc,.ldf,.cdd,.kdd,.kdbc,.odx,.pdx,.png,.jpg,.jpeg";
const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const AI_LOOKS_FOR = [
  "signal names in tables and lists", "whether each signal is an input or an output", "connector and MCU pins named in the text",
  "devices: sensors, switches, lamps, motors", "counts written out in sentences", "CAN and LIN channels",
];
// no waiting in automated tests (set in the test setup file)
const NO_WAIT = !!(globalThis as { __KARNEX_NO_WAIT__?: boolean }).__KARNEX_NO_WAIT__;
const SYNC_STEP_MS = NO_WAIT ? 0 : 950;     // one item flying into the Sync button
const SYNC_END_MS = NO_WAIT ? 0 : 1600;     // the finishing burst, before the issues are shown
const SYNC_START_MS = NO_WAIT ? 0 : 700;    // the screen is seen first, then the sync starts by itself

interface Props {
  phase: ReqPhase;
  files: File[];
  onFiles: (f: File[]) => void;
  runs: FileRun[];
  ai: AiRun;
  scan: RequirementScan | null;
  ecuName?: string;
  took: number;
  error: string;
  /** What goes into the project besides the files, for the sync screen ("9 functions"). */
  extras: string[];
  issues: RequirementIssue[];
  onIssues: (list: RequirementIssue[]) => void;
  /** The node this ECU is in each network description found, by netKey ("-": not on it). */
  nodes: Record<string, string>;
  onNode: (key: string, node: string) => void;
  onStart: () => void;
  onStop: () => void;
  onSync: () => void;      // show the sync screen
  onSynced: () => void;    // the animation ended: take the result over
  /** After the sync: back to the file list, to add, replace or remove documents. */
  onChangeDocs?: () => void;
  /** The documents are those of the synced result: go back to it without analysing again. */
  onKeepSynced?: () => void;
  /** The project exists: what changes here goes into it with "Update project". */
  updating?: boolean;
}

export function RequirementFlow(p: Props) {
  if (p.phase === "run") return <Running {...p} />;
  if (p.phase === "result") return <Result {...p} />;
  if (p.phase === "sync") return <Sync {...p} />;
  if (p.phase === "issues") return <Issues {...p} />;
  return <Add {...p} />;
}

function Add({ files, onFiles, onStart, error, onKeepSynced, updating }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const add = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      const at = next.findIndex((x) => x.name === f.name);
      if (at >= 0) next[at] = f; else next.push(f);
    }
    onFiles(next);
    if (input.current) input.current.value = "";
  };
  return (
    <>
      <h2 className="wiz__q">Do you have any requirement documents?</h2>
      <p className="wiz__help">
        Add the specifications of this ECU, as many files as you have. They are analysed to find its inputs, outputs and
        networks, and imported into the project. No documents? Press Continue.
      </p>
      {updating && (
        <p className="wiz__hint" role="note">
          The project exists already. Add, replace or remove documents here, analyse and sync them, then press "Update project" on the last step:
          new and changed documents are imported (a changed file as a new version), and network files you take out are taken out of the K-Stack input.
        </p>
      )}
      <div className={`reqf__drop${over ? " is-over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        <div>
          <strong>Drop files here</strong>
          <span>Excel, Word, PDF, CSV, text, XML, ARXML, DBC, LDF, CDD, KDD, or a ZIP package of them. As many files as you have.</span>
        </div>
        <input ref={input} type="file" accept={ACCEPT} multiple hidden aria-label="Add requirement documents" onChange={(e) => add(e.target.files)} />
        <button type="button" className="btn" onClick={() => input.current?.click()}>{files.length ? "Add more documents" : "Add documents"}</button>
      </div>
      {files.length > 0 && (
        <div className="reqf__box">
          <div className="reqf__box-h">{count(files.length, "document")} added</div>
          <ul className="reqf__files" aria-label="Requirement documents">
            {files.map((f) => (
              <li key={f.name}>
                <span className="reqf__name">{f.name}</span>
                <span className="reqf__dim">{kb(f.size)}</span>
                <button type="button" className="wiz__fn-x" aria-label={`Remove ${f.name}`} onClick={() => onFiles(files.filter((x) => x.name !== f.name))}>×</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p className="wiz__error" role="alert">{error}</p>}
      {files.length > 0 && (
        <div className="reqf__actions">
          <span className="reqf__dim">Nothing is changed until you sync the result.</span>
          {onKeepSynced && <button type="button" className="btn" onClick={onKeepSynced}>Keep the synced result</button>}
          <button type="button" className="btn btn--primary" onClick={onStart}>Start analysis</button>
        </div>
      )}
    </>
  );
}

function Running({ runs, ai, onStop }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 200); return () => clearInterval(t); }, []);
  const done = runs.filter((r) => r.state === "done" || r.state === "bad" || r.state === "skip").length;
  const current = runs.find((r) => r.state === "send" || r.state === "read");
  // files are 70% of the bar, the AI check the rest (eased: its end cannot be measured)
  const aiSecs = ai.state === "now" ? Math.max(0, (now - ai.started) / 1000) : 0;
  const part = current ? (current.state === "send" ? current.sent * 0.4 : 0.7) : 0;
  const pct = ai.state === "now" ? 70 + (1 - Math.exp(-aiSecs / 40 * 1.6)) * 28
    : ai.state === "wait" ? ((done + part) / Math.max(1, runs.length)) * 70 : 100;
  const hint = AI_LOOKS_FOR[Math.floor(aiSecs / 3.5) % AI_LOOKS_FOR.length];
  const label = { wait: "Waiting", send: "Analysing now", read: "Analysing now", done: "Done", bad: "Could not be read", skip: "Skipped, no text" } as const;
  return (
    <>
      <h2 className="wiz__q">Analysing your documents</h2>
      <p className="wiz__help" role="status">
        {ai.state === "now" ? "All files are read. The AI is checking them for details the search misses."
          : current ? `File ${done + 1} of ${runs.length}: ${current.name}` : "Starting"}
      </p>
      <div className="reqf__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Analysis of the documents">
        <div style={{ width: `${pct}%` }} />
      </div>
      <ul className="reqf__runs" aria-label="Files being analysed">
        {runs.map((r) => {
          const on = r.state === "send" || r.state === "read";
          return (
            <li key={r.name} className={`reqf__run is-${r.state}`} aria-current={on ? "true" : undefined}>
              <div className="reqf__run-top"><strong>{r.name}</strong><span className="reqf__state">{label[r.state]}</span></div>
              <div className="reqf__dim">
                {r.state === "wait" ? "Next: text, tables, signals and networks."
                  : r.state === "send" ? `Sending the file, ${Math.round(r.sent * 100)}%`
                  : r.state === "read" ? "Reading its text and tables; finding inputs, outputs and networks."
                  : r.found}
              </div>
              {on && (
                <div className="reqf__chips" aria-hidden>
                  <span className={r.state === "read" ? "is-done" : "is-now"}>{r.state === "read" ? "✓ Sent" : "● Sending"}</span>
                  <span className={r.state === "read" ? "is-now" : ""}>{r.state === "read" ? "● Text and tables" : "Text and tables"}</span>
                  <span>Inputs and outputs</span><span>Networks</span><span>Applications</span>
                </div>
              )}
            </li>
          );
        })}
        <li className={`reqf__run is-${ai.state === "now" ? "read" : ai.state === "wait" ? "wait" : "done"}`} aria-current={ai.state === "now" ? "true" : undefined}>
          <div className="reqf__run-top"><strong>AI check across all documents</strong>
            <span className="reqf__state">{ai.state === "now" ? "Analysing now" : ai.state === "wait" ? "Waiting" : "Done"}</span></div>
          <div className="reqf__dim">
            {ai.state === "now" ? <>Running for {Math.round(aiSecs)} s, usually under 40 s. Looking for <em key={hint}>{hint}</em>.</>
              : "After the files: reads the sentences for details the tables do not hold."}
          </div>
        </li>
      </ul>
      <div className="reqf__actions">
        <span className="reqf__dim">Nothing is changed yet.</span>
        <button type="button" className="btn" onClick={onStop}>Stop analysis</button>
      </div>
    </>
  );
}

/** The AI studies every document in full and writes one engineering report. Takes minutes. */
function DeepAnalysis({ files, ecuName }: { files: File[]; ecuName: string }) {
  const [job, setJob] = useState<DeepJob | null>(null);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const id = job?.state === "running" ? job.id : "";
  useEffect(() => {
    if (!id) return;
    let stop = false;
    const tick = async () => {
      try { const j = await ecuSelectClient.deepGet(id); if (!stop) setJob(j); }
      catch (e) { if (!stop) { setError(e instanceof Error ? e.message : String(e)); setJob(null); } }
    };
    const t = setInterval(() => void tick(), 2000);
    return () => { stop = true; clearInterval(t); };
  }, [id]);
  const start = async () => {
    setError(""); setStarting(true);
    try {
      const { id: newId } = await ecuSelectClient.deepStart(files, ecuName);
      setJob({ id: newId, state: "running", done: 0, total: 0, current: "Reading the files", report: "", error: "", took: 0 });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setStarting(false); }
  };
  const save = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([job?.report ?? ""], { type: "text/markdown" }));
    a.download = `${(ecuName || "ECU").replace(/[^\w.-]+/g, "_")}_Engineering_Understanding.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const pct = job && job.total ? Math.round((job.done / job.total) * 100) : 0;
  return (
    <section className="reqf__deep" aria-label="Deep analysis">
      <div className="reqf__deep-head">
        <div>
          <h3 className="wiz__h3">Deep analysis by the AI</h3>
          <p className="reqf__dim">
            The AI studies every document in full, one by one, with its highest reasoning, and writes an engineering understanding of the
            package: the ECU, its networks, every feature, the signals and I/O, diagnostics, safety, and the conflicts it finds.
            It uses the counts above as facts. It takes a few minutes and uses more AI credit than the quick analysis.
          </p>
        </div>
        {job?.state !== "running" && (
          <button type="button" className="btn" disabled={starting || !files.length} onClick={() => void start()}>
            {starting ? "Starting…" : job?.state === "done" ? "Run again" : "Start deep analysis"}
          </button>
        )}
      </div>
      {job?.state === "running" && (
        <div role="status">
          <div className="reqf__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Deep analysis"><div style={{ width: `${Math.max(3, pct)}%` }} /></div>
          <span className="reqf__dim">{job.current || "Working"}{job.total ? `: ${job.done} of ${job.total} steps` : ""}, {Math.round(job.took)} s</span>
        </div>
      )}
      {(error || job?.state === "failed") && <p className="wiz__error" role="alert">{error || job?.error}</p>}
      {job?.state === "done" && (
        <>
          <div className="reqf__actions">
            <span className="reqf__dim">Written by the AI in {Math.round(job.took)} s from {Math.max(0, job.total - 1)} documents. Check it against the sources before relying on it.</span>
            <button type="button" className="btn btn--sm" onClick={save}>Download report (.md)</button>
          </div>
          <div className="reqf__report" aria-label="Engineering understanding"><MiniMarkdown text={job.report} /></div>
        </>
      )}
    </section>
  );
}

/** "Which node is this ECU?" for every DBC, LDF and communication matrix found. */
function NodeQuestion({ scan, nodes, onNode }: Props) {
  const docs = scan?.networks ?? [];
  if (!docs.length) return null;
  const chosen = choicesOf(docs, nodes);
  const open = docs.filter((d) => !nodes[netKey(d)]).length;
  return (
    <section className="reqf__nodes" aria-label="Network nodes">
      <h3 className="wiz__h3">Which node is this ECU?</h3>
      <p className="reqf__dim">
        These files describe {docs.length === 1 ? "a network" : "networks"}. Pick the node that is this ECU: the signals it sends
        become its outputs (Tx) and the signals it receives become its inputs (Rx). ★ marks the node that matches the ECU name.
        In a matrix, a signal with no transmitter or no receiver stated is taken as this ECU's, and rows with no node at all
        are its own hardware inputs, outputs and internal variables.
        {open > 0 && <strong className="reqf__need"> {open === 1 ? "1 file needs" : `${open} files need`} an answer before the sync.</strong>}
      </p>
      <ul className="reqf__nodelist">
        {docs.map((d, i) => {
          const k = netKey(d);
          const c = chosen[i];
          const sel = nodes[k] ?? "";
          return (
            <li key={k} className={sel ? "" : "is-open"}>
              <span className="reqf__nodefile">
                <strong>{docLabel(d)}</strong>
                <span className="reqf__dim">{d.bus} {d.kind === "matrix" ? "communication matrix" : d.kind.toUpperCase()}, {d.nodes.length} nodes, {d.signals.length} network signals{d.local ? `, ${d.local} rows of this ECU's own` : ""}</span>
              </span>
              <label className="reqf__nodepick">
                <span className="sr-only">This ECU in {docLabel(d)}</span>
                <select aria-label={`This ECU in ${docLabel(d)}`} value={sel} onChange={(e) => onNode(k, e.target.value)}>
                  <option value="" disabled>Choose the node…</option>
                  {d.nodeList.map((n) => (
                    <option key={n.name} value={n.name}>{n.name === d.suggested ? "★ " : ""}{n.name} (sends {n.tx}, receives {n.rx})</option>
                  ))}
                  <option value={NOT_ON}>This ECU is not on this network</option>
                </select>
              </label>
              <span className="reqf__txrx" aria-live="polite">
                {c.node ? <><b>Tx {c.tx.length}</b> · <b>Rx {c.rx.length}</b></> : sel === NOT_ON ? "not used" : "—"}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Result(p: Props) {
  const { scan, runs, took, ai, onStart, onSync, nodes } = p;
  const [full, setFull] = useState(false);
  if (!scan) return null;
  const nets = scan.networks ?? [];
  const unanswered = nets.filter((d) => !nodes[netKey(d)]).length;
  const chosen = choicesOf(nets, nodes);
  const txAll = new Set(chosen.flatMap((c) => c.tx)).size, rxAll = new Set(chosen.flatMap((c) => c.rx)).size;
  const r = scan.requirement;
  const outs = (r.hsOut ?? 0) + (r.lsOut ?? 0) + (r.hbridge ?? 0) + (r.pwmOut ?? 0);
  const signals = scan.signals ?? [];
  const specs = (scan.applications ?? []).filter((a) => a.requirements || a.purpose);
  const reqTotal = specs.reduce((n, a) => n + (a.requirements ?? 0), 0);
  const tiles: [number, string][] = [
    ...(specs.length ? [[specs.length, "features"], [reqTotal, "numbered requirements"]] as [number, string][]
      : [[scan.applications?.length ?? 0, "applications"]] as [number, string][]), [signals.length, "hardwired signals"], [(r.di ?? 0) + (r.wss ?? 0), "digital inputs"],
    [r.ai ?? 0, "analog inputs"], [outs, "outputs"], [(r.can ?? 0) + (r.lin ?? 0), "CAN and LIN buses"],
    ...(nets.length ? [[txAll, "network signals sent (Tx)"], [rxAll, "network signals received (Rx)"]] as [number, string][] : []),
    ...(scan.internals?.length ? [[scan.internals.length, "internal variables"]] as [number, string][] : []),
  ];
  const secs = Math.max(1, Math.round(took / 1000));
  return (
    <>
      <h2 className="wiz__q">Analysis complete</h2>
      <p className="wiz__help">
        {count(runs.filter((x) => x.state === "done").length, "document")} analysed in {secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} min ${secs % 60} s`}
        {ai.state === "done" ? ", checked by the AI" : ai.state === "failed" ? "; the AI check did not finish" : ai.state === "skipped" ? "; no AI on this server, so the text search was used" : ""}.
        This is what was found.
      </p>
      <ul className="reqf__tiles" aria-label="Found in the documents">
        {tiles.map(([n, l]) => <li key={l}><strong>{n}</strong><span>{l}</span></li>)}
      </ul>
      <div className="reqf__box">
        <div className="reqf__box-h">Found in each file</div>
        <ul className="reqf__files" aria-label="Found in each file">
          {runs.map((x) => (
            <li key={x.name}>
              <span className="reqf__name">{x.name}</span>
              <span className={`reqf__dim reqf__grow${x.state === "bad" ? " reqdocs__bad" : ""}`}>{x.found}</span>
              <span className={x.state === "bad" ? "reqdocs__bad" : x.state === "skip" ? "reqf__dim" : "reqf__ok"}>
                {x.state === "bad" ? "not read" : x.state === "skip" ? "skipped" : "✓ analysed"}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <button type="button" className="wiz__linkbtn" aria-expanded={full} onClick={() => setFull(!full)}>
        {full ? "Hide the full analysis report" : "Show the full analysis report"}
      </button>
      {full && (
        <div className="reqf__report" aria-label="Full analysis report">
          <h3 className="wiz__h3">Counts ({scan.provider.startsWith("openai") ? "read by the AI" : "text search"})</h3>
          {scan.evidence.length === 0 ? <p className="reqf__dim">No counts were stated.</p> : (
            <ul className="reqdocs__list">
              {scan.evidence.map((e) => (
                <li key={e.key}><strong>{e.value}</strong> {e.label}{e.assumed && <span className="wiz__hint"> (named without a count: one assumed)</span>}
                  {e.quote && <q className="reqdocs__quote" title={e.document}>{e.quote}</q>}</li>
              ))}
            </ul>
          )}
          {signals.length > 0 && (<>
            <h3 className="wiz__h3">Named signals ({signals.length})</h3>
            <p className="reqf__dim">{signals.slice(0, 60).map((s) => s.name).join(", ")}{signals.length > 60 ? ` and ${signals.length - 60} more` : ""}</p>
          </>)}
          {(scan.applications?.length ?? 0) > 0 && (<>
            <h3 className="wiz__h3">Applications ({scan.applications!.length})</h3>
            <p className="reqf__dim">{scan.applications!.map((a) => `${a.name} (${a.inputs.length} in, ${a.outputs.length} out)`).join(", ")}</p>
          </>)}
          {(scan.internals?.length ?? 0) > 0 && (<>
            <h3 className="wiz__h3">Internal variables of this ECU ({scan.internals!.length})</h3>
            <p className="reqf__dim">{scan.internals!.slice(0, 60).join(", ")}{scan.internals!.length > 60 ? ` and ${scan.internals!.length - 60} more` : ""}</p>
          </>)}
          {scan.functions.length > 0 && (<>
            <h3 className="wiz__h3">Functions the documents add ({scan.functions.length})</h3>
            <p className="reqf__dim">{scan.functions.join(", ")}</p>
          </>)}
        </div>
      )}
      {specs.length > 0 && (
        <div className="reqf__box">
          <div className="reqf__box-h">Features, from their specifications ({specs.length}; {reqTotal} numbered requirements)</div>
          <div className="mdv__scroll">
            <table className="reqf__table" aria-label="Features">
              <thead><tr><th>Feature</th><th>Requirements</th><th>Highest ASIL</th><th>Inputs</th><th>Outputs</th><th>DTCs</th></tr></thead>
              <tbody>
                {specs.map((a) => {
                  const by = (via: string[] | undefined) => ["can", "lin", "hw", "internal"].map((k) => [k, (via ?? []).filter((v) => v === k).length] as const)
                    .filter(([, n]) => n).map(([k, n]) => `${n} ${k === "hw" ? "hardwired" : k === "internal" ? "internal" : k.toUpperCase()}`).join(", ");
                  return (
                    <tr key={a.name} title={a.purpose}>
                      <td><strong>{a.name}</strong><span className="reqf__dim reqf__block">{a.document}</span></td>
                      <td>{a.requirements ?? 0}</td><td>{a.asil || "not stated"}</td>
                      <td>{a.inputs.length}<span className="reqf__dim reqf__block">{by(a.inputVia)}</span></td>
                      <td>{a.outputs.length}<span className="reqf__dim reqf__block">{by(a.outputVia)}</span></td>
                      <td>{a.dtcs ?? 0}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {(scan.overview?.length ?? 0) > 0 && (
        <div className="reqf__box">
          <div className="reqf__box-h">Package overview: every count with its source. Different views of the same signals are not added together.</div>
          <div className="mdv__scroll">
            <table className="reqf__table" aria-label="Package overview">
              <thead><tr><th>Area</th><th>What</th><th>Count</th><th>Counted in</th></tr></thead>
              <tbody>
                {scan.overview!.map((o, i) => (
                  <tr key={i}><td>{o.group}</td><td>{o.label}{o.note && <span className="reqf__dim reqf__block">{o.note}</span>}</td>
                    <td><strong>{o.value}</strong></td><td className="reqf__dim">{o.source}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <DeepAnalysis files={p.files} ecuName={p.ecuName ?? ""} />
      <NodeQuestion {...p} />
      <div className="reqf__actions">
        <button type="button" className="btn" onClick={onStart}>Analyse again</button>
        <span className="reqf__sync-go">
          {unanswered > 0 && <span className="reqf__dim">Choose the node first</span>}
          <button type="button" className="btn btn--primary" disabled={unanswered > 0} onClick={onSync}>Sync all files</button>
        </span>
      </div>
    </>
  );
}

// The sync stage is drawn in a fixed 600 x 460 frame that scales with the pane, so the
// SVG effects (lines, particles, rings) and the HTML cards share one set of coordinates.
const SW = 600, SH = 460, CX = 300, CY = 230, RX = 200, RY = 170;
const BTN_R = 66;                                   // the Sync button: 22% of the width
const ARC_R = 82, RING_R = 96, ARC_C = 2 * Math.PI * ARC_R;
const SPARKS = Array.from({ length: 12 }, (_, i) => i * 30);
const tagOf = (name: string) => {
  const m = name.match(/\.([a-z0-9]{1,5})$/i);
  return m ? m[1].toUpperCase() : /function/i.test(name) ? "FN" : "DATA";
};

function Sync({ files, extras, onSynced }: Props) {
  const items = useMemo(() => [...files.map((f) => f.name), ...extras], [files, extras]);
  const [n, setN] = useState(-1);          // -1: not started; then the item flying in now (all before it are in)
  const ended = useRef(false);
  // "Sync all files" was the request: start on our own, a moment after the screen is shown
  useEffect(() => {
    const t = setTimeout(() => setN((cur) => (cur < 0 ? 0 : cur)), SYNC_START_MS);
    return () => clearTimeout(t);
  }, []);
  // the latest onSynced is called, but a new one (every render of the wizard makes one) must not restart
  // or cancel the end of the sync: that left the screen waiting for ever
  const onEnd = useRef(onSynced);
  onEnd.current = onSynced;
  useEffect(() => {
    if (n < 0 || ended.current) return;
    if (n >= items.length) { ended.current = true; setTimeout(() => onEnd.current(), SYNC_END_MS); return; }
    const t = setTimeout(() => setN(n + 1), SYNC_STEP_MS);
    return () => clearTimeout(t);
  }, [n, items.length]);

  const total = items.length;
  const inCount = n < 0 ? 0 : Math.min(n, total);
  const done = n >= total;
  const pct = Math.round((inCount / Math.max(1, total)) * 100);
  const shown = done || total === 0 ? -1 : Math.max(n, 0);           // the one file on screen
  // each file comes from its own point on an ellipse, starting half a step from the top so no card sits on the heading
  const at = items.map((_, i) => {
    const a = ((-90 + ((i + 0.5) * 360) / total) * Math.PI) / 180;
    return { x: CX + RX * Math.cos(a), y: CY + RY * Math.sin(a) };
  });
  const pctX = (x: number) => `${(x / SW) * 100}%`;
  const pctY = (y: number) => `${(y / SH) * 100}%`;
  const v = (o: Record<string, string>) => o as CSSProperties;

  return (
    <>
      <h2 className="wiz__q">{n < 0 ? "Sync everything into the project" : done ? "Everything is in the project" : "Syncing everything into the project"}</h2>
      <p className="wiz__help" role="status">
        {n < 0 ? "Starting. Every file moves in, and what the analysis found is taken over into the project setup and the functions."
          : done ? `All ${count(total, "item")} are in. Opening the issues…` : `${inCount} of ${total} in. ${items[n]} is moving in.`}
      </p>
      <div className={`reqs${n < 0 ? " is-idle" : done ? " is-done" : " is-busy"}`}>
        <svg className="reqs__fx" viewBox={`0 0 ${SW} ${SH}`} preserveAspectRatio="none" aria-hidden>
          <defs>
            <radialGradient id="reqs-glow">
              <stop offset="0%" stopColor="var(--accent-2)" stopOpacity=".45" />
              <stop offset="100%" stopColor="var(--accent-2)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle className="reqs__halo" cx={CX} cy={CY} r={150} fill="url(#reqs-glow)" />
          {shown >= 0 && [shown].map((i) => {
            const p = at[i];
            const st = i === n ? "now" : "wait";
            return (
              <g key={items[i]} className={`reqs__ray is-${st}`}>
                <line x1={p.x} y1={p.y} x2={CX} y2={CY} />
                {st === "now" && [0, 1, 2, 3, 4].map((k) => (
                  <circle key={k} className="reqs__dot" r={k % 2 ? 2 : 3}
                    style={v({ "--x0": `${p.x}px`, "--y0": `${p.y}px`, "--cx": `${CX}px`, "--cy": `${CY}px`, animationDelay: `${k * 0.14}s` })} />
                ))}
              </g>
            );
          })}
          <circle className="reqs__ring" cx={CX} cy={CY} r={RING_R} />
          <g className="reqs__orbit">
            <circle cx={CX + RING_R} cy={CY} r="3" /><circle cx={CX - RING_R} cy={CY} r="2" /><circle cx={CX} cy={CY + RING_R} r="2.5" />
          </g>
          <circle className="reqs__track" cx={CX} cy={CY} r={ARC_R} />
          <circle className="reqs__arc" cx={CX} cy={CY} r={ARC_R} transform={`rotate(-90 ${CX} ${CY})`}
            strokeDasharray={ARC_C} strokeDashoffset={ARC_C * (1 - pct / 100)} />
          {/* on every arrival: a shockwave and a burst of sparks, remounted so they play again */}
          {inCount > 0 && (
            <g key={`hit${inCount}`} className={done ? "is-final" : ""}>
              <circle className="reqs__wave" cx={CX} cy={CY} r={BTN_R} />
              <circle className="reqs__wave reqs__wave--2" cx={CX} cy={CY} r={BTN_R} />
              <g transform={`translate(${CX} ${CY})`}>
                {SPARKS.map((a) => <line key={a} className="reqs__spark" x1="0" y1="0" x2={done ? 16 : 10} y2="0" style={v({ "--a": `${a + inCount * 13}deg` })} />)}
              </g>
            </g>
          )}
        </svg>

        {/* one file at a time: only the file moving in now is drawn, so no two cards overlap */}
        {shown >= 0 && (
          <div key={`card${shown}`} className={`reqs__card reqs__card--one is-${shown === n ? "now" : "wait"}`} aria-hidden
            style={{ left: pctX(at[shown].x), top: pctY(at[shown].y) }}>
            <span className="reqs__card-in" style={v({ "--d": "0s" })}>
              <span className="reqs__tag">{tagOf(items[shown])}</span>
              <span className="reqs__text">
                <span className="reqs__name">{items[shown]}</span>
                <span className="reqs__state">{shown === n ? `Moving in · ${shown + 1} of ${total}` : `Next · 1 of ${total}`}</span>
              </span>
            </span>
          </div>
        )}
        <ul className="sr-only" aria-label="Items to sync">
          {items.map((name, i) => (
            <li key={name}>{name}: {i < inCount ? "synced" : i === n ? "moving in" : "waiting"}</li>
          ))}
        </ul>

        {/* the file itself flying along its line into the button, with a comet trail */}
        {n >= 0 && !done && (
          <div key={`fly${n}`} className="reqs__flight" aria-hidden>
            {[4, 3, 2, 1, 0].map((k) => (
              <span key={k} className={`reqs__fly${k === 0 ? " is-head" : ""}`}
                style={v({ "--dx": `${((at[n].x - CX) / SW) * 100}%`, "--dy": `${((at[n].y - CY) / SH) * 100}%`, animationDelay: `${k * 0.045}s`, "--k": String(k) })}>
                <span className="reqs__packet">{k === 0 ? tagOf(items[n]) : ""}</span>
              </span>
            ))}
          </div>
        )}

        <button type="button" className="reqs__btn" disabled={n >= 0} onClick={() => setN(0)}>
          <span className="reqs__btn-main">{n < 0 ? "Starting" : done ? "✓ Synced" : "Syncing"}</span>
          <span className="reqs__btn-sub">{n < 0 ? count(total, "item") : `${pct}%`}</span>
        </button>
      </div>
    </>
  );
}

function Issues({ issues, onIssues, scan, files, onChangeDocs }: Props) {
  const [filter, setFilter] = useState<IssueFilter>(NO_FILTER);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const shown = filterIssues(issues, filter);
  const open = issues.filter((i) => i.status === "open").length;
  const patch = (id: string, change: Partial<RequirementIssue>) => onIssues(issues.map((i) => (i.id === id ? { ...i, ...change } : i)));
  const STATUS: Record<string, string> = { open: "Open", answered: "Answered", skipped: "Skipped" };
  const select = (key: keyof IssueFilter, label: string, all: string, name = (v: string) => v) => (
    <label className="reqf__filter">
      <span>{label}</span>
      <select value={filter[key]} onChange={(e) => setFilter({ ...filter, [key]: e.target.value })}>
        <option value="">{all} ({filterIssues(issues, { ...filter, [key]: "" }).length})</option>
        {options(issues, filter, key).map((o) => <option key={o.value} value={o.value}>{name(o.value)} ({o.n})</option>)}
      </select>
    </label>
  );
  const r = scan?.requirement ?? {};
  return (
    <>
      <h2 className="wiz__q">
        {issues.length === 0 ? "Sync finished. Nothing needs your attention" : `Sync finished. ${count(issues.length, "thing")} need${issues.length === 1 ? "s" : ""} your attention`}
      </h2>
      <p className="wiz__help">
        {issues.length === 0
          ? "The documents were taken over without a problem. Press Continue."
          : "Answer an issue in its text box, or skip it. Your responses are saved with the project. Nothing here blocks you: press Continue when you are done."}
      </p>
      {onChangeDocs && (
        <div className="reqf__actions">
          <span className="reqf__dim">{count(files.length, "document")} synced: {files.map((f) => f.name).join(", ") || "none"}.</span>
          <button type="button" className="btn" onClick={onChangeDocs}>Add or change documents</button>
        </div>
      )}
      {issues.length > 0 && (
        <div className="reqf__filters">
          <div className="reqf__filter-row">
            {select("file", "File", "All files")}
            {select("feature", "Feature", "All features")}
            {select("status", "Status", "All", (v) => STATUS[v] ?? v)}
          </div>
          <div className="reqf__filter-foot">
            <span className="reqf__dim" role="status">Showing {shown.length} of {count(issues.length, "issue")}, {open} open</span>
            {(filter.file || filter.feature || filter.status) && <button type="button" className="wiz__linkbtn" onClick={() => setFilter(NO_FILTER)}>Clear filters</button>}
          </div>
        </div>
      )}
      <ul className="reqf__issues" aria-label="Issues">
        {shown.map((i) => {
          const draft = drafts[i.id] ?? i.response;
          return (
            <li key={i.id} className={`reqf__issue is-${i.severity} is-${i.status}`}>
              <span className="reqf__sev">{i.status === "answered" ? "Answered" : i.status === "skipped" ? "Skipped" : i.severity === "must" ? "Must fix" : "Check"}</span>
              <div className="reqf__issue-body">
                <strong>{i.title}</strong>
                <span className="reqf__dim">{i.detail}</span>
                <span className="reqf__tags">{i.file && <span>{i.file}</span>}{i.feature && <span>{i.feature}</span>}</span>
                <label className="reqf__reply">
                  <span>Your response</span>
                  <span className="reqf__reply-row">
                    <input className="wiz__input" aria-label={`Your response to: ${i.title}`} maxLength={2000} value={draft}
                      placeholder="Write your answer or decision" onChange={(e) => setDrafts({ ...drafts, [i.id]: e.target.value })} />
                    <button type="button" className="btn btn--sm" disabled={!draft.trim() || (draft === i.response && i.status === "answered")}
                      onClick={() => patch(i.id, { response: draft.trim(), status: "answered" })}>Save response</button>
                  </span>
                </label>
              </div>
              <button type="button" className="btn btn--sm" aria-label={`${i.status === "skipped" ? "Reopen" : "Skip"}: ${i.title}`}
                onClick={() => patch(i.id, { status: i.status === "skipped" ? (i.response ? "answered" : "open") : "skipped" })}>
                {i.status === "skipped" ? "Reopen" : "Skip"}
              </button>
            </li>
          );
        })}
      </ul>
      {issues.length > 0 && shown.length === 0 && <p className="wiz__empty">No issue matches these filters.</p>}
      <p className="reqf__dim">
        Taken over into the project setup: {count(scan?.evidence.length ?? 0, "count")}, {count(scan?.signals?.length ?? 0, "named signal")},{" "}
        {count(scan?.applications?.length ?? 0, "application")}{r.can ? `, ${count(r.can, "CAN channel")}` : ""}.
      </p>
      {open > 0 && (
        <div className="reqf__actions">
          <span />
          <button type="button" className="btn" onClick={() => onIssues(issues.map((i) => (i.status === "open" ? { ...i, status: "skipped" } : i)))}>
            Skip all {open} open
          </button>
        </div>
      )}
    </>
  );
}
