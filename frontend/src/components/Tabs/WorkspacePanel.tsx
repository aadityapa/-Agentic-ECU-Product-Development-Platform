import { useEffect, useRef, useState } from "react";
import type { Project } from "../../types/project";
import {
  workspaceClient,
  type PathCheck,
  type PortPinPlan,
  type ProjectSetupChoice,
  type ProjectWorkspace,
  type WorkspaceOptions,
} from "../../api/workspaceClient";
import { CreatedSummary } from "../Wizard/CreatedSummary";
import { ProjectSetupFields, defaultChoice, emptyChoice } from "../Wizard/ProjectSetupFields";

// Dashboard card for the project folder and the K-Stack hand-over: what was
// created, the DBC files loaded into K-Stack, and the pin mapping written
// into K-Stack's Port module. Projects without a folder can set one up here.

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Which node of the database this ECU is. It decides what is received and
 *  what is sent, so a wrong node gives wrong generated code. */
function NodeField({ file, node, nodes, disabled, onNode }: {
  file: string; node: string; nodes: string[]; disabled: boolean; onNode: (n: string) => void;
}) {
  const [value, setValue] = useState(node);
  useEffect(() => setValue(node), [node]);
  const commit = () => { if (value.trim() !== node) onNode(value.trim()); };
  const listId = `nodes-${file.replace(/\W+/g, "-")}`;
  return (
    <>
      <input
        className="wiz__input dbc__node"
        aria-label={`This ECU's node in ${file}`}
        placeholder="ECU node"
        title="Which node of this database is this ECU? It decides what is received and what is sent."
        list={listId}
        value={value}
        disabled={disabled}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
      />
      <datalist id={listId}>{nodes.map((n) => <option key={n} value={n} />)}</datalist>
    </>
  );
}

/** What the app read from the S32 Design Studio installation. The same text
 *  is given to the AI with requests about code, builds and projects. */
