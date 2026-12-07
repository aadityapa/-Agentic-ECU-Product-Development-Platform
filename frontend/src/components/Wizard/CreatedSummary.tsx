import { useRef, useState } from "react";
import type { AgentRun } from "../../api/kstackAgent";
import { workspaceClient, type ProjectWorkspace } from "../../api/workspaceClient";
import { ConfigCheck } from "./ConfigCheck";
import { KStackAgentPanel } from "./KStackAgentPanel";
import { canSaveToFolder, saveProjectToPc, zipUrl } from "../../api/saveToPc";

// What was created for the project, with the buttons that hand it over to
// K-Stack and the IDE. Shown at the end of the wizard and on the Dashboard. In the wizard the
// summary (project folder, K-Stack project, pin mapping, workspace, AI data) is the result of
// generating the code from K-Stack: it is shown once that has run.

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const when = (iso: string | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

export function CreatedSummary({ workspace, compact = false, onWorkspace, summaryOnGenerate = false, onReady }: {
  workspace: ProjectWorkspace;
  compact?: boolean;
  /** Called with the updated project after a sync or a code generation. */
  onWorkspace?: (w: ProjectWorkspace) => void;
  /** The wizard: the summary is shown when the code was generated from K-Stack (or had been before). */
  summaryOnGenerate?: boolean;
  /** Called when the summary is shown after a code generation. */
  onReady?: () => void;
}) {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState("");
  // the Dashboard owns the project state; the wizard's last screen keeps its own
  const [local, setLocal] = useState<ProjectWorkspace | null>(null);
  const ws = onWorkspace ? workspace : (local ?? workspace);
  const update = (w: ProjectWorkspace) => (onWorkspace ? onWorkspace(w) : setLocal(w));
  // the summary as the result of "generate the code from K-Stack"
  const [generated, setGenerated] = useState(false);
  const showSummary = !summaryOnGenerate || generated || !!ws.lastGenerate?.ok;
  const summaryRef = useRef<HTMLDivElement>(null);
  const ready = () => {
    setGenerated(true);
    onReady?.();
    setTimeout(() => summaryRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }), 0);
  };
  /** K-Stack on this PC (the agent) generated the code: the project's record is read again for the summary. */
  const agentRan = async (run: AgentRun | null) => {
    if (!run?.generated) return;
    const w = await workspaceClient.get(ws.projectId).catch(() => null);
    if (w) update(w);
    ready();
  };

  const open = async (target: "kstack" | "ide" | "folder") => {
    setBusy(target);
    setStatus(null);
    try {
      const r = await workspaceClient.open(ws.projectId, target);
      setStatus({ ok: r.ok, text: r.message || (r.ok ? "Opened." : "Could not open it.") });
      // opening K-Stack syncs the inputs (and generates when set up): show it
      if (target === "kstack") {
        const w = await workspaceClient.get(ws.projectId).catch(() => null);
        if (w) update(w);
      }
    } catch (e) {
      setStatus({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  };

  // hosted site: the paths shown are those of the engineer's PC, where the browser saves the project
  const pcRoot = ws.hosted ? ws.clientRoot ?? "" : "";
  const shown = (p: string) => {
    if (!pcRoot || !p.startsWith(ws.root)) return p;
    const tail = p.slice(ws.root.length);
    return pcRoot + (pcRoot.startsWith("/") ? tail : tail.replace(/\//g, "\\"));
  };
  const [saved, setSaved] = useState<{ ok: boolean; text: string } | null>(null);
  const [progress, setProgress] = useState("");
  const savePc = async () => {
    setBusy("save"); setSaved(null); setProgress("");
    try {
      const r = await saveProjectToPc(ws.projectId, pcRoot, (d, t) => setProgress(`${d} of ${t} files`));
      if (r) setSaved({ ok: true, text: `${r.written} files were saved in ${pcRoot || r.into} on this PC.`
        + (r.left.length ? ` ${r.left.join(", ")} was left as K-Stack keeps it.` : "") });
    } catch (e) {
      setSaved({ ok: false, text: errText(e) });
    } finally {
      setBusy(""); setProgress("");
    }
  };

  const generate = async () => {
    setBusy("generate");
    setStatus(null);
    try {
      const w = await workspaceClient.generateCode(ws.projectId);
      update(w);
      const g = w.lastGenerate;
      setStatus({ ok: !!g?.ok, text: g?.message ?? "Done." });
      if (g?.ok) ready();
    } catch (e) {
      setStatus({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  };

  return (
    <div className={`made ${compact ? "made--compact" : ""}`}>
      {!showSummary && (
        <p className="wiz__hint made__wait" role="note">
          Generate the code from K-Stack{ws.hosted ? " (K-Stack on this PC, below)" : ""}: the summary of the project (project folder, K-Stack project,
          pin mapping, workspace project and AI data) is shown here when it is done.
        </p>
      )}
      {showSummary && (
      <div className="made__summary" ref={summaryRef} aria-label="Project summary" role="region">
      <ul className="made__list">
        {ws.items.map((it) => (
          <li key={it.key} className={`made__item ${it.ok ? "" : "is-bad"}`}>
            <span className="made__mark" aria-hidden="true">{it.ok ? "✓" : "!"}</span>
            <div>
              <div className="made__title">{it.title}<span className="made__detail">{it.detail}</span></div>
              {it.path && <code className="made__path">{shown(it.path)}</code>}
            </div>
          </li>
        ))}
      </ul>
      {ws.notes.length > 0 && (
        <div className="wiz__note">
          <strong>To check in K-Stack</strong>
          <ul>{ws.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      <dl className="made__state">
        <dt>Input files</dt>
        <dd>
          {ws.dbcFiles.length} in K-Stack Input, kept up to date with your folders automatically
          {ws.lastSync && (
            <span className="wiz__hint">
              {" "}Last change {when(ws.lastSync.at)}: {[
                ws.lastSync.added.length ? `added ${ws.lastSync.added.join(", ")}` : "",
                ws.lastSync.changed.length ? `updated ${ws.lastSync.changed.join(", ")}` : "",
                ws.lastSync.removed.length ? `removed ${ws.lastSync.removed.join(", ")}` : "",
              ].filter(Boolean).join("; ")}.
            </span>
          )}
        </dd>
        <dt>Generated code</dt>
        <dd>
          {(ws.genFiles ?? 0) > 0 ? `${ws.genFiles} files in src/bsw` : "None yet"}
          {ws.lastGenerate && <span className="wiz__hint"> Last run {when(ws.lastGenerate.at)}: {ws.lastGenerate.message}</span>}
          {!ws.generateConfigured && (
            <span className="wiz__hint"> Press Generate in K-Stack. Automatic generation works on Windows.</span>
          )}
          {ws.automation === "ui" && !ws.lastGenerate && (
            <span className="wiz__hint"> Open in K-Stack presses Sync / Update and Generate for you.</span>
          )}
        </dd>
      </dl>
      </div>
      )}
      {ws.hosted && (
        <div className="wiz__note" role="group" aria-label="Save the project on this PC">
          <strong>Save the project on this PC</strong>
          <p className="wiz__hint">The project was prepared on the server. Save it into <code>{pcRoot}</code>: the browser asks for the
            folder once (choose the folder you typed on the first step) and writes the project into it. Save again after changes.
            {ws.kstackOnPc && <> K-Stack on this PC keeps its project in <code>02_KStack</code> there: a save leaves that folder as K-Stack has it.</>}</p>
          <div className="made__actions">
            {canSaveToFolder() && (
              <button className="btn btn--primary" disabled={busy !== ""} onClick={() => void savePc()}>
                {busy === "save" ? `Saving… ${progress}` : "Save to this PC"}
              </button>
            )}
            <a className="btn" href={zipUrl(ws.projectId)} download>Download as a zip</a>
          </div>
          {!canSaveToFolder() && <p className="wiz__hint">This browser cannot write into a folder. Chrome and Edge can; here the zip is the way.</p>}
          {saved && <p className={saved.ok ? "made__ok" : "wiz__error"} role="status">{saved.text}</p>}
        </div>
      )}
      {!ws.hosted && (
      <div className="made__actions">
        <button className="btn btn--primary" disabled={!ws.kpaPath || busy !== ""} onClick={() => void open("kstack")}>
          {busy === "kstack" ? (ws.generateConfigured ? "Updating and generating…" : "Updating inputs…") : "Open in K-Stack"}
        </button>
        {ws.generateConfigured && (
          <button className="btn" disabled={!ws.kpaPath || busy !== ""} onClick={() => void generate()}>
            {busy === "generate" ? "Generating…" : "Generate code"}
          </button>
        )}
        <button className="btn" disabled={!ws.ideProjectPath || busy !== ""} onClick={() => void open("ide")}>
          {busy === "ide" ? "Opening…" : ws.platformLabel ? `Open ${ws.platformLabel}` : "Open workspace folder"}
        </button>
        <button className="btn" disabled={busy !== ""} onClick={() => void open("folder")}>Open project folder</button>
      </div>
      )}
      {status && <p className={status.ok ? "made__ok" : "wiz__error"} role="status">{status.text}</p>}
      {!compact && <ConfigCheck projectId={ws.projectId} />}
      <KStackAgentPanel workspace={ws} onWorkspace={update} onRun={(r) => void agentRan(r)} />
      {(ws.lastGenerate?.steps ?? []).length > 0 && (
        <ol className="made__steps" aria-label="What was done in K-Stack">
          {(ws.lastGenerate?.steps ?? []).map((s, i) => (
            <li key={i} className={s.ok ? "" : "is-bad"}><strong>{s.name}</strong> {s.detail}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
