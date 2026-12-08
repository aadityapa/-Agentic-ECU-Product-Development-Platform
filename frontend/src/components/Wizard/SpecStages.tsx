import { useRef, useState, type ReactNode } from "react";
import type { RequirementIssue, RequirementScan } from "../../api/ecuSelectClient";
import type { StageInfo } from "../Tabs/sysStages";
import { ACCEPT_SPECS, count, kb, DeepAnalysis, Found, IssueList, NodeQuestion, Running, SyncAnimation, type AiRun, type FileRun } from "./RequirementFlow";

// The screens of the first three System Engineering stages (KARNEX, 2026-12-08). Each shows only its own content,
// picked from the saved state, never from the button pressed last:
//   Collect system specifications  the project's specification files with Keep / Edit (new version) / Obsolete
//   Analysis                       the files with their analysis status, Re-Analysis
//   Sync                           the sync of the analysed files, its status and the issues to answer or skip

export type SpecStatus = "new" | "changed" | "analysed" | "notext" | "bad" | "obsolete";
export interface SpecRow {
  name: string;
  size: number;
  status: SpecStatus;
  /** earlier versions kept in the file's history */
  earlier: number;
  /** what the analysis found in it, or why it failed */
  found: string;
  /** whether the last sync took this version over */
  synced: boolean;
  /** never analysed: it can still be removed (a file added by mistake) */
  removable: boolean;
}

const STATUS: Record<SpecStatus, string> = {
  new: "New", changed: "Changed", analysed: "Analysed", notext: "No text", bad: "Could not be read", obsolete: "Obsolete",
};