function IdeKnowledge() {
  const [info, setInfo] = useState<{ scanned: boolean; summary: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    workspaceClient.ideKnowledge().then((k) => { if (alive) setInfo(k); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  if (!info) return null;
  const scan = async () => {
    setBusy(true);
    setError("");
    try { setInfo(await workspaceClient.ideScan()); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  return (
    <details className="wsp__ide">
      <summary>
        What the app knows about S32 Design Studio
        <span className="wiz__hint"> {info.scanned ? "Read from your installation. The AI gets this with code and build requests." : "Not read yet."}</span>
      </summary>
      {info.summary && <pre className="wsp__idetext">{info.summary}</pre>}
      <button className="btn btn--sm" disabled={busy} onClick={() => void scan()}>
        {busy ? "Reading the installation…" : info.scanned ? "Read again" : "Read S32 Design Studio now"}
      </button>
      {error && <p className="an__error" role="alert">{error}</p>}
    </details>
  );
}

export function WorkspacePanel({ project }: { project: Project }) {
  const [ws, setWs] = useState<ProjectWorkspace | null>(null);
  const [plan, setPlan] = useState<PortPinPlan[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [options, setOptions] = useState<WorkspaceOptions | null>(null);
  const [choice, setChoice] = useState<ProjectSetupChoice>(emptyChoice);
  const [check, setCheck] = useState<PathCheck | null>(null);
  const [showUnused, setShowUnused] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([workspaceClient.get(project.id), workspaceClient.pinmap(project.id)])
      .then(([w, p]) => {
        if (!alive) return;
        setWs(w); setPlan(p); setLoaded(true);
        // pick up files changed on disk since the last visit
        if (w?.root) workspaceClient.sync(project.id).then((s) => { if (alive) setWs(s); }).catch(() => undefined);
      })
      .catch(() => { if (alive) setLoaded(false); }); // older backend: hide the card
    // the backend watches the folders; refresh the card now and then to show it
    const t = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      workspaceClient.get(project.id).then((w) => { if (alive && w) setWs(w); }).catch(() => undefined);
    }, 10000);
    return () => { alive = false; window.clearInterval(t); };
  }, [project]);

  useEffect(() => {
    if (!loaded || ws?.root) return;
    let alive = true;
    workspaceClient.options().then((o) => { if (alive) { setOptions(o); setChoice((c) => defaultChoice(o, c)); } }).catch(() => undefined);
    return () => { alive = false; };
  }, [loaded, ws?.root]);

  const run = async (fn: () => Promise<ProjectWorkspace>) => {
    setBusy(true);
    setError(null);
    try {
      setWs(await fn());
      setPlan(await workspaceClient.pinmap(project.id));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!loaded) return null;

  if (!ws?.root) {
    return (
      <section className="hw" data-testid="workspace">
        <div className="hw__head"><h3 className="hw__title">Project folder and K-Stack</h3></div>
        <div className="wsp__setup">
          <p className="hw__sub">This project has no folder yet. Choose where it is stored and which tools it uses. The K-Stack project and the workspace project are created there.</p>
          <ProjectSetupFields name={project.name} choice={choice} onChoice={setChoice} options={options} onCheck={setCheck} />
          {error && <p className="an__error" role="alert">{error}</p>}
          <button className="btn btn--primary" disabled={busy || !check?.ok} onClick={() => void run(() => workspaceClient.create(project.id, choice))}>
            {busy ? "Creating…" : "Create project folder"}
          </button>
        </div>
      </section>
    );
  }

  const rows = plan.filter((r) => showUnused || r.used);
  const kindOf = (d: { kind?: string }) => d.kind ?? "dbc";
  const hasChannel = (d: { kind?: string }) => kindOf(d) === "dbc" || kindOf(d) === "ldf";
  const channelsFor = (kind: string) => {
    const n = Math.max(ws.dbcFiles.filter((d) => kindOf(d) === kind).length + 1, 2);
    return Array.from({ length: n }, (_, i) => `${kind === "ldf" ? "LIN" : "CAN"}${i}`);
  };
  return (
    <section className="hw" data-testid="workspace">
      <div className="hw__head wsp__head">
        <div>
          <h3 className="hw__title">Project folder and K-Stack</h3>
          <p className="hw__sub">{ws.device.vendor} {ws.device.part}{ws.device.package ? `, ${ws.device.package}` : ""}</p>
        </div>
        <div className="wsp__tools">
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              setChoice({ ...emptyChoice, kstackExe: ws.kstackExe, platformId: ws.platformId, platformExe: ws.platformExe });
              setToolsOpen(!toolsOpen);
              if (!options) workspaceClient.options().then(setOptions).catch(() => undefined);
            }}
          >
            Change tools
          </button>
          <button className="btn" disabled={busy} onClick={() => void run(() => workspaceClient.generate(project.id))}>
            {busy ? "Updating…" : "Update K-Stack project"}
          </button>
        </div>
      </div>
      {toolsOpen && (
        <div className="wsp__setup wsp__toolsbox">
          <ProjectSetupFields name={project.name} choice={choice} onChoice={setChoice} options={options} vendor={ws.device.vendor} section="tools" />
          <button
            className="btn btn--primary btn--sm"
            disabled={busy}
            onClick={() => void run(() => workspaceClient.setTools(project.id, choice)).then(() => setToolsOpen(false))}
          >
            Save tools
          </button>
        </div>
      )}
      <div className="wsp__body">
      {error && <p className="an__error" role="alert">{error}</p>}
      <CreatedSummary workspace={ws} compact onWorkspace={setWs} />

      <h4 className="wsp__sub">
        Input files in K-Stack
        <span className="wiz__hint">Every file is copied to the K-Stack Input folder</span>
      </h4>
      {ws.dbcFiles.length > 0 && (
        <ul className="dbc__list" aria-label="Files in K-Stack">
          {ws.dbcFiles.map((d) => (
            <li key={d.name} className={`dbc__row ${hasChannel(d) || kindOf(d) === "cdd" ? "" : "dbc__row--plain"}`}>
              <span className="dbc__name"><span className="dbc__kind">{(d.name.split(".").pop() ?? kindOf(d)).toUpperCase()}</span>{d.name}</span>
              <span className="wiz__hint">
                {kindOf(d) === "other"
                  ? "Copied to the Input folder"
                  : kindOf(d) === "cdd"
                  ? `${d.services ?? 0} diagnostic services${d.node ? `, ECU ${d.node}` : ""}`
                  : `${d.messages} ${kindOf(d) === "ldf" ? "frames" : "messages"}, ${d.signals} signals${d.node ? `, node ${d.node}` : ""}${d.bitrate ? `, ${d.bitrate}` : ""}`}
              </span>
              {hasChannel(d) && (
                <NodeField
                  file={d.name}
                  node={d.node}
                  nodes={d.nodes}
                  disabled={busy}
                  onNode={(n) => void run(() => workspaceClient.updateDbc(project.id, d.name, { node: n }))}
                />
              )}
              {hasChannel(d) && (
                <select
                  className="wiz__input dbc__ch"
                  aria-label={`${kindOf(d) === "ldf" ? "LIN" : "CAN"} channel for ${d.name}`}
                  value={d.channel}
                  disabled={busy}
                  onChange={(e) => void run(() => workspaceClient.updateDbc(project.id, d.name, { channel: e.target.value }))}
                >
                  {channelsFor(kindOf(d)).map((c) => <option key={c}>{c}</option>)}
                </select>
              )}
              {kindOf(d) === "cdd" && (
                <select
                  className="wiz__input dbc__ch"
                  aria-label={`CAN bus for ${d.name}`}
                  value={d.channel}
                  disabled={busy}
                  onChange={(e) => void run(() => workspaceClient.updateDbc(project.id, d.name, { channel: e.target.value || "none" }))}
                >
                  {Array.from(new Set([...channelsFor("dbc"), ...(d.channel ? [d.channel] : [])])).map((c) => <option key={c} value={c}>For {c}</option>)}
                  <option value="">Not tied to a bus</option>
                </select>
              )}
              <button className="wiz__fn-x" aria-label={`Remove ${d.name}`} disabled={busy} onClick={() => void run(() => workspaceClient.removeDbc(project.id, d.name))}>×</button>
            </li>
          ))}
        </ul>
      )}
      <div className="wsp__tools" style={{ marginTop: ws.dbcFiles.length ? 10 : 0 }}>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          aria-label="Add files to K-Stack"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (fileInput.current) fileInput.current.value = "";
            if (!files.length) return;
            void run(async () => {
              let out = ws;
              for (const f of files) out = await workspaceClient.addDbc(project.id, f);
              return out;
            });
          }}
        />
        <button className="btn btn--sm" disabled={busy} onClick={() => fileInput.current?.click()}>
          Add files (DBC, KDBC, LDF, CDD, KDD or any other)
        </button>
      </div>

      {ws.platformId === "s32ds" && <IdeKnowledge />}

      <h4 className="wsp__sub">
        Pin mapping in K-Stack
        <span className="wiz__hint">
          {ws.pinsConfigured} of {ws.pinsTotal} MCU pins configured in the Port module
          {ws.pinsToCheck ? `, ${ws.pinsToCheck} to check` : ""}
        </span>
        <label className="wiz__check" style={{ marginLeft: "auto", fontWeight: 400 }}>
          <input type="checkbox" checked={showUnused} onChange={(e) => setShowUnused(e.target.checked)} />
          <span>Show unused pins</span>
        </label>
      </h4>
      <div className="wsp__tablewrap">
        <table className="wsp__table">
          <thead>
            <tr><th>MCU pin</th><th>Pad</th><th>Board signal</th><th>Your signal</th><th>Connector</th><th>Direction</th><th>Mode</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.mcuPin}-${r.signal}`} className={r.used ? "" : "is-unused"}>
                <td><code>{r.mcuPin}</code></td>
                <td><code>{r.pad}</code></td>
                <td>{r.signal}</td>
                <td>
                  {r.label || (r.role === "system" ? <span className="wiz__hint">Board function</span> : "")}
                  {r.deviation && <div className="wsp__dev" title={r.deviation}>Differs from the HSIS: {r.deviation}</div>}
                </td>
                <td>{r.connector}</td>
                <td><span className={`wsp__dir ${r.direction === "OUT" ? "wsp__dir--out" : ""}`}>{r.direction === "OUT" ? "Out" : "In"}</span></td>
                <td>
                  <code>{r.mode}</code>
                  {!r.modeKnown && <span className="wsp__check" title="Taken from the HSIS. K-Stack's own pad list does not offer this function, so confirm it there."> confirm in K-Stack</span>}
                  {!r.used && <span className="wiz__hint"> not used</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </div>
    </section>
  );
}
