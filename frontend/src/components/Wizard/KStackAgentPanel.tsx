import { useRef, useState } from "react";
import { type AgentHello, type AgentRun, KStackAgent, buildInKStack } from "../../api/kstackAgent";
import type { ProjectWorkspace } from "../../api/workspaceClient";

// K-Stack on the PC the engineer sits at, through the KStack Local Agent. Unlike "Open in K-Stack",
// which starts K-Stack on the computer AI Studio runs on, this always uses the K-Stack (and the
// licence) of this PC, also when AI Studio is opened from the team server.

type State = "idle" | "looking" | "missing" | "found" | "pairing" | "running" | "done";

export function KStackAgentPanel({ workspace: ws, agent }: { workspace: ProjectWorkspace; agent?: KStackAgent }) {
  const k = useRef(agent ?? new KStackAgent()).current;
  const [state, setState] = useState<State>("idle");
  const [hello, setHello] = useState<AgentHello | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [run, setRun] = useState<AgentRun | null>(null);

  const look = async () => {
    setState("looking"); setError("");
    const h = await k.detect();
    setHello(h);
    setState(h ? "found" : "missing");
  };
  const pair = async () => {
    setState("pairing"); setError(""); setCode("");
    try { await k.pair(setCode); setHello(await k.detect()); setState("found"); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setState("found"); }
  };
  const build = async () => {
    setState("running"); setError(""); setRun(null);
    try { setRun(await buildInKStack(k, ws, setRun)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setState("done");
  };
  const zip = async () => {
    if (!run?.project) return;
    try {
      const blob = await k.get<Blob>(`/api/projects/${run.project.id}/generated.zip`);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = `${ws.projectName}_generated.zip`; a.click();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const ready = !!hello && hello.paired && hello.licensed;
  const errors = (run?.validation?.findings ?? []).filter((f) => f.severity.toLowerCase().startsWith("err"));
  return (
    <section className="ksa" aria-label="K-Stack on this PC">
      <h4>K-Stack on this PC</h4>
      <p className="wiz__hint">
        Uses the K-Stack installed on the PC you are sitting at, with its licence, through the KStack Local Agent. The project is created and
        configured there from this setup (device, BSW modules, pins and peripheral settings, networks with their databases and node, diagnostics), then validated and generated.
      </p>
      {state === "idle" && <button type="button" className="btn" onClick={() => void look()}>Connect to K-Stack on this PC</button>}
      {state === "looking" && <p role="status">Looking for K-Stack on this PC…</p>}
      {state === "missing" && (
        <div role="status" className="ksa__box">
          <p><strong>K-Stack did not answer on this PC.</strong> One of these is the reason:</p>
          <ul>
            <li>The KStack Local Agent is not running. <button type="button" className="wiz__linkbtn" onClick={() => k.launch()}>Start it</button> (it must have been registered once with <code>KStack.Agent.exe -register</code>).</li>
            <li>K-Stack with the agent is not installed on this PC.</li>
            <li>The browser was not allowed to reach this PC: allow "local network access" for this site in the site settings.</li>
            <li>The agent answers only <code>https://aistudio.karnexgroup.com</code>. This page is <code>{typeof window === "undefined" ? "" : window.location.origin}</code>
              {typeof window !== "undefined" && window.location.origin !== "https://aistudio.karnexgroup.com"
                ? <>: run <code>tools\allow-this-studio.bat</code> from the AI Studio folder once on this PC (it adds this address to the agent's allowed list), then restart the agent.</>
                : "."}</li>
          </ul>
          <button type="button" className="btn btn--sm" onClick={() => void look()}>Try again</button>
        </div>
      )}
      {hello && state !== "missing" && state !== "idle" && state !== "looking" && (
        <p role="status" className="ksa__who">
          K-Stack {hello.version} found.{" "}
          {!hello.paired ? "This page is not paired with it yet." : !hello.licensed ? `No valid licence on this PC: ${hello.license?.message || hello.license?.headline || "activate it in the K-Stack app"}.` : "Paired and licensed."}
        </p>
      )}
      {hello && !hello.paired && state === "found" && <button type="button" className="btn" onClick={() => void pair()}>Pair with K-Stack</button>}
      {state === "pairing" && (
        <p role="status" className="ksa__code">
          {code ? <>Confirm the code <strong>{code}</strong> in the dialog on your PC.</> : "Asking K-Stack for a pairing code…"}
        </p>
      )}
      {ready && (state === "found" || state === "done") && (
        <button type="button" className="btn btn--primary" onClick={() => void build()}>
          {run ? "Configure and generate again" : "Create, configure and generate in K-Stack"}
        </button>
      )}
      {state === "running" && <p role="status">Working in K-Stack on this PC…</p>}
      {run && run.steps.length > 0 && (
        <ol className="made__steps" aria-label="What was done in K-Stack on this PC">
          {run.steps.map((s, i) => <li key={i} className={s.ok ? "" : "is-bad"}><strong>{s.name}</strong> {s.detail}</li>)}
        </ol>
      )}
      {errors.length > 0 && (
        <details className="ksa__findings" open>
          <summary>{errors.length} error{errors.length === 1 ? "" : "s"} K-Stack reports: check these in the configuration</summary>
          <ul>{errors.slice(0, 40).map((f, i) => <li key={i}><strong>{f.module}</strong> {f.path}{f.field ? ` / ${f.field}` : ""}: {f.message}</li>)}</ul>
        </details>
      )}
      {state === "done" && run?.project && (
        <div className="made__actions">
          {run.generated && <button type="button" className="btn" onClick={() => void zip()}>Download the generated code (zip)</button>}
          <button type="button" className="btn" onClick={() => void k.post(`/api/projects/${run.project!.id}/open-folder`, { what: "gen" }).catch((e) => setError(String(e.message ?? e)))}>Open the generated folder on this PC</button>
          <button type="button" className="btn" onClick={() => void k.post(`/api/projects/${run.project!.id}/open-folder`, { what: "workspace" }).catch((e) => setError(String(e.message ?? e)))}>Open the K-Stack project folder</button>
        </div>
      )}
      {state === "done" && run?.project && <p className="wiz__hint">The project is a normal K-Stack project: open {run.project.file} in the K-Stack app to check every setting. What K-Stack refused or still reports is listed above.</p>}
      {error && <p className="wiz__error" role="alert">{error}</p>}
    </section>
  );
}
