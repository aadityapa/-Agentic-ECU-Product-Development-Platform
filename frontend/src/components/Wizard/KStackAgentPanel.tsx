import { useEffect, useRef, useState } from "react";
import { KStackVerifyReport } from "./KStackVerifyReport";
import { createPortal } from "react-dom";
import { KStackDevicePicker, OTHER_PACKAGE, pickPart, type DevicePick } from "./KStackDevicePicker";
import {
  type AgentDevice, type AgentHello, type AgentRun, type DeviceChoice, type KStackPlace, KStackAgent, MCAL_HARDWARE, buildInKStack, generateCode, devicesFor, kstackProjectOf,
} from "../../api/kstackAgent";
import { SYNC_REQUEST, syncClient, syncFromKStack, takeSyncRequest, undecided, type Choice, type SyncResult, type SyncSettings, type SyncState, type Synced } from "../../api/kstackSync";
import { KStackSyncPanel, PrePushDialog } from "./KStackSyncPanel";
import { workspaceClient, type ProjectWorkspace } from "../../api/workspaceClient";
import { canSaveToFolder, forgetProjectFolder, makeProjectFolder, projectFileFromServer, projectFolderOnPc, writeProjectFile } from "../../api/saveToPc";

// K-Stack on the PC the engineer sits at, through the KStack Local Agent. Unlike "Open in K-Stack",
// which starts K-Stack on the computer AI Studio runs on, this always uses the K-Stack (and the
// licence) of this PC, also when AI Studio is opened from the team server.

type State = "idle" | "looking" | "missing" | "found" | "pairing" | "running" | "done";

/** A full Windows path (K-Stack runs on Windows): D:\folder or \\server\share. */
const fullPath = (p: string) => /^(?:[A-Za-z]:[\\/]\S|\\\\[^\\/]+[\\/][^\\/]+)/.test(p.trim());
const parts = (p: string) => p.split(/[\\/]+/).filter(Boolean);

