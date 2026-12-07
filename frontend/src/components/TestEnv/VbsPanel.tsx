import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { testEnvClient, type TestEnvView, type VbsReport } from "../../api/testEnvClient";
import {
  BenchBridge, VbsCallError, createThroughBridge, mapHardwareThroughBridge, pickTransport, reportOf, smokeCheck, unwrap,
  type BridgeStatus, type VbsTransport,
} from "../../api/vbsTransport";

// Karnex VBS (VEH-SIM) in the Test Environment tab: the route to VBS (AI Studio itself, or the Karnex Bench Bridge
// on the bench PC for the hosted site), validate, open in VBS, start / stop the simulation and a smoke check.

const BRIDGE_TEXT: Record<BridgeStatus, string> = {
  "not-installed": "Not installed (or not running)", "not-paired": "Not paired with this page", "vbs-down": "Paired · VBS not running", paired: "Paired",
};
const BRIDGE_CLS: Record<BridgeStatus, string> = { "not-installed": "tenv__pill--err", "not-paired": "tenv__pill--warn", "vbs-down": "tenv__pill--warn", paired: "tenv__pill--ok" };

export interface VbsProblem { code: string; message: string; hint: string; tool: string }

function problemOf(e: unknown): VbsProblem {
  if (e instanceof VbsCallError) return { code: e.code, message: e.message, hint: e.hint, tool: e.tool };
  return { code: "", message: e instanceof Error ? e.message : String(e), hint: "", tool: "" };
}

/** The route, the bridge's state and the VBS actions, shared by the VBS card and steps 3 and 4. */
export function useVbs(id: string, view: TestEnvView | null, setView: (v: TestEnvView) => void) {
  const bridge = useMemo(() => new BenchBridge(), []);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | null>(null);
  const [problem, setProblem] = useState<VbsProblem | null>(null);
  const [busy, setBusy] = useState("");
  const [code, setCode] = useState("");
  const reported = useRef(false);
  const vbs = view?.vbs;
  const active = view?.settings.tool === "vehsim" && !!vbs;
  const transport: VbsTransport | null = vbs ? pickTransport(vbs.reachable, bridge) : null;
  const viaBridge = !!vbs && !vbs.reachable;
  const ready = !!vbs && (vbs.reachable || bridgeStatus === "paired");

  const checkBridge = useCallback(async (report = false) => {
    const { status, hello } = await bridge.status();
    setBridgeStatus(status);
    // hosted site: what the bridge's VBS says about itself opens the steps (vbs_info, hardware_list)
    if (report && status === "paired" && hello) {
      const info = await bridge.call("vbs_info", {});
      const hw = await bridge.call("hardware_list", {});
      if (info.ok) setView(await testEnvClient.vbsDetected(id, info.result, hw.ok ? hw.result : null));
      else setProblem(problemOf(new VbsCallError("vbs_info", info.error?.code ?? "", info.error?.message ?? "", info.error?.hint ?? "")));
    }
    return status;
  }, [bridge, id, setView]);

  useEffect(() => {
    if (!active || !viaBridge) return;
    void checkBridge(!reported.current).then(() => { reported.current = true; });
  }, [active, viaBridge, checkBridge]);

  const run = async <T,>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(name);
    setProblem(null);
    try {
      return await fn();
    } catch (e) {
      setProblem(problemOf(e));
      return undefined;
    } finally {
      setBusy("");
    }
  };

  const pair = () => run("pair", async () => {
    await bridge.pair(setCode);
    setCode("");
    reported.current = false;
    await checkBridge(true);
  });

  /** Step 3: the .kvbs made (project_create) or updated (per-item tools); the start-validation report comes back. */
  const createInVbs = () => run("vbs-create", async () => {
    const r = vbs?.reachable ? await testEnvClient.vbsRun(id, "project") : await createThroughBridge(id, bridge);
    setView(r.view);
    const f = r.failed?.[0];
    if (f) setProblem({ code: f.code ?? "", message: f.message ?? "VBS refused a change.", hint: f.hint ?? "", tool: f.tool });
    return r;
  });

  /** Step 4: hardware_map per channel ("virtual" for a desk run). */
  const mapHardware = () => run("vbs-map", async () => {
    const r = vbs?.reachable ? await testEnvClient.vbsRun(id, "hardware") : await mapHardwareThroughBridge(id, bridge);
    setView(r.view);
    const f = r.failed?.[0];
    if (f) setProblem({ code: f.code ?? "", message: f.message ?? "VBS refused the mapping.", hint: f.hint ?? "", tool: f.tool });
    return r;
  });

  return { bridge, bridgeStatus, checkBridge, problem, setProblem, busy, run, code, pair, transport, viaBridge, ready, createInVbs, mapHardware };
}

