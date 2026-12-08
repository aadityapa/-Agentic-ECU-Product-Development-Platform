import { useCallback, useEffect, useState } from "react";
import type { Project } from "../../types/project";
import {
  bitrateText, testEnvClient,
  type CreateResult, type HilRow, type TestEnvSettings, type TestEnvView,
} from "../../api/testEnvClient";
import { VbsCard, VbsReportView, useVbs } from "./VbsPanel";
import "./testEnv.css";

// Test Environment & HIL: the test bench for this ECU in VEH-SIM or Vector CANoe, in five steps
// (tool, ECUs on the bench, project, channels, HIL), as in the approved mock-up (dark studio style).

const STEPS = ["Tool", "ECUs on the bench", "Create project", "Channels", "HIL"];

const STATUS_TEXT: Record<string, string> = {
  ok: "Supported", old: "Older than supported", new: "Newer than supported", missing: "Not installed", unknown: "Unknown",
};
const STATUS_CLS: Record<string, string> = { ok: "tenv__pill--ok", old: "tenv__pill--err", new: "tenv__pill--warn", missing: "tenv__pill--err", unknown: "tenv__pill--warn" };
const LIC_TEXT: Record<string, string> = { licensed: "Licensed", evaluation: "Evaluation", "not-licensed": "Not licensed", unknown: "Not known" };
const FILE_CLS: Record<string, string> = { new: "tenv__pill--ok", changed: "tenv__pill--info", kept: "tenv__pill--warn", stale: "tenv__pill--warn", same: "", user: "" };
const HIL_CLS: Record<string, string> = { mapped: "tenv__pill--ok", unmapped: "", "no channel": "tenv__pill--err", conflict: "tenv__pill--err", incompatible: "tenv__pill--err" };

function range(r: HilRow): string {
  if (r.min == null && r.max == null) return "";
  return `${r.min ?? ""} .. ${r.max ?? ""} ${r.unit}`.trim();
}

