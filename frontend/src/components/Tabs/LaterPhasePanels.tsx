import { useEffect, useState, type ReactNode } from "react";
import type { Project } from "../../types/project";
import { phaseClient } from "../../api/phaseClient";
import { useProject } from "../../state/projectStore";
import { Gauge } from "../Gauge";
import { TestSpecView } from "../Wizard/TestSpecView";

// Compact panels for the later-phase tabs (Code, Build, Simulation, Testing,
// Safety, Security, Traceability, Reports). Each fetches its state and offers a
// generate/run action, staying consistent with the app's dark console look.

function useLoad<T>(fn: () => Promise<T>, dep: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fn().then(setData).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dep]);
  return { data, setData, error, setError };
}

function Head({ title, sub, action }: { title: string; sub: string; action: ReactNode }) {
  return (
    <div className="lp__head">
      <div>
        <h2 className="lp__title">{title}</h2>
        <p className="lp__sub">{sub}</p>
      </div>
      <div className="lp__actions">{action}</div>
    </div>
  );
}

// -------- Phase 13: Code --------
export function CodePanel({ project }: { project: Project }) {
  const { refreshProject } = useProject();
  const { data, setData, error, setError } = useLoad(() => phaseClient.getCode(project.id), project.id);
  const [busy, setBusy] = useState(false);
  const gen = async () => {
    setBusy(true); setError(null);
    try { setData(await phaseClient.genCode(project.id)); await refreshProject(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="lp">
      <Head title="Source code" sub={data ? `${data.files.length} file(s); user code preserved in ${data.preservedFiles}` : "Generate SWC skeletons with protected user regions."}
        action={<button className="btn btn--primary" onClick={gen} disabled={busy}>{busy ? "Generating…" : data ? "Regenerate" : "Generate code"}</button>} />
      {error && <p className="lp__error">{error}</p>}
      {data && !data.productionReady && <p className="lp__warn">⚠ Skeleton only — not production-certified.</p>}
      <ul className="lp__list">
        {data?.files.map((f: any) => (
          <li key={f.path} className="lp__row">
            <span className="mono">{f.path}</span>
            <span className="lp__tag">{f.kind}</span>
            {f.preserved && <span className="lp__ok">user code kept</span>}
            {f.requirementIds?.length > 0 && <span className="lp__dim">→ {f.requirementIds.join(", ")}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

// -------- Phase 16: Build --------
export function BuildPanel({ project }: { project: Project }) {
  const { refreshProject } = useProject();
  const { data, setData, error, setError } = useLoad(() => phaseClient.getBuild(project.id), project.id);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setError(null);
    try { setData(await phaseClient.runBuild(project.id)); await refreshProject(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="lp">
      <Head title="Build & static validation" sub={data ? `Status: ${data.status} · ${data.compiler || "no compiler"}` : "Compile (syntax) and run MISRA-style static checks."}
        action={<button className="btn btn--primary" onClick={run} disabled={busy}>{busy ? "Building…" : "Run build"}</button>} />
      {error && <p className="lp__error">{error}</p>}
      {data && (
        <>
          {data.status === "skipped" && <p className="lp__dim">No host compiler found — static analysis only.</p>}
          <h3 className="lp__h3">Static findings ({data.staticAnalysis.length})</h3>
          <ul className="lp__list">
            {data.staticAnalysis.map((d: any, i: number) => (
              <li key={i} className="lp__row"><span className="mono">{d.file}:{d.line}</span><span className="lp__warn">{d.message}</span></li>
            ))}
            {data.staticAnalysis.length === 0 && <li className="lp__dim">No static findings.</li>}
          </ul>
          {data.diagnostics.length > 0 && (
            <>
              <h3 className="lp__h3">Compiler diagnostics</h3>
              <ul className="lp__list">
                {data.diagnostics.map((d: any, i: number) => (
                  <li key={i} className="lp__row"><span className="mono">{d.file}:{d.line}</span><span className={d.severity === "error" ? "lp__error" : "lp__warn"}>{d.message}</span></li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

// -------- Phase 15: Simulation --------
export function SimulationPanel({ project }: { project: Project }) {
  const { refreshProject } = useProject();
  const { data, setData, error, setError } = useLoad(() => phaseClient.getSim(project.id), project.id);
  const [busy, setBusy] = useState(false);
  const gen = async () => {
    setBusy(true); setError(null);
    try { setData(await phaseClient.genSim(project.id)); await refreshProject(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="lp">
      <Head title="Simulation (CANoe)" sub={data ? `${data.testCases.length} test cases · ${data.nodes.length} nodes` : "Generate a CANoe project package + test cases."}
        action={<button className="btn btn--primary" onClick={gen} disabled={busy}>{busy ? "Generating…" : "Generate simulation"}</button>} />
      {error && <p className="lp__error">{error}</p>}
      {data && !data.toolPresent && <p className="lp__dim">CANoe not installed — exportable package produced with setup instructions.</p>}
      <ul className="lp__list">
        {data?.testCases.slice(0, 30).map((c: any) => (
          <li key={c.id} className="lp__row"><span className="mono">{c.id}</span><span>{c.name}</span><span className="lp__dim">→ {c.requirementIds.join(", ")}</span></li>
        ))}
      </ul>
    </div>
  );
}

// -------- Phase 17: Testing --------
export function TestingPanel({ project }: { project: Project }) {
  const { refreshProject } = useProject();
  const { data, setData, error, setError } = useLoad(() => phaseClient.getTests(project.id), project.id);
  const [busy, setBusy] = useState(false);
  const gen = async () => {
    setBusy(true); setError(null);
    try { setData(await phaseClient.genTests(project.id)); await refreshProject(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const record = async (cid: string, status: string) => {
    try { setData(await phaseClient.recordTest(project.id, cid, status)); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const cov = data?.coverage;
  return (
    <div className="lp">
      <Head title="Testing & verification" sub={data ? `${data.cases.length} tests` : "Generate requirement-based tests and record results."}
        action={<button className="btn btn--primary" onClick={gen} disabled={busy}>{busy ? "Generating…" : data ? "Regenerate" : "Generate tests"}</button>} />
      {error && <p className="lp__error">{error}</p>}
      {cov && (
        <div className="cov">
          {["requirements", "swcs", "functions", "interfaces"].map((k) => (
            <div key={k} className="cov__card cov__card--gauge">
              <Gauge value={(cov as any)[k]} size={94} label={k} />
            </div>
          ))}
        </div>
      )}
      <ul className="lp__list">
        {data?.cases.map((c: any) => (
          <li key={c.id} className="lp__row">
            <span className="mono">{c.id}</span>
            <span className="lp__grow">{c.title}</span>
            <span className={`tstat tstat--${c.status}`}>{c.status.replace("_", " ")}</span>
            <button className="btn btn--sm" onClick={() => record(c.id, "pass")}>Pass</button>
            <button className="btn btn--sm" onClick={() => record(c.id, "fail")}>Fail</button>
          </li>
        ))}
      </ul>
      <h3 className="lp__title" style={{ marginTop: 24 }}>Test specification and automation scripts</h3>
      <p className="lp__sub">One specification per feature, from its requirements, the network databases and the HSIS pin mapping, with Python and CAPL scripts.</p>
      <TestSpecView source={{ kind: "project", projectId: project.id }} projectName={project.name} />
    </div>
  );
}

// -------- Phase 18: Safety / Security --------
export function GovernancePanel({ project, view }: { project: Project; view: "safety" | "security" }) {
  const { refreshProject } = useProject();
  const { data, setData, error, setError } = useLoad(() => phaseClient.getGov(project.id), project.id);
  const [busy, setBusy] = useState(false);
  const gen = async () => {
    setBusy(true); setError(null);
    try { setData(await phaseClient.genGov(project.id)); await refreshProject(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const isSafety = view === "safety";
  return (
    <div className="lp">
      <Head title={isSafety ? "Functional safety (ISO 26262)" : "Cybersecurity (ISO/SAE 21434)"}
        sub={data ? data.disclaimer : "Draft an assist-only governance starting point."}
        action={<button className="btn btn--primary" onClick={gen} disabled={busy}>{busy ? "Drafting…" : data ? "Regenerate" : "Draft governance"}</button>} />
      {error && <p className="lp__error">{error}</p>}
      {data && isSafety && (
        <div className="gov">
          <Field label="Item definition" value={data.safety.itemDefinition} />
          <Field label="ASIL" value={data.safety.asil} />
          <List label="Hazards" items={data.safety.hazards} />
          <List label="Safety mechanisms" items={data.safety.safetyMechanisms} />
          <List label="Safety goals" items={data.safety.safetyGoals.map((g: any) => `${g.id}: ${g.text} (${g.asil})`)} />
        </div>
      )}
      {data && !isSafety && (
        <div className="gov">
          <List label="Assets" items={data.security.assets} />
          <List label="Threats" items={data.security.threats.map((t: any) => `${t.id}: ${t.threat} (${t.asset})`)} />
          <List label="Attack surfaces" items={data.security.attackSurfaces} />
          <Field label="Secure boot" value={data.security.secureBoot ? "required" : "no"} />
          <Field label="Key management" value={data.security.keyManagement || "—"} />
        </div>
      )}
    </div>
  );
}

// -------- Phase 19: Traceability --------
export function TraceabilityPanel({ project }: { project: Project }) {
  const { data, error } = useLoad(() => phaseClient.getTrace(project.id), project.id);
  return (
    <div className="lp">
      <Head title="Traceability" sub={data ? `${data.links.length} requirement chains` : "Loading…"} action={null} />
      {error && <p className="lp__error">{error}</p>}
      <table className="trace">
        <thead><tr><th>Requirement</th><th>SWCs</th><th>Code</th><th>Tests</th><th>Status</th></tr></thead>
        <tbody>
          {data?.links.map((l: any) => (
            <tr key={l.requirementId}>
              <td className="mono">{l.requirementId}</td>
              <td>{l.swcs.join(", ") || "—"}</td>
              <td>{l.codeFiles.length}</td>
              <td>{l.testCases.join(", ") || "—"}</td>
              <td><span className={`tstat tstat--${l.testStatus}`}>{l.testStatus.replace("_", " ")}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// -------- Phase 23: Reports --------
export function ReportsPanel({ project }: { project: Project }) {
  const { data, error, setError } = useLoad(() => phaseClient.summary(project.id), project.id);
  return (
    <div className="lp">
      <Head title="Reports & delivery" sub="Project summary and the complete delivery package."
        action={<button className="btn btn--primary" onClick={() => phaseClient.downloadDelivery(project.id).catch((e) => setError(String(e)))}>Download delivery package</button>} />
      {error && <p className="lp__error">{error}</p>}
      <pre className="report">{data?.summary || "Loading summary…"}</pre>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return <div className="gov__field"><span className="gov__label">{label}</span><span>{value || "—"}</span></div>;
}
function List({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="gov__field">
      <span className="gov__label">{label}</span>
      <ul className="gov__list">{items.map((i, k) => <li key={k}>{i}</li>)}{items.length === 0 && <li className="lp__dim">none</li>}</ul>
    </div>
  );
}