/** Collect system specifications: every specification file of the project, earlier ones too. */
export function SpecFiles({ rows, onAdd, onNewVersion, onObsolete, onRemove, children, note }: {
  rows: SpecRow[];
  onAdd: (files: File[]) => void;
  onNewVersion: (name: string, file: File) => void;
  onObsolete: (name: string, obsolete: boolean) => void;
  onRemove: (name: string) => void;
  /** under the list: the networks question */
  children?: ReactNode;
  note?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const [versionOf, setVersionOf] = useState("");
  const [over, setOver] = useState(false);
  const add = (list: FileList | null) => {
    if (list && list.length) onAdd(Array.from(list));
    if (input.current) input.current.value = "";
  };
  const inScope = rows.filter((r) => r.status !== "obsolete").length;
  return (
    <>
      <h2 className="wiz__q">System specifications</h2>
      <p className="wiz__help">
        Every specification file of this project. Add one or many files; keep a file, upload a new version of it (Edit) or set it
        obsolete (out of scope). Then press Analysis: new and changed files are analysed.
      </p>
      {note}
      <div className={`reqf__drop${over ? " is-over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        <div>
          <strong>Drop files here</strong>
          <span>Excel, Word, PDF, CSV, text, XML, ARXML, DBC, LDF, CDD, KDD, or a ZIP package of them.</span>
        </div>
        <input ref={input} type="file" accept={ACCEPT_SPECS} multiple hidden aria-label="Add requirement documents" onChange={(e) => add(e.target.files)} />
        <input ref={versionInput} type="file" accept={ACCEPT_SPECS} hidden aria-label="New version of a specification file"
          onChange={(e) => { const f = e.target.files?.[0]; if (f && versionOf) onNewVersion(versionOf, f); setVersionOf(""); if (versionInput.current) versionInput.current.value = ""; }} />
        <button type="button" className="btn" onClick={() => input.current?.click()}>Add</button>
      </div>
      {rows.length > 0 ? (
        <div className="reqf__box">
          <div className="reqf__box-h">{count(rows.length, "specification file")}{rows.length !== inScope ? `, ${inScope} in scope` : ""}</div>
          <ul className="reqf__files spec__files" aria-label="Specification files">
            {rows.map((r) => {
              const off = r.status === "obsolete";
              return (
                <li key={r.name} className={`spec__row is-${r.status}`}>
                  <span className="reqf__name">{r.name}</span>
                  <span className="reqf__dim">{kb(r.size)}{r.earlier ? ` · ${count(r.earlier, "earlier version")}` : ""}</span>
                  <span className={`spec__status is-${r.status}`}>{STATUS[r.status]}</span>
                  <span className="spec__ops" role="group" aria-label={`${r.name}: keep, edit or obsolete`}>
                    <button type="button" className={`btn btn--sm${off ? "" : " is-on"}`} aria-pressed={!off} onClick={() => off && onObsolete(r.name, false)}>Keep</button>
                    <button type="button" className="btn btn--sm" disabled={off} aria-label={`Edit ${r.name}: upload a new version`}
                      onClick={() => { setVersionOf(r.name); versionInput.current?.click(); }}>Edit</button>
                    <button type="button" className={`btn btn--sm${off ? " is-on" : ""}`} aria-pressed={off} onClick={() => !off && onObsolete(r.name, true)}>Obsolete</button>
                    {r.removable && <button type="button" className="wiz__fn-x" aria-label={`Remove ${r.name}`} onClick={() => onRemove(r.name)}>×</button>}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <p className="wiz__empty">No specification file yet.</p>
      )}
      {children}
    </>
  );
}

/** Analysis: only the specification files with their analysis status (and, while it runs, the run itself). */
export function AnalysisScreen({ rows, running, runs, ai, onStop, onReAnalyse, info, scan, nodes, onNode, error }: {
  rows: SpecRow[];
  running: boolean;
  runs: FileRun[];
  ai: AiRun;
  onStop: () => void;
  onReAnalyse: () => void;
  info: StageInfo;
  scan: RequirementScan | null;
  nodes: Record<string, string>;
  onNode: (key: string, node: string) => void;
  error?: string;
}) {
  if (running) return <Running runs={runs} ai={ai} onStop={onStop} />;
  const shown = rows.filter((r) => r.status !== "obsolete");
  const left = rows.length - shown.length;
  return (
    <>
      <h2 className="wiz__q">Analysis of the specifications</h2>
      <p className="wiz__help" role="status"><StageBadge info={info} /> {info.text}.</p>
      {shown.length === 0 ? (
        <p className="wiz__empty">No specification to analyse. Add files in Collect system specifications, or continue without them.</p>
      ) : (
        <div className="reqf__box">
          <div className="reqf__box-h">{count(shown.length, "file")}{left ? ` (${left} obsolete left out)` : ""}</div>
          <ul className="reqf__files" aria-label="Analysis status">
            {shown.map((r) => (
              <li key={r.name}>
                <span className="reqf__name">{r.name}</span>
                <span className={`reqf__dim reqf__grow${r.status === "bad" ? " reqdocs__bad" : ""}`}>{r.found}</span>
                <span className={r.status === "analysed" ? "reqf__ok" : r.status === "bad" ? "reqdocs__bad" : "reqf__dim"}>
                  {r.status === "analysed" ? "✓ Analysed" : r.status === "notext" ? "Skipped, no text" : r.status === "bad" ? "Not read" : "Not analysed yet"}
                </span>
                <span className="reqf__dim spec__sync">{r.synced ? "Synced" : "Not synced"}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p className="wiz__error" role="alert">{error}</p>}
      {info.state === "done" && <NodeQuestion scan={scan} nodes={nodes} onNode={onNode} />}
      {shown.length > 0 && (
        <div className="reqf__actions">
          <span className="reqf__dim">Re-Analysis reads every file again.</span>
          <button type="button" className="btn" onClick={onReAnalyse}>Re-Analysis</button>
        </div>
      )}
    </>
  );
}

/** Sync: the analysed specifications synced into the project; the animation only right after Sync All or Re-Sync. */
export function SyncScreen({ info, syncing, items, onSynced, onReSync, canSync, issues, onIssues, scan, runs, took, ai, files, ecuName, changes }: {
  info: StageInfo;
  syncing: boolean;
  items: string[];
  onSynced: () => void;
  onReSync: () => void;
  canSync: boolean;
  issues: RequirementIssue[];
  onIssues: (list: RequirementIssue[]) => void;
  scan: RequirementScan | null;
  runs: FileRun[];
  took: number;
  ai: AiRun;
  files: File[];
  ecuName: string;
  /** what the last sync changed against the one before (signals added or removed) */
  changes?: string;
}) {
  const [more, setMore] = useState(false);
  if (syncing) return <SyncAnimation items={items} onSynced={onSynced} />;
  const synced = info.state === "done" || info.state === "active";
  return (
    <>
      <h2 className="wiz__q">Sync of the specifications</h2>
      <div className={`spec__syncstate is-${info.state}`} role="status" aria-label="Sync status">
        <StageBadge info={info} />
        <span>{info.state === "off" ? "Nothing analysed to sync yet. Analyse the specifications first." : info.text}</span>
        {canSync && <button type="button" className="btn" onClick={onReSync}>{synced ? "Re-Sync" : "Sync All"}</button>}
      </div>
      {synced && changes && <p className="wiz__hint" role="note">{changes}</p>}
      {synced && <IssueList issues={issues} onIssues={onIssues} scan={scan} />}
      {synced && scan && (
        <>
          <button type="button" className="wiz__linkbtn" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? "Hide what the sync took over" : "Show what the sync took over"}
          </button>
          {more && (
            <div className="spec__found">
              <Found scan={scan} runs={runs} took={took} ai={ai} />
              {files.length > 0 && <DeepAnalysis files={files} ecuName={ecuName} />}
            </div>
          )}
        </>
      )}
    </>
  );
}

/** The stage's state as a dot and its %. */
export function StageBadge({ info }: { info: StageInfo }) {
  const pct = info.total <= 0 ? 0 : Math.round(Math.min(1, info.done / info.total) * 100);
  const word = info.state === "done" ? "Done" : info.state === "active" ? "In progress" : info.state === "off" ? "Not open yet" : "Pending";
  return (
    <span className={`spec__badge is-${info.state}`}>
      <span className={`ph-dot ph-dot--${info.state === "off" ? "locked" : info.state}`} aria-hidden />
      {word} · {pct}%
    </span>
  );
}
