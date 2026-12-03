import { useEffect, useRef, useState } from "react";
import type { RequirementScan } from "../../api/ecuSelectClient";

// Requirement documents in the ECU step. The application reads them, takes the
// counts of inputs, outputs and network channels they state, and chooses the
// board from those instead of from the catalogue's typical values.

const ACCEPT = ".pdf,.docx,.xlsx,.xlsm,.xls,.csv,.txt,.md,.json,.yaml,.yml,.xml,.arxml";
const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** Where the reading of the documents stands, for the progress display. */
export interface ScanProgress {
  phase: "idle" | "send" | "read" | "ai" | "done";
  /** share of the files sent to the server, 0..1 (measured) */
  sent: number;
  started: number;
  phaseStarted: number;
  took: number;
  /** the AI pass: done, failed (the keyword result stands) or skipped (no AI on the server) */
  ai: "pending" | "done" | "failed" | "skipped";
  readFailed: boolean;
}
export const IDLE_SCAN: ScanProgress = { phase: "idle", sent: 0, started: 0, phaseStarted: 0, took: 0, ai: "pending", readFailed: false };

const AI_USUAL_S = 40;        // the AI pass usually ends within this; the server stops it at 45 s
const secs = (ms: number) => { const t = Math.max(0, Math.round(ms / 1000)); return t < 60 ? `${t} s` : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")} min`; };
// eases towards 1 without reaching it: for steps whose end cannot be measured
const ease = (elapsed: number, usual: number) => 1 - Math.exp(-elapsed / usual * 1.6);

type StepState = "done" | "now" | "todo" | "bad" | "skip";

// what the AI pass looks for; shown in turn while it runs (hints, not a status report)
const AI_LOOKS_FOR = [
  "signal names in tables and lists",
  "whether each signal is an input or an output",
  "connector and MCU pins named in the text",
  "devices: sensors, switches, lamps, motors",
  "counts written out in sentences",
  "CAN and LIN channels",
];
const STAGES = [{ id: "send", label: "Send", share: 20 }, { id: "read", label: "Read", share: 30 }, { id: "ai", label: "AI check", share: 50 }] as const;

function Mark({ state }: { state: StepState }) {
  if (state === "done")
    return (
      <span className="scanp__mark" aria-hidden>
        <svg viewBox="0 0 16 16" className="scanp__svg"><path className="scanp__tick" d="M4.2 8.4l2.6 2.6 5-5.4" /></svg>
      </span>
    );
  return <span className="scanp__mark" aria-hidden>{state === "bad" ? "!" : state === "skip" ? "–" : ""}</span>;
}

function ScanSteps({ p, files, scan }: { p: ScanProgress; files: File[]; scan: RequirementScan | null }) {
  const [now, setNow] = useState(() => Date.now());
  const running = p.phase !== "idle" && p.phase !== "done";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 120);
    return () => clearInterval(t);
  }, [running]);
  if (p.phase === "idle") return null;

  const size = files.reduce((n, f) => n + f.size, 0);
  const inPhase = Math.max(0, (now - p.phaseStarted) / 1000);
  const order = ["send", "read", "ai", "done"] as const;
  const at = order.indexOf(p.phase as (typeof order)[number]);
  const state = (i: number): StepState => (at > i ? "done" : at === i ? "now" : "todo");
  const counts = scan?.evidence.length ?? 0;
  const signals = scan?.signals?.length ?? 0;
  const found = scan ? `${counts} count${counts === 1 ? "" : "s"}, ${signals} signal${signals === 1 ? "" : "s"} found` : "";
  const okDocs = scan?.documents.filter((d) => d.ok).length ?? 0;

  // send is measured; read and the AI pass are eased over their usual time
  const pct = p.phase === "send" ? p.sent * 20
    : p.phase === "read" ? 20 + ease(inPhase, 4) * 30
    : p.phase === "ai" ? 50 + ease(inPhase, AI_USUAL_S) * 48
    : 100;
  const hint = AI_LOOKS_FOR[Math.floor(inPhase / 3.5) % AI_LOOKS_FOR.length];

  const steps: { state: StepState; title: string; detail: string }[] = [
    { state: state(0), title: `Sending ${files.length} file${files.length === 1 ? "" : "s"} (${kb(size)})`,
      detail: p.phase === "send" ? `${Math.round(p.sent * 100)}% sent` : "" },
    { state: p.readFailed ? "bad" : state(1), title: "Reading text and tables, searching for counts and signals",
      detail: p.readFailed ? "could not be read" : at > 1 ? `${okDocs} of ${files.length} read; ${found}` : p.phase === "read" ? secs(inPhase * 1000) : "" },
    { state: p.readFailed ? "skip" : p.phase === "done" ? (p.ai === "done" ? "done" : p.ai === "failed" ? "bad" : "skip") : state(2),
      title: "AI reads the documents for details the search misses",
      detail: p.phase === "ai" ? `${secs(inPhase * 1000)}, usually under ${AI_USUAL_S} s. You can continue meanwhile.`
        : p.phase === "done" ? (p.ai === "done" ? found : p.ai === "failed" ? "did not finish; the search result is used" : p.readFailed ? "" : "not available; the search result is used") : "" },
  ];
  const head = p.phase === "done"
    ? (p.readFailed ? "The documents could not be read" : `Documents read in ${secs(p.took)}`)
    : p.phase === "send" ? "Sending your documents" : p.phase === "read" ? "Reading your documents" : "First result ready; the AI is refining it";
  const cls = `scanp${running ? " is-running" : " is-done"}${p.readFailed ? " is-failed" : ""}`;

  return (
    <div className={cls} role="status" aria-label="Reading progress">
      <div className="scanp__head">
        <span className="scanp__title">
          {!running && !p.readFailed && <Mark state="done" />}
          {head}
        </span>
        {running && (
          <span className="scanp__time"><strong className="scanp__pct">{Math.round(pct)}%</strong> · {secs(now - p.started)}</span>
        )}
      </div>
      <div className="scanp__track">
        <div className="scanp__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}
          aria-label="Reading the documents">
          <div className="scanp__fill" style={{ width: `${pct}%` }}><span className="scanp__head-dot" /></div>
          <span className="scanp__cut" style={{ left: "20%" }} /><span className="scanp__cut" style={{ left: "50%" }} />
        </div>
        <div className="scanp__stages" aria-hidden>
          {STAGES.map((st, i) => (
            <span key={st.id} className={`scanp__stage is-${p.phase === "done" ? "done" : state(i)}`} style={{ width: `${st.share}%` }}>{st.label}</span>
          ))}
        </div>
      </div>
      <ol className="scanp__steps">
        {steps.map((s, i) => (
          <li key={i} className={`scanp__step is-${s.state}`}>
            <Mark state={s.state} />
            <span className="scanp__text">
              {s.title}{s.detail && <span className="scanp__detail" key={s.state}> {s.detail}</span>}
              {s.state === "now" && i === 2 && (
                <span className="scanp__hint" aria-hidden>Looking for <em key={hint}>{hint}</em></span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function RequirementDocs({ files, onFiles, scan, busy, refining = false, error, progress = IDLE_SCAN }: {
  files: File[];
  onFiles: (f: File[]) => void;
  scan: RequirementScan | null;
  busy: boolean;
  /** The quick result is shown; the AI is still reading the documents. */
  refining?: boolean;
  error: string;
  progress?: ScanProgress;
}) {
  const input = useRef<HTMLInputElement>(null);
  const add = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      const at = next.findIndex((x) => x.name === f.name);
      if (at >= 0) next[at] = f; else next.push(f);
    }
    onFiles(next.slice(0, 20));
    if (input.current) input.current.value = "";
  };
  const status = (name: string) => scan?.documents.find((d) => d.name === name);
  const found = scan?.evidence ?? [];

  return (
    <div className="wiz__section reqdocs">
      <h3 className="wiz__h3">Requirement documents</h3>
      <p className="wiz__hint">
        Optional. Add the specifications of the ECU, as many files as you have. The inputs, outputs and networks they ask for
        are used to choose the board in the next step, and the documents are imported into the project.
      </p>
      {files.length > 0 && (
        <ul className="dbc__list" aria-label="Requirement documents">
          {files.map((f) => {
            const st = status(f.name);
            return (
              <li key={f.name} className="dbc__row dbc__row--plain">
                <span className="dbc__name">{f.name}</span>
                <span className={`wiz__hint ${st && !st.ok ? "reqdocs__bad" : ""}`}>
                  {st ? (st.ok ? "Read" : st.error) : busy ? "Reading" : kb(f.size)}
                </span>
                <button type="button" className="wiz__fn-x" aria-label={`Remove ${f.name}`}
                  onClick={() => onFiles(files.filter((x) => x.name !== f.name))}>×</button>
              </li>
            );
          })}
        </ul>
      )}
      <input ref={input} type="file" accept={ACCEPT} multiple hidden aria-label="Add requirement documents"
        onChange={(e) => add(e.target.files)} />
      <button type="button" className="btn btn--sm" onClick={() => input.current?.click()}>
        {files.length ? "Add more documents" : "Add requirement documents"}
      </button>
      {files.length > 0 && <ScanSteps p={progress} files={files} scan={scan} />}
      {busy && progress.phase === "idle" && <p className="wiz__hint" role="status">Reading the documents</p>}
      {refining && !busy && (
        <p className="wiz__hint" role="status">
          The AI is reading the documents as well and will refine these counts. You can continue in the meantime.
        </p>
      )}
      {error && <p className="wiz__error" role="alert">{error}</p>}
      {!busy && scan && files.length > 0 && (
        found.length > 0 || (scan.signals?.length ?? 0) > 0 ? (
          <div className="reqdocs__found" aria-live="polite">
            <p className="reqdocs__head">
              Found in your documents ({scan.provider.startsWith("openai") ? "read by the AI" : "keyword search"}). These counts choose the board:
            </p>
            <ul className="reqdocs__list">
              {found.map((e) => (
                <li key={e.key}>
                  <strong>{e.value}</strong> {e.label}
                  {e.assumed && <span className="wiz__hint"> (named without a count: one assumed)</span>}
                  {e.quote && <q className="reqdocs__quote" title={e.document}>{e.quote}</q>}
                </li>
              ))}
            </ul>
            {(scan.signals?.length ?? 0) > 0 && (
              <p className="reqdocs__head">
                {scan.signals!.length} named signal{scan.signals!.length === 1 ? "" : "s"}: {scan.signals!.slice(0, 5).map((s) => s.name).join(", ")}
                {scan.signals!.length > 5 ? " ..." : ""}. Each gets a proposed pin on the pin step, where you confirm or change it.
              </p>
            )}
            <p className="wiz__hint">Check them in the next two steps; you can change any count there.</p>
          </div>
        ) : scan.documents.some((d) => d.ok) ? (
          <p className="wiz__hint" role="status">
            No input, output or network counts were found in the documents, so the board is chosen from the typical needs of the ECU.
          </p>
        ) : null
      )}
    </div>
  );
}