export function TestEnvPage({ project }: { project: Project }) {
  const id = project.id;
  const [view, setView] = useState<TestEnvView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [plan, setPlan] = useState<CreateResult | null>(null);
  const [notice, setNotice] = useState<string[] | null>(null);
  const vbsState = useVbs(id, view, setView);

  const load = useCallback(async () => {
    try {
      setView(await testEnvClient.view(id));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  const act = async <T,>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(name);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy("");
    }
  };

  const save = (s: TestEnvSettings) => act("settings", async () => { setView(await testEnvClient.settings(id, s)); setPlan(null); });

  if (!view) {
    return (
      <div className="tenv" data-testid="test-env">
        <div className="tenv__main"><h1 className="tenv__title">Test Environment &amp; HIL</h1>
          {error ? <div className="tenv__error" role="alert">{error}</div> : <p className="tenv__dim">Loading…</p>}</div>
      </div>
    );
  }

  const tool = view.tool;
  const locked = view.locked;
  const hil = view.hil;
  const mapping = hil.mapping;
  const stepState = (i: number): string => {
    if (i > 0 && locked) return "locked";
    if (i === 0) return tool?.status === "ok" ? "done" : "todo";
    if (i === 1) return view.ecus.length ? "done" : "todo";
    if (i === 2) return view.project.exists ? "done" : "todo";
    if (i === 3) return view.channels.channels.length && !view.channels.noPort.length ? "done" : "todo";
    return hil.available === false || (mapping && mapping.mapped === mapping.total && mapping.total > 0) ? "done" : "todo";
  };
  const lockNote = locked ? <p className="tenv__locked">Locked: {view.lockReasons.join(" ")}</p> : null;

  return (
    <div className="tenv" data-testid="test-env">
      <div className="tenv__main">
        <div className="tenv__head">
          <div>
            <h1 className="tenv__title">Test Environment &amp; HIL</h1>
            <p className="tenv__sub">The test bench for this ECU: simulated ECUs, panels, logging, tests and the HIL wiring.</p>
          </div>
          <div className="tenv__actions">
            <a className="tenv__btn" href={testEnvClient.downloadUrl(id)} aria-disabled={!view.project.exists}
               onClick={(e) => { if (!view.project.exists) e.preventDefault(); }}>Download 05_TestEnv</a>
          </div>
        </div>

        <ol className="tenv__steps" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s} className={`tenv__step tenv__step--${stepState(i)}`} data-testid={`step-${i + 1}`} data-state={stepState(i)}>
              <span className="tenv__stepno">{stepState(i) === "done" ? "✓" : i + 1}</span>{s}
            </li>
          ))}
        </ol>

        {error && <div className="tenv__error" role="alert">{error}</div>}
        {view.hosted && <div className="tenv__banner">The hosted site cannot see your PC: VEH-SIM (Karnex VBS) is reached through the Karnex Bench Bridge on the bench PC; CANoe needs AI Studio running on the PC.</div>}
        {notice && <div className="tenv__notice"><ul>{notice.map((n) => <li key={n}>{n}</li>)}</ul></div>}

        {/* ---------------------------------------------------------- 1 Tool */}
        <section className="tenv__card" aria-labelledby="tenv-s1">
          <div className="tenv__cardhead">
            <h2 className="tenv__h2" id="tenv-s1">1 · Tool</h2>
            <button className="tenv__btn tenv__btn--sm" disabled={!!busy}
                    onClick={() => act("scan", async () => { await testEnvClient.scan(); await load(); })}>
              {busy === "scan" ? "Checking…" : "Check again"}
            </button>
          </div>
          <div className="tenv__pad">
            <label className="tenv__lbl">Test tool
              <select className="tenv__input" aria-label="Test tool" value={view.settings.tool} disabled={!!busy}
                      onChange={(e) => void save({ tool: e.target.value })}>
                {view.tools.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>
            {tool && (
              <table className="tenv__table tenv__table--kv"><tbody>
                <tr><th>Installed</th><td>{tool.found ? `${tool.version || "version not read"}${tool.automationVersion && tool.automationVersion !== tool.version ? ` (automation ${tool.automationVersion})` : ""}` : "No"}{tool.path && <span className="tenv__mono tenv__dim"> · {tool.path}</span>}</td></tr>
                <tr><th>Supported</th><td>{tool.rangeText} <span className={`tenv__pill ${STATUS_CLS[tool.status]}`}>{STATUS_TEXT[tool.status]}</span></td></tr>
                <tr><th>Licence</th><td>{LIC_TEXT[tool.license?.state ?? "unknown"]}{tool.license?.text ? <span className="tenv__dim"> · {tool.license.text}</span> : null}</td></tr>
                <tr><th>Bus interface</th><td>{tool.driver ? `${tool.driver.label}: ${tool.driver.found ? "installed" : "not found"}` : tool.vbs ? (tool.vbs.reachable ? `VBS answered (${tool.vbs.via}): ${tool.interfaces.length} interface${tool.interfaces.length === 1 ? "" : "s"}` : "VBS not reachable") : "—"}</td></tr>
              </tbody></table>
            )}
            {lockNote}
          </div>
        </section>

        {view.settings.tool === "vehsim" && view.vbs && <VbsCard view={view} vbsState={vbsState} />}

        {/* ---------------------------------------------------------- 2 ECUs */}
        <section className={`tenv__card ${locked ? "tenv__card--locked" : ""}`} aria-labelledby="tenv-s2">
          <div className="tenv__cardhead">
            <h2 className="tenv__h2" id="tenv-s2">2 · ECUs on the bench</h2>
            <span className="tenv__dim">{view.counts.ecus} ECUs · {view.counts.simulated} simulated · {view.counts.real} real</span>
          </div>
          <div className="tenv__scroll">
            <table className="tenv__table">
              <thead><tr><th>ECU</th><th>Bus</th><th>Messages sent</th><th>Database</th><th>On the bench</th></tr></thead>
              <tbody>
                {view.ecus.map((e) => (
                  <tr key={e.key}>
                    <td>{e.name}{e.dut && <span className="tenv__pill tenv__pill--info"> ECU under test</span>}</td>
                    <td>{e.channel} <span className="tenv__dim">{e.kind}</span></td>
                    <td>{e.sends}</td>
                    <td className="tenv__dim">{e.databases.join(", ")}</td>
                    <td>
                      {e.dut ? <span className="tenv__pill tenv__pill--ok">Real</span> : (
                        <div className="tenv__seg" role="group" aria-label={`${e.name} on the bench`}>
                          {(["real", "simulate"] as const).map((r) => (
                            <button key={r} className="tenv__segbtn" aria-pressed={e.role === r} disabled={locked || !!busy}
                                    onClick={() => void save({ roles: { [e.key]: r } })}>{r === "real" ? "Real" : "Simulate"}</button>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {!view.ecus.length && <tr><td colSpan={5} className="tenv__dim">No DBC or LDF in the project yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>

        {/* ---------------------------------------------------------- 3 Project */}
        <section className={`tenv__card ${locked ? "tenv__card--locked" : ""}`} aria-labelledby="tenv-s3">
          <div className="tenv__cardhead">
            <h2 className="tenv__h2" id="tenv-s3">3 · Create project in {tool?.label ?? "the tool"}</h2>
            <div className="tenv__actions">
              <button className="tenv__btn tenv__btn--sm" disabled={locked || !!busy || view.project.blockers.length > 0}
                      onClick={() => act("preview", async () => setPlan(await testEnvClient.create(id, true)))}>Show changes</button>
              <button className="tenv__btn tenv__btn--go" disabled={locked || !!busy || view.project.blockers.length > 0}
                      onClick={() => act("create", async () => {
                        const r = await testEnvClient.create(id);
                        setPlan(r);
                        setNotice(r.steps ?? null);
                        if (r.view) setView(r.view);
                      })}>{view.project.exists ? "Update project" : "Create project"}</button>
              {view.settings.tool === "vehsim" && view.vbs && (
                <button className="tenv__btn tenv__btn--go" disabled={locked || !!busy || !!vbsState.busy || view.project.blockers.length > 0 || !vbsState.ready}
                        title={vbsState.ready ? "" : "VBS is not reachable: see the Karnex VBS card"}
                        onClick={() => void vbsState.createInVbs().then((r) => { if (r && "files" in r && r.files && "summary" in r.files) setPlan({ preview: false, folder: view.project.folder, files: r.files.files ?? [], summary: r.files.summary ?? {} }); })}>
                  {vbsState.busy === "vbs-create" ? "Working in VBS…" : view.vbs.project ? "Update in VBS" : "Create in VBS"}
                </button>
              )}
              {view.settings.tool === "canoe" && (
                <button className="tenv__btn tenv__btn--sm" disabled={locked || !!busy || !view.project.exists || view.hosted}
                        onClick={() => act("cfg", async () => setNotice([(await testEnvClient.buildCfg(id)).message]))}>
                  Build CANoe configuration
                </button>
              )}
            </div>
          </div>
          <div className="tenv__pad">
            <p className="tenv__small">Folder: <span className="tenv__mono">{view.project.folder || "05_TestEnv (after the project folder is created)"}</span>
              {view.project.exists && <> · {view.project.files} files · {view.project.at}</>}</p>
            <p className="tenv__small">Simulated nodes with the database cycle times and start values, a panel per simulated ECU
              (sliders, switches, dropdowns, stop sending), a bench dashboard, logging and plots of the ECU under test, and the
              test specification's Python tests. Files you edit and anything under <span className="tenv__mono">User/</span> are never overwritten.</p>
            {view.project.blockers.map((b) => <p key={b} className="tenv__warn">{b}</p>)}
            {view.settings.tool === "vehsim" && view.vbs && (
              <div data-testid="vbs-step3">
                {view.vbs.project && <p className="tenv__small">VBS project: <span className="tenv__mono">{view.vbs.project}</span></p>}
                <VbsReportView report={view.vbs.report} />
                {view.vbs.kept.length > 0 && <p className="tenv__small">Kept as changed in VBS: {view.vbs.kept.join("; ")}</p>}
                {view.vbs.yours.length > 0 && <p className="tenv__small tenv__dim">Yours in VBS, left as is: {view.vbs.yours.join(", ")}</p>}
                {view.vbs.notes.map((n) => <p key={n} className="tenv__small tenv__warn">{n}</p>)}
                {view.vbs.failed.map((f, i) => (
                  <p key={i} className="tenv__small tenv__warn">{f.tool}{f.why ? ` (${f.why})` : ""}: {f.code && <span className="tenv__mono">{f.code} </span>}{f.message}{f.hint ? ` — ${f.hint}` : ""}</p>
                ))}
              </div>
            )}
            {plan && (
              <div className="tenv__plan">
                <p className="tenv__small">{plan.preview ? "Would change:" : "Written:"} {Object.entries(plan.summary).map(([k, n]) => `${n} ${k}`).join(" · ")}</p>
                <ul className="tenv__files">
                  {plan.files.filter((f) => f.status !== "same").map((f) => (
                    <li key={f.path}><span className={`tenv__pill ${FILE_CLS[f.status]}`}>{f.status}</span> <span className="tenv__mono">{f.path}</span>
                      {f.why && <span className="tenv__dim"> · {f.why}</span>}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>

        {/* ---------------------------------------------------------- 4 Channels */}
        <section className={`tenv__card ${locked ? "tenv__card--locked" : ""}`} aria-labelledby="tenv-s4">
          <div className="tenv__cardhead">
            <h2 className="tenv__h2" id="tenv-s4">4 · Channels</h2>
            {view.settings.tool === "vehsim" && view.vbs && (
              <button className="tenv__btn tenv__btn--sm" disabled={locked || !!busy || !!vbsState.busy || !view.vbs.project || !vbsState.ready}
                      onClick={() => void vbsState.mapHardware()}>{vbsState.busy === "vbs-map" ? "Mapping…" : "Map hardware in VBS"}</button>
            )}
            <label className="tenv__lbl tenv__lbl--row">Bus interface
              <select className="tenv__input" aria-label="Bus interface" value={view.channels.interface} disabled={locked || !!busy}
                      onChange={(e) => void save({ interface: e.target.value })}>
                {view.channels.interfaces.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
              </select>
            </label>
          </div>
          <div className="tenv__scroll">
            <table className="tenv__table">
              <thead><tr><th>Channel</th><th>Bus</th><th>Bit rate</th><th>Database</th><th>ECUs</th><th>Port</th></tr></thead>
              <tbody>
                {view.channels.channels.map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}</td><td>{c.kind}</td>
                    <td>{bitrateText(c.bitrate)}{c.dataBitrate ? ` / ${bitrateText(c.dataBitrate)}` : ""}</td>
                    <td className="tenv__dim">{c.databases.join(", ")}</td>
                    <td className="tenv__dim">{c.ecus.join(", ")}</td>
                    <td>
                      <select className="tenv__input tenv__input--sm" aria-label={`Port for ${c.name}`} value={c.how === "manual" ? c.port : ""}
                              disabled={locked || !!busy} onChange={(e) => void save({ ports: { [c.name]: e.target.value } })}>
                        <option value="">{c.port && c.how === "auto" ? `Auto (${c.port})` : "Auto"}</option>
                        {c.options.map((p) => <option key={p} value={p}>{p}</option>)}
                      </select>
                      {!c.port && <span className="tenv__pill tenv__pill--err"> No free port</span>}
                      {c.note && c.port && <div className="tenv__small tenv__warn">{c.note}</div>}
                    </td>
                  </tr>
                ))}
                {!view.channels.channels.length && <tr><td colSpan={6} className="tenv__dim">No bus yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>

        {/* ---------------------------------------------------------- 5 HIL */}
        <section className={`tenv__card ${locked ? "tenv__card--locked" : ""}`} aria-labelledby="tenv-s5">
          <div className="tenv__cardhead">
            <h2 className="tenv__h2" id="tenv-s5">5 · HIL available?</h2>
            <div className="tenv__seg" role="group" aria-label="HIL available">
              <button className="tenv__segbtn" aria-pressed={hil.available === true} disabled={locked || !!busy} onClick={() => void save({ hil: true })}>Yes</button>
              <button className="tenv__segbtn" aria-pressed={hil.available === false} disabled={locked || !!busy} onClick={() => void save({ hil: false })}>No</button>
            </div>
          </div>
          <div className="tenv__pad">
            {hil.available === false && <p className="tenv__small" data-testid="hil-none">{hil.note}</p>}
            {hil.available === true && (
              <>
                <label className="tenv__lbl tenv__lbl--row">HIL system
                  <select className="tenv__input" aria-label="HIL system" value={view.settings.hilSystem} disabled={locked || !!busy}
                          onChange={(e) => void save({ hilSystem: e.target.value })}>
                    <option value="">Choose…</option>
                    {hil.systems.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                </label>
                {!mapping && hil.note && <p className="tenv__small">{hil.note}</p>}
              </>
            )}
          </div>
          {hil.available === true && mapping && (
            <div data-testid="hil-mapping">
              <div className="tenv__cardhead tenv__cardhead--sub">
                <h3 className="tenv__h3">Hardware signal mapping <span className="tenv__dim">· {mapping.mapped} of {mapping.total} mapped</span></h3>
                <div className="tenv__actions">
                  <button className="tenv__btn tenv__btn--sm" disabled={locked || !!busy}
                          onClick={() => act("automap", async () => { const h = await testEnvClient.automap(id); setView((v) => (v ? { ...v, hil: h } : v)); })}>Auto-map</button>
                  <a className="tenv__btn tenv__btn--sm" href={testEnvClient.wiringUrl(id, "xlsx")}>Wiring sheet (.xlsx)</a>
                  <a className="tenv__btn tenv__btn--sm" href={testEnvClient.wiringUrl(id, "csv")}>.csv</a>
                </div>
              </div>
              <div className="tenv__scroll">
                <table className="tenv__table">
                  <thead><tr><th>Signal</th><th>ECU pin</th><th>Type</th><th>Range / load</th><th>HIL channel</th><th>Panel control</th><th>Status</th></tr></thead>
                  <tbody>
                    {mapping.rows.map((r) => (
                      <tr key={r.signal}>
                        <td>{r.signal}</td><td className="tenv__mono">{r.pins}</td><td>{r.type}</td>
                        <td>{range(r)}{r.load != null && <span className="tenv__dim"> · {r.load} A</span>}</td>
                        <td>
                          <select className="tenv__input tenv__input--sm" aria-label={`HIL channel for ${r.signal}`} value={r.channel}
                                  disabled={locked || !!busy || !r.options.length} onChange={(e) => void save({ hilMap: { [r.signal]: e.target.value } })}>
                            <option value="">{r.options.length ? "—" : "No compatible channel"}</option>
                            {r.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                          </select>
                        </td>
                        <td className="tenv__dim">{r.control}</td>
                        <td><span className={`tenv__pill ${HIL_CLS[r.status]}`}>{r.status}</span>{r.note && <div className="tenv__small">{r.note}</div>}</td>
                      </tr>
                    ))}
                    {!mapping.rows.length && <tr><td colSpan={7} className="tenv__dim">No hardware signals finalized yet.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
        {view.todo && <p className="tenv__small tenv__dim">{view.todo}</p>}
      </div>
    </div>
  );
}