export type VbsState = ReturnType<typeof useVbs>;

export function VbsProblemBox({ problem }: { problem: VbsProblem | null }) {
  if (!problem) return null;
  return (
    <div className="tenv__error" role="alert" data-testid="vbs-error">
      {problem.code && <span className="tenv__pill tenv__pill--err tenv__mono">{problem.code}</span>} {problem.tool && <span className="tenv__mono">{problem.tool}: </span>}
      {problem.message}
      {problem.hint && <div className="tenv__small">{problem.hint}</div>}
    </div>
  );
}

export function VbsReportView({ report, title = "Start validation" }: { report: VbsReport | null; title?: string }) {
  if (!report) return null;
  return (
    <div className="tenv__plan" data-testid="vbs-report">
      <p className="tenv__small">{title}: <span className={`tenv__pill ${report.ok ? "tenv__pill--ok" : "tenv__pill--err"}`}>{report.ok ? "OK" : "Problems"}</span>
        {" "}{report.errors} errors · {report.warnings} warnings</p>
      {report.items.length > 0 && (
        <ul className="tenv__files">
          {report.items.map((i, n) => (
            <li key={n}><span className={`tenv__pill ${i.severity.startsWith("err") ? "tenv__pill--err" : i.severity.startsWith("warn") ? "tenv__pill--warn" : ""}`}>{i.severity}</span>
              {i.code && <span className="tenv__mono"> {i.code}</span>} {i.message}{i.where && <span className="tenv__dim"> · {i.where}</span>}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface SimState { running: boolean; text: string; stats: Record<string, unknown> | null }

function simOf(r: unknown): SimState {
  const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
  const running = o.running === true || o.state === "running" || o.status === "running" || o.active === true;
  const parts = ["mode", "state", "project"].filter((k) => typeof o[k] === "string" && o[k]).map((k) => String(o[k]));
  return { running, text: parts.join(" · "), stats: null };
}

/** The VBS card: route, bridge set-up and pairing, the token, Validate, Open in VBS, Start/Stop, smoke check. */
export function VbsCard({ view, vbsState }: { view: TestEnvView; vbsState: VbsState }) {
  const v = view.vbs!;
  const { bridgeStatus, checkBridge, problem, busy, run, code, pair, transport, viaBridge, ready } = vbsState;
  const [sim, setSim] = useState<SimState | null>(null);
  const [note, setNote] = useState("");
  const [validation, setValidation] = useState<VbsReport | null>(null);
  const [token, setToken] = useState("");
  const [tokenInfo, setTokenInfo] = useState(v.token);
  const project = v.project;
  const off = !!busy || !ready || !transport;

  const validate = () => run("validate", async () => {
    setValidation(reportOf(unwrap(await transport!.call<unknown>("project_validate", { project }))));
  });
  const openInVbs = () => run("open", async () => {
    const st = await transport!.call<{ running?: boolean }>("gui_status", {});
    if (st.ok && st.result?.running) unwrap(await transport!.call("gui_open_project", { project, reload: true }));
    else unwrap(await transport!.call("gui_launch", { project }));
    setNote("Opened in VBS.");
  });
  const status = () => run("status", async () => setSim(simOf(unwrap(await transport!.call("simulation_status", {})))));
  const start = () => run("start", async () => {
    unwrap(await transport!.call("simulation_start", { project, mode: "auto" }));
    setSim(simOf(unwrap(await transport!.call("simulation_status", {}))));
  });
  const stop = () => run("stop", async () => {
    const stats = unwrap(await transport!.call<Record<string, unknown>>("simulation_stop", {}));
    setSim({ running: false, text: "Stopped", stats: stats && typeof stats === "object" ? stats : null });
  });
  const smoke = () => run("smoke", async () => {
    const r = await smokeCheck(transport!, v.smoke!);
    setNote(`${r.ok ? "Smoke check passed" : "Smoke check failed"}: ${r.text}`);
  });
  const saveToken = () => run("token", async () => { setTokenInfo((await testEnvClient.vbsToken(token)).token); setToken(""); });

  return (
    <section className="tenv__card" aria-labelledby="tenv-vbs" data-testid="vbs-card">
      <div className="tenv__cardhead">
        <h2 className="tenv__h2" id="tenv-vbs">Karnex VBS</h2>
        <span className="tenv__dim" data-testid="vbs-route">
          {v.reachable ? `Through AI Studio · vbs ${v.via} on 127.0.0.1:${v.port}` : `Through the Karnex Bench Bridge · 127.0.0.1:${v.bridge.port}`}
        </span>
      </div>
      <div className="tenv__pad">
        {viaBridge && (
          <div data-testid="bridge">
            <p className="tenv__small">Bench Bridge: {bridgeStatus
              ? <span className={`tenv__pill ${BRIDGE_CLS[bridgeStatus]}`} data-testid="bridge-status">{BRIDGE_TEXT[bridgeStatus]}</span>
              : <span className="tenv__dim">checking…</span>}</p>
            {bridgeStatus !== "paired" && (
              <ol className="tenv__small">
                <li>On the bench PC, run <span className="tenv__mono">tools\setup-bench-bridge.bat</span> (Python 3; it starts the bridge on 127.0.0.1:{v.bridge.port} and with Windows).</li>
                <li>Start VBS's automation: <span className="tenv__mono">vbs serve --port {v.port} --token &lt;secret&gt;</span> (the bridge also works through vbs.exe without it).</li>
                <li>Pair this page: the PC shows the same 6-digit code; say Yes there.</li>
              </ol>
            )}
            <div className="tenv__actions">
              <button className="tenv__btn tenv__btn--sm" disabled={!!busy} onClick={() => void checkBridge(true)}>Check bridge</button>
              {bridgeStatus !== "paired" && bridgeStatus !== "vbs-down" && (
                <button className="tenv__btn tenv__btn--sm" disabled={!!busy || bridgeStatus === "not-installed"} onClick={() => void pair()}>Pair with the bridge</button>
              )}
            </div>
            {code && <p className="tenv__notice" data-testid="pair-code">Code: <b className="tenv__mono">{code}</b> — confirm it on the PC.</p>}
          </div>
        )}
        {!viaBridge && v.token && (
          <div className="tenv__lbl--row">
            <span className="tenv__small">VBS token: {tokenInfo?.set ? `set (${tokenInfo.source}${tokenInfo.last4 ? `, …${tokenInfo.last4}` : ""})` : "not set"}</span>
            <input className="tenv__input tenv__input--sm" type="password" aria-label="VBS token" autoComplete="off" value={token}
                   placeholder="the --token of vbs serve" onChange={(e) => setToken(e.target.value)} />
            <button className="tenv__btn tenv__btn--sm" disabled={!!busy || !token} onClick={() => void saveToken()}>Save token</button>
          </div>
        )}

        <div className="tenv__actions">
          <button className="tenv__btn tenv__btn--sm" disabled={off || !project} onClick={() => void validate()}>Validate</button>
          <button className="tenv__btn tenv__btn--sm" disabled={off || !project} onClick={() => void openInVbs()}>Open in VBS</button>
          {sim?.running
            ? <button className="tenv__btn tenv__btn--sm" disabled={off} onClick={() => void stop()}>Stop simulation</button>
            : <button className="tenv__btn tenv__btn--go" disabled={off || !project} onClick={() => void start()}>Start simulation</button>}
          <button className="tenv__btn tenv__btn--sm" disabled={off} onClick={() => void status()}>Status</button>
          <button className="tenv__btn tenv__btn--sm" disabled={off || !sim?.running || !v.smoke} onClick={() => void smoke()}
                  title={v.smoke ? `${v.smoke.message}.${v.smoke.signal} = ${v.smoke.value}` : "No simulated signal"}>Smoke check</button>
        </div>
        {sim && <p className="tenv__small" data-testid="sim-state">Simulation: <b>{sim.running ? "Running" : "Stopped"}</b>{sim.text && <span className="tenv__dim"> · {sim.text}</span>}</p>}
        {sim?.stats && (
          <ul className="tenv__files" data-testid="sim-stats">
            {Object.entries(sim.stats).filter(([, x]) => typeof x !== "object").map(([k, x]) => <li key={k}><span className="tenv__dim">{k}</span> {String(x)}</li>)}
          </ul>
        )}
        {note && <p className="tenv__small" data-testid="vbs-note">{note}</p>}
        {!project && <p className="tenv__small tenv__dim">Create the VBS project in step 3 first.</p>}
        {project && <p className="tenv__small">Project: <span className="tenv__mono">{project}</span>{v.at && <span className="tenv__dim"> · {v.at} · via {v.lastVia}</span>}</p>}
        <VbsProblemBox problem={problem} />
        <VbsReportView report={validation} title="Validation" />
        {view.hosted && (
          <p className="tenv__small" data-testid="vbs-offline">
            Without the bridge: <a href={v.createFile}>download vbs_project_create.json</a> with the 05_TestEnv files, and run in that folder
            <span className="tenv__mono"> {v.command}</span>. VBS is only reachable from AI Studio itself when the studio runs on the bench PC.
          </p>
        )}
      </div>
    </section>
  );
}