export function KStackAgentPanel({ workspace: ws, agent, onWorkspace, onRun }: {
  workspace: ProjectWorkspace;
  agent?: KStackAgent;
  /** Called when a run in K-Stack has finished (null when it stopped with an error). */
  onRun?: (run: AgentRun | null) => void;
  /** Called when the project's record changed (K-Stack now works in the project folder). */
  onWorkspace?: (w: ProjectWorkspace) => void;
}) {
  const k = useRef(agent ?? new KStackAgent()).current;
  const [state, setState] = useState<State>("idle");
  const [hello, setHello] = useState<AgentHello | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [run, setRun] = useState<AgentRun | null>(null);

  // the devices and packages K-Stack on this PC has data for: the engineer chooses before anything is configured
  const OTHER = OTHER_PACKAGE;
  const [devices, setDevices] = useState<AgentDevice[] | null>(null);
  const [pick, setPick] = useState<DevicePick>({ vendor: "", family: "", part: "", pkg: "" });
  const part = pick.part, pkg = pick.pkg;
  const setPkg = (v: string) => setPick((p) => ({ ...p, pkg: v }));
  const [other, setOther] = useState<{ name: string; note: string } | null>(null);
  const wanted = ws.device?.part ?? "";
  const choose = (all: AgentDevice[], p: string, want = ws.device?.package ?? "") => setPick(pickPart(all, p, want));
  const loadDevices = async (want?: string): Promise<AgentDevice[] | null> => {
    try {
      const all = await k.get<AgentDevice[]>("/api/devices");
      if (!Array.isArray(all) || !all.every((d) => d && typeof d.part === "string" && Array.isArray(d.packages))) { setDevices(null); return null; }
      setDevices(all);
      choose(all, (all.find((d) => d.part === part) ?? devicesFor(all, wanted)[0])?.part ?? "", want);
      return all;
    } catch { setDevices(null); return null; }       // an agent without the device list: K-Stack decides as before
  };
  const look = async () => {
    setState("looking"); setError("");
    const h = await k.detect();
    setHello(h);
    if (h?.paired && h.licensed) await loadDevices();
    setState(h ? "found" : "missing");
  };
  const pair = async () => {
    setState("pairing"); setError(""); setCode("");
    try { await k.pair(setCode); const h = await k.detect(); setHello(h); if (h?.paired && h.licensed) await loadDevices(); setState("found"); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setState("found"); }
  };
  // how long the work in K-Stack has been running, so a long stage is seen to be alive
  const [started, setStarted] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (state !== "running") return;
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [state, started]);
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  // Where K-Stack keeps the project. On the hosted site the project's own folder is on this PC and the
  // browser may write into it, so K-Stack can work right there; K-Stack needs the folder's full path,
  // which the browser does not tell a web page when the folder was chosen with Browse.
  const canPlace = !!ws.hosted && canSaveToFolder();
  const [where, setWhere] = useState<"project" | "kstack">(canPlace ? "project" : "kstack");
  const [root, setRoot] = useState("");
  const [elsewhere, setElsewhere] = useState(false);                // the path AI Studio has is not where the folder is
  const [refolder, setRefolder] = useState(false);                  // the folder window is shown again at the next start
  const clientRoot = ws.clientRoot ?? "";
  const known = fullPath(clientRoot);                               // typed in full on the first step, or found by K-Stack before
  const askRoot = !known || elsewhere;
  const folder = parts(clientRoot).pop() ?? "";                     // the project folder's name
  const chosenName = !known && clientRoot && !clientRoot.startsWith("/") ? parts(clientRoot)[0] ?? "" : "";
  const rootGiven = root.trim().replace(/[\\/]+$/, "");
  const projectPath = !askRoot ? clientRoot
    : fullPath(root) ? (parts(rootGiven).pop()?.toLowerCase() === folder.toLowerCase() ? rootGiven : `${rootGiven}\\${folder}`) : "";
  const inProject = canPlace && where === "project";
  /** The project folder as K-Stack's place: null when the engineer closed the folder window. */
  const placeFor = async (): Promise<KStackPlace | null | undefined> => {
    if (!inProject) return undefined;
    const base = await projectFolderOnPc(ws.projectId, clientRoot);          // first: the browser's windows need the click
    if (!base) return null;
    setRefolder(false);
    const given = askRoot ? root.trim() : "";
    const t = await workspaceClient.kstackPlace(ws.projectId, given);
    const rel = t.rel;
    if (!t.possible || !rel || !t.kpa || !t.workspace || !t.input || !t.config || !t.gen)
      throw new Error(t.reason === "path" ? "Give the full path of the folder on this PC, so K-Stack can work in it." : t.message || "K-Stack cannot work in the project folder.");
    return {
      kpa: t.kpa, workspace: t.workspace, input: t.input, config: t.config, gen: t.gen,
      write: async (text) => {
        await makeProjectFolder(base, rel.input);
        await makeProjectFolder(base, rel.config);
        await makeProjectFolder(base, rel.gen);
        await writeProjectFile(base, rel.kpa, text);
      },
      settled: async (ok) => {
        // K-Stack found the project by this path: it is where the folder is, and is kept
        onWorkspace?.(await workspaceClient.setKStackOnPc(ws.projectId, ok, ok ? given : ""));
        if (ok) { setElsewhere(false); setRoot(""); }
        // not K-Stack's after all: AI Studio's own set-up file goes back into the folder
        if (!ok) await writeProjectFile(base, rel.kpa, await projectFileFromServer(ws.projectId, rel.kpa)).catch(() => undefined);
      },
    };
  };
  // ---- Sync from K-Stack: the engineer's edits in the K-Stack workspace since the last push ----
  const [syncState, setSyncState] = useState<SyncState | null>(null);
  const [synced, setSynced] = useState<Synced | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncNote, setSyncNote] = useState("");
  const [syncError, setSyncError] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [prePush, setPrePush] = useState<{ result: SyncResult; device?: DeviceChoice; place?: KStackPlace } | null>(null);
  const kstackId = run?.project?.id ?? kstackProjectOf(ws.projectId);
  const doSync = async (): Promise<Synced | null> => {
    if (!kstackId) return null;
    setSyncBusy(true); setSyncError(""); setSyncNote("");
    try {
      const out = await syncFromKStack(k, ws.projectId, kstackId, (note) => setSyncNote(note));
      setSynced(out); setSyncState(out.result.state);
      return out;
    } catch (e) { setSyncError(e instanceof Error ? e.message : String(e)); return null; }
    finally { setSyncBusy(false); }
  };
  const adopt = async (choices: Record<string, Choice>): Promise<boolean> => {
    if (!synced || !kstackId) return false;
    setSyncBusy(true); setSyncError("");
    try {
      const out = await syncClient.adopt(ws.projectId, synced.values, synced.findings, choices);
      setSyncState(out.state);
      // the decided edits are the baseline now: what is left shows again
      const again = await syncClient.compare(ws.projectId, kstackId, synced.values, synced.findings);
      setSynced({ ...synced, result: again }); setSyncState(again.state);
      setReviewing(false);
      return true;
    } catch (e) { setSyncError(e instanceof Error ? e.message : String(e)); return false; }
    finally { setSyncBusy(false); }
  };
  const changeSettings = async (x: Partial<SyncSettings>) => {
    if (syncState) setSyncState({ ...syncState, settings: { ...syncState.settings, ...x } });
    try { setSyncState(await syncClient.settings(ws.projectId, x)); } catch (e) { setSyncError(e instanceof Error ? e.message : String(e)); }
  };
  const syncReady = !!hello && hello.paired && hello.licensed && !!kstackId;
  const [openedSync, setOpenedSync] = useState(false);
  useEffect(() => {
    if (!syncReady || openedSync) return;
    setOpenedSync(true);
    void (async () => {
      try {
        const st = await syncClient.state(ws.projectId);
        setSyncState(st);
        if (st.settings.onOpen && st.baseline && !asked) await doSync();   // a header request syncs on its own
      } catch { /* AI Studio's server without sync: the panel offers the button only */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncReady]);

  // "Sync from K-Stack" in the project header: connect first when needed, then sync, and show the panel
  const panelRef = useRef<HTMLElement>(null);
  const [asked, setAsked] = useState(false);
  const handling = useRef(false);                                   // one sync per request, also across quick re-renders
  useEffect(() => {
    const take = () => { if (takeSyncRequest(ws.projectId)) { handling.current = false; setAsked(true); } };
    take();
    const on = (e: Event) => { if ((e as CustomEvent<string>).detail === ws.projectId) take(); };
    window.addEventListener(SYNC_REQUEST, on);
    return () => window.removeEventListener(SYNC_REQUEST, on);
  }, [ws.projectId]);
  useEffect(() => {
    if (!asked || handling.current) return;
    panelRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    if (state === "idle") { void look(); return; }
    if (state === "missing") { setAsked(false); return; }            // the panel says why K-Stack did not answer
    if (!syncReady || syncBusy || state === "running") return;
    handling.current = true;
    setAsked(false);
    void doSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, state, syncReady]);

  /** Where K-Stack keeps the project; undefined: its own folder, null: the folder window was closed. First, while the click still counts. */
  const prepare = async (): Promise<KStackPlace | null | undefined | false> => {
    setError("");
    try { return await placeFor(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
  };
  const runBuild = async (device: DeviceChoice | undefined, place: KStackPlace | undefined, keep?: Record<string, string>) => {
    setStarted(Date.now()); setElapsed(0);
    setState("running"); setRun(null); setGen(null);
    let done: AgentRun | null = null;
    try { done = await buildInKStack(k, ws, setRun, false, device, place, { keep: keep ?? syncState?.keep ?? {} }); setRun(done); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setState("done");
    onRun?.(done);
    setSynced(null);
    try { setSyncState(await syncClient.state(ws.projectId)); } catch { /* keep what is shown */ }
  };
  const build = async (device?: DeviceChoice) => {
    const place = await prepare();
    if (place === null || place === false) return;                   // the folder window was closed, or the folder is wrong: nothing started
    // sync before the push: K-Stack edits the studio has not seen are not sent over without asking
    if (kstackId && syncState?.settings.beforePush && syncState.baseline) {
      const sy = await doSync();
      if (!sy) return;                                                // the sync failed: its error is shown, nothing pushed
      const left = sy.result.adopted ? [] : undecided(sy.result);
      if (left.length) { setPrePush({ result: sy.result, device, place }); return; }
      return runBuild(device, place, sy.result.state.keep);
    }
    return runBuild(device, place);
  };
  const keepThenPush = async () => {
    if (!prePush) return;
    const { result, device, place } = prePush;
    const conflicts = result.changes.filter((c) => c.conflict);
    const choices: Record<string, Choice> = Object.fromEntries(result.changes.map((c) => [c.key, c.conflict ? "later" : "kstack"]));
    setPrePush(null);
    if (!(await adopt(choices))) return;
    if (conflicts.length) { setReviewing(true); return; }               // the push waits for the conflicts
    const st = await syncClient.state(ws.projectId).catch(() => null);
    await runBuild(device, place, st?.keep);
  };
  const picked = devices?.find((d) => d.part === part) ?? null;
  const matches = devices ? devicesFor(devices, wanted) : [];
  const start = () => {
    if (!devices) return void build();
    if (pkg === OTHER || !picked) { setOther({ name: ws.device?.package ?? "", note: "" }); return; }
    void build({ vendor: picked.vendor, family: picked.family, part: picked.part, package: pkg });
  };
  /** "Other": look again (a device pack may have been installed meanwhile), or go on without the MCAL. */
  const recheck = async () => {
    if (!other) return;
    const all = await loadDevices(other.name);
    const d = all?.find((x) => x.part === part) ?? (all ? devicesFor(all, wanted)[0] : undefined);
    if (d?.packages.some((x) => x.toLowerCase() === other.name.trim().toLowerCase())) setOther(null);
    else setOther({ ...other, note: all ? `K-Stack still has no package ${other.name.trim() || "like this"} for ${d?.part ?? wanted}.` : "K-Stack did not answer." });
  };
  const withoutMcal = () => {
    if (!other?.name.trim()) return;
    const d = picked ?? matches[0];
    const name = other.name.trim();
    setOther(null);
    void build({ vendor: d?.vendor ?? ws.device?.vendor, family: d?.family ?? ws.device?.family, part: d?.part ?? wanted, package: name, noMcal: true });
  };
  // the code is generated only when the engineer asks for it, after the configuration was verified and validated
  const [gen, setGen] = useState<{ busy: boolean; ok?: boolean; detail?: string } | null>(null);
  const generate = async () => {
    if (!run?.project) return;
    setGen({ busy: true }); setError("");
    try {
      const g = await generateCode(k, run.project, ws);
      setRun({ ...run, generated: g.generated });
      setGen({ busy: false, ok: g.ok, detail: g.detail });
    } catch (e) { setGen({ busy: false, ok: false, detail: e instanceof Error ? e.message : String(e) }); }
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
    <section className="ksa" aria-label="K-Stack on this PC" ref={panelRef}>
      <h4>K-Stack on this PC</h4>
      <p className="wiz__hint">
        Uses the K-Stack installed on the PC you are sitting at, with its licence, through the KStack Local Agent. The project is created and
        configured there from this setup (device, the licensed BSW modules, pins and peripheral settings, networks with their databases and node, diagnostics, the application SWCs with their IoHwAb, network, Dem and Dcm ports connected), then verified and validated. Generate code writes the code into the project's generated folder when you ask for it.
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
      {ready && devices && (state === "found" || state === "done") && (
        <div className="ksa__device" role="group" aria-label="Device and package in K-Stack">
          <p className="wiz__hint">
            {matches.length
              ? <>K-Stack on this PC has device data for <strong>{wanted}</strong>. Choose the package of your part; the configuration starts with it.</>
              : <>K-Stack on this PC has no device data for <strong>{wanted || "this device"}</strong>. Choose the device it has that is yours, or "Other".</>}
          </p>
          <KStackDevicePicker devices={devices} value={pick} onChange={setPick} allowOther />
          {picked && ws.device?.package && !picked.packages.some((x) => x.toLowerCase() === ws.device.package.toLowerCase()) && (
            <span className="wiz__hint">The board names package {ws.device.package}; K-Stack has {picked.packages.join(", ") || "none"} for {picked.part}.</span>
          )}
        </div>
      )}
      {ready && (state === "found" || state === "done") && (canPlace ? (
        <fieldset className="ksa__where">
          <legend>Where K-Stack keeps the project</legend>
          <label className="wiz__check">
            <input type="radio" name="ksa-where" checked={where === "project"} onChange={() => setWhere("project")} />
            <span>In this project's folder on this PC{projectPath ? <>: <code>{projectPath}\02_KStack</code></> : ""}. The generated code goes into the workspace project of the same folder.</span>
          </label>
          {where === "project" && askRoot && (
            <label className="wiz__f ksa__root">
              <span>Full path of the folder {chosenName ? <code>{chosenName}</code> : "the project is stored in"} on this PC</span>
              <input className="wiz__input" aria-label="Full path of the folder on this PC" spellCheck={false}
                placeholder={`D:\\…\\${chosenName || "ECU Projects"}`} value={root} onChange={(e) => setRoot(e.target.value)} />
              <span className="wiz__hint">K-Stack needs the full path, and a browser tells a web page only the folder's name. Open the folder in
                Explorer, click its address bar, copy the path and paste it here. It is kept once K-Stack has found the project there.</span>
            </label>
          )}
          {where === "project" && (
            <p className="wiz__hint ksa__root">
              {known && !elsewhere && <><button type="button" className="wiz__linkbtn" onClick={() => setElsewhere(true)}>The folder is somewhere else on this PC</button>{" · "}</>}
              <button type="button" className="wiz__linkbtn" title="The browser shows its folder window at the next start"
                onClick={() => { forgetProjectFolder(ws.projectId); setRefolder(true); }}>Choose the folder again</button>
              {refolder && " The browser asks for the folder when you start."}
            </p>
          )}
          <label className="wiz__check">
            <input type="radio" name="ksa-where" checked={where === "kstack"} onChange={() => setWhere("kstack")} />
            <span>In K-Stack's own projects folder (Documents\KStack Projects)</span>
          </label>
        </fieldset>
      ) : (
        <p className="wiz__hint">K-Stack on this PC keeps this project in its own projects folder (Documents\KStack Projects).
          {ws.hosted ? "" : " To work in the project folder itself, use Open in K-Stack above."}</p>
      ))}
      {ready && (state === "found" || state === "done") && (
        <button type="button" className="btn btn--primary" disabled={(!!devices && !pkg) || (inProject && !projectPath)} onClick={start}>
          {run ? "Configure and verify again" : "Create, configure and verify in K-Stack"}
        </button>
      )}
      {other && createPortal(
        <div className="fned__veil" role="presentation">
          <div className="fned fned--small" role="dialog" aria-modal="true" aria-label="Package not in K-Stack">
            <header><h2>This package is not in K-Stack's device data</h2></header>
            <div className="fned__body fned__review">
              <section>
                <p>K-Stack configures the MCAL (pins, clocks, peripherals) from its data of the exact device and package.
                  For {picked?.part ?? wanted} it has: {picked?.packages.join(", ") || "no package"}.</p>
                <label className="wiz__f">
                  <span>Package of your part</span>
                  <input className="wiz__input" aria-label="Package of your part" autoFocus spellCheck={false} placeholder="For example LFBGA292"
                    value={other.name} onChange={(e) => setOther({ name: e.target.value, note: "" })} />
                </label>
              </section>
              <section className="fned__block" aria-label="Get the right package">
                <h3>To have K-Stack configure the MCAL</h3>
                <ul>
                  <li>Install or update the device pack for {picked?.part ?? wanted} that contains this package in K-Stack on this PC (ask KARNEX for the pack if you do not have it).</li>
                  <li>Then press "Check K-Stack again": when the package is there, it is selected and the configuration can start with it.</li>
                </ul>
              </section>
              <section className="fned__block" aria-label="Go on without it">
                <h3>To go on now</h3>
                <p>"Start without MCAL" creates the K-Stack project without a device. The networks, diagnostics and the other BSW modules are
                  configured and generated; {ws.modules.filter((m) => MCAL_HARDWARE.includes(m)).join(", ") || "the MCAL modules"} are left out and have to be configured with the vendor's tool.</p>
              </section>
              {other.note && <p className="wiz__error" role="alert">{other.note}</p>}
            </div>
            <footer>
              <button type="button" className="btn" onClick={() => { setOther(null); if (pkg === OTHER) setPkg(""); }}>Cancel</button>
              <button type="button" className="btn" disabled={!other.name.trim()} onClick={() => void recheck()}>Check K-Stack again</button>
              <button type="button" className="btn btn--primary" disabled={!other.name.trim()} onClick={withoutMcal}>Start without MCAL</button>
            </footer>
          </div>
        </div>,
        document.body,
      )}
      {state === "running" && !run?.progress && <p role="status">Working in K-Stack on this PC…</p>}
      {run?.progress && (() => {
        const pr = run.progress;
        const at = pr.stages.findIndex((s) => s.state === "now");
        const failed = pr.stages.filter((s) => s.state === "failed").length;
        const running = state === "running";
        return (
          <div className="ksa__progress" role="group" aria-label="Progress in K-Stack">
            <div className="ksa__now" role="status">
              <strong>{running ? (at >= 0 ? `Step ${at + 1} of ${pr.stages.length}: ${pr.current}` : "Working in K-Stack on this PC…")
                : failed ? `Finished: ${failed} of ${pr.stages.length} steps need a look` : `Finished: all ${pr.stages.length} steps done`}</strong>
              <span>{running ? `${pr.percent}% · ${clock(elapsed)}` : clock(elapsed)}</span>
            </div>
            <div className={`ksa__bar ${running ? "is-running" : ""} ${!running && failed ? "is-bad" : ""}`} role="progressbar"
              aria-label="Work in K-Stack" aria-valuemin={0} aria-valuemax={100} aria-valuenow={running ? pr.percent : 100}>
              <span style={{ width: `${running ? Math.max(3, pr.percent) : 100}%` }} />
            </div>
            <ol className="ksa__stages" aria-label={running ? "Steps in K-Stack" : "What was done in K-Stack on this PC"}>
              {pr.stages.map((s, i) => (
                <li key={i} className={`is-${s.state}`} aria-current={s.state === "now" ? "step" : undefined}>
                  <span className="ksa__mark" aria-hidden="true">{s.state === "done" ? "✓" : s.state === "failed" ? "!" : s.state === "now" ? "●" : i + 1}</span>
                  <div>
                    <strong>{s.name}</strong>
                    <span className="ksa__state">{s.state === "done" ? "Done" : s.state === "failed" ? "Needs a look" : s.state === "now" ? "Running now" : "Waiting"}</span>
                    <p>{s.state === "wait" || !s.note ? s.what : s.note}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        );
      })()}
      {run && !run.progress && run.steps.length > 0 && (
        <ol className="made__steps" aria-label="What was done in K-Stack on this PC">
          {run.steps.map((s, i) => <li key={i} className={s.ok ? "" : "is-bad"}><strong>{s.name}</strong> {s.detail}</li>)}
        </ol>
      )}
      {run?.verification && <KStackVerifyReport result={run.verification} finished={state === "done"} />}
      {errors.length > 0 && (
        <details className="ksa__findings" open>
          <summary>{errors.length} error{errors.length === 1 ? "" : "s"} K-Stack reports: check these in the configuration</summary>
          <ul>{errors.slice(0, 40).map((f, i) => <li key={i}><strong>{f.module}</strong> {f.path}{f.field ? ` / ${f.field}` : ""}: {f.message}</li>)}</ul>
        </details>
      )}
      {state === "done" && run?.project && (
        <div className="made__actions">
          <button type="button" className="btn btn--primary" disabled={!!gen?.busy} onClick={() => void generate()}
            title="K-Stack generates the code of the licensed modules into the project's generated folder">
            {gen?.busy ? "Generating code…" : run.generated ? "Generate code again" : "Generate code"}</button>
          {run.generated && <button type="button" className="btn" onClick={() => void zip()}>Download the generated code (zip)</button>}
          <button type="button" className="btn" onClick={() => void k.post(`/api/projects/${run.project!.id}/open-folder`, { what: "gen" }).catch((e) => setError(String(e.message ?? e)))}>Open the generated folder on this PC</button>
          <button type="button" className="btn" onClick={() => void k.post(`/api/projects/${run.project!.id}/open-folder`, { what: "workspace" }).catch((e) => setError(String(e.message ?? e)))}>Open the K-Stack project folder</button>
        </div>
      )}
      {state === "done" && run?.project && !gen && !run.generated && (
        <p className="wiz__hint">The configuration is in K-Stack{errors.length ? `, with ${errors.length} error(s) K-Stack still reports (a module with errors is left out of the code)` : " and verified"}. Generate code when you are ready.</p>
      )}
      {gen?.detail && <p className={gen.ok ? "wiz__hint" : "wiz__error"} role="status" aria-label="Code generation">{gen.detail}</p>}
      {state === "done" && run?.project && <p className="wiz__hint">The project is a normal K-Stack project: open {run.project.file} in the K-Stack app to check every setting. What K-Stack refused or still reports is listed above.</p>}
      {error && <p className="wiz__error" role="alert">{error}</p>}
      {syncReady && state !== "running" && (
        <KStackSyncPanel state={syncState} synced={synced} busy={syncBusy} note={syncNote} error={syncError} reviewing={reviewing}
          onReview={setReviewing} onSync={() => void doSync()} onAdopt={(c) => void adopt(c)} onSettings={(x) => void changeSettings(x)} />
      )}
      {prePush && (
        <PrePushDialog result={prePush.result} onCancel={() => setPrePush(null)}
          onReview={() => { setPrePush(null); setReviewing(true); }}
          onStudio={() => { const p = prePush; setPrePush(null); void runBuild(p.device, p.place); }}
          onKeep={() => void keepThenPush()} />
      )}
    </section>
  );
}
