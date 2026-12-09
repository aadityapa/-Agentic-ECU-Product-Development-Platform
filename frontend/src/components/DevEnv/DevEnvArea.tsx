import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../../types/project";
import { devEnvClient, type DevEnvView, type EnvDraft } from "../../api/devEnvClient";
import { checkKStack, ideClient, type KStackStatus } from "../../api/ideClient";
import { KStackAgent } from "../../api/kstackAgent";
import {
  PcScanError, checkThisComputer, keepScan, parseScan, savedScan, scanSummary, scanWithAgent, versionOf, type ToolScan,
} from "../../api/pcTools";
import { workspaceClient } from "../../api/workspaceClient";
import { COMPILER_VERSIONS, WORKSPACE_VERSIONS } from "../Wizard/toolVersions";
import { AskDialog, InstallationsCard, type Ask } from "../IdeBuild/IdeWorkspacePage";
import "../IdeBuild/ideBuild.css";
import "./devEnv.css";

// Development Environment Setup (Software Design): the project directory, K-Stack and its version, the IDE
// workspace and the compiler and its version, in one place. Layout as in the approved mock-up
// (https://claude.ai/artifact/YXnfzARh6eCtCdvGvajG7w). K-Stack, IDE & Workspace and Build read these settings.
// Set once for the project, the first Software Design stage (KARNEX, 2026-12-08): once configured the fields are shown
// read-only, with "Change environment" to change them later; IDE & Workspace and Build wait until it is configured.

/** The compiler names of toolVersions.ts for the build's toolchain ids. */
const COMPILER_NAME: Record<string, string> = {
  "arm-gcc": "GCC (arm-none-eabi)", tasking: "TASKING", "aurix-gcc": "HighTec GCC", ccrh: "CC-RH",
};

const DOT: Record<string, string> = { ok: "denv__dot--ok", warn: "denv__dot--warn", error: "denv__dot--err" };

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short" })} ${d.toTimeString().slice(0, 5)}`;
}

const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];

export function DevEnvArea({ project, onOpenTab }: { project: Project; onOpenTab?: (tab: string) => void }) {
  const id = project.id;
  const [view, setView] = useState<DevEnvView | null>(null);
  const [draft, setDraft] = useState<EnvDraft>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; steps?: string[] } | null>(null);
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState<Ask>(null);
  const [kstack, setKstack] = useState<KStackStatus | null>(null);
  const [scan, setScan] = useState<ToolScan | null>(null);
  const [kstackPaths, setKstackPaths] = useState<string[]>([]);
  const [location, setLocation] = useState("");
  const [wsElsewhere, setWsElsewhere] = useState(false);
  const [wsLocation, setWsLocation] = useState("");
  const [editing, setEditing] = useState(false);
  // the K-Stack agent on this PC has no scan (no `tools-scan`): run Check-this-PC.bat and pick the file it writes
  const [byFile, setByFile] = useState<string | null>(null);
  const agent = useRef<KStackAgent | null>(null);

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      fail(e);
      return undefined;
    } finally {
      setBusy("");
    }
  };

  const load = useCallback(async () => {
    try {
      const v = await devEnvClient.view(id);
      setView(v);
      setError(null);
      if (v.hosted) setScan(savedScan());
      return v;
    } catch (e) {
      fail(e);
      return null;
    }
  }, [id]);

  useEffect(() => {
    void (async () => {
      const v = await load();
      workspaceClient.options().then((o) => {
        setKstackPaths(o.kstack.map((k) => k.path).filter(Boolean));
        if (!location && o.defaultLocation) setLocation(o.defaultLocation);
      }).catch(() => undefined);
      const k = await checkKStack(id, undefined, v?.mcu ?? "").catch(() => null);
      if (k) setKstack(k.status);
      // the K-Stack the agent connects to is the one in use: its version is recorded when none is stated yet
      if (k?.status.connected && k.status.version && v && v.created && !v.kstack.version) {
        try {
          await devEnvClient.save(id, { kstackVersion: k.status.version });
          await load();
        } catch { /* stays empty; the engineer can type it */ }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // the values on screen: what is saved, with the engineer's edits over it
  const cur = useMemo(() => {
    if (!view) return null;
    const s = view.settings;
    return {
      kstackExe: draft.kstackExe ?? view.kstack.exe, kstackVersion: draft.kstackVersion ?? view.kstack.version,
      targetDevice: draft.targetDevice ?? (view.kstack.targetDevice || view.mcu),
      ide: draft.ide ?? s.ide, ideVersion: draft.ideVersion ?? s.ideVersion, toolchain: draft.toolchain ?? s.toolchain,
      compilerVersion: draft.compilerVersion ?? s.compilerVersion, configuration: draft.configuration ?? s.configuration,
      sipPath: draft.sipPath ?? s.sipPath,
    };
  }, [view, draft]);

  if (!view || !cur) {
    return (
      <div className="ideb denv">
        <div className="ideb__main" style={{ paddingTop: 18 }}>
          <h1 className="ideb__title">Development Environment Setup</h1>
          {error ? <div className="ideb__error" role="alert">{error}</div> : <p className="ideb__sub">Loading…</p>}
        </div>
      </div>
    );
  }

  const changed = (Object.keys(draft) as (keyof EnvDraft)[]).filter((k) => {
    const saved: Record<string, string> = {
      kstackExe: view.kstack.exe, kstackVersion: view.kstack.version, targetDevice: view.kstack.targetDevice || view.mcu,
      ide: view.settings.ide, ideVersion: view.settings.ideVersion, toolchain: view.settings.toolchain,
      compilerVersion: view.settings.compilerVersion, configuration: view.settings.configuration, sipPath: view.settings.sipPath,
    };
    return (draft[k] ?? "") !== (saved[k] ?? "");
  });
  const dirty = changed.length > 0;
  const configured = view.configured?.configured ?? false;
  const locked = configured && !editing;
  const set = (patch: EnvDraft) => setDraft((d) => ({ ...d, ...patch }));

  const ideDef = view.ides.find((i) => i.id === cur.ide);
  const pickIde = (ide: string) => {
    const def = view.ides.find((i) => i.id === ide);
    const keep = def?.toolchains.some((t) => t.id === cur.toolchain);
    set({ ide, ...(keep ? {} : { toolchain: def?.toolchains[0]?.id ?? "" }) });
  };
  const instIde = view.installations.ides.find((i) => i.id === cur.ide);
  const instTc = instIde?.toolchains.find((t) => t.id === cur.toolchain);
  const tcDef = ideDef?.toolchains.find((t) => t.id === cur.toolchain);

  // version lists: what is installed first, then the released versions
  const foundOf = (kind: "platform" | "compiler" | "kstack", match: (label: string, id: string) => boolean) =>
    (scan?.tools ?? []).filter((t) => t.kind === kind && match(t.label, t.id)).map(versionOf);
  const ideVersions = uniq([instIde?.found ? instIde.version : "", ...foundOf("platform", (_l, i) => i === cur.ide),
    ...(WORKSPACE_VERSIONS[cur.ide] ?? [])]);
  const compilerVersions = uniq([instTc?.found ? instTc.version : "",
    ...foundOf("compiler", (l) => !!tcDef && l.toLowerCase().includes(tcDef.label.toLowerCase().split(" ")[0])),
    ...(COMPILER_VERSIONS[COMPILER_NAME[cur.toolchain] ?? ""] ?? [])]);
  // what Check this PC found for the chosen IDE and compiler: the PC app scans itself (installations), the hosted site
  // reads the agent's or Check-this-PC.bat's list (KARNEX, 2026-12-09: a check button per section, with the version found)
  const compilerWord = (tcDef?.label ?? "").toLowerCase().split(" ")[0];
  const ideHit: { path: string; version: string } | null = view.hosted
    ? (() => { const t = (scan?.tools ?? []).find((x) => x.kind === "platform" && x.id === cur.ide); return t ? { path: t.path, version: versionOf(t) } : null; })()
    : instIde?.found ? { path: instIde.path, version: instIde.version } : null;
  const tcHit: { path: string; version: string } | null = view.hosted
    ? (() => { const t = (scan?.tools ?? []).find((x) => x.kind === "compiler" && !!compilerWord && x.label.toLowerCase().includes(compilerWord)); return t ? { path: t.path, version: versionOf(t) } : null; })()
    : instTc?.found ? { path: instTc.path, version: instTc.version } : null;
  const checkedAt = view.hosted ? (scan ? `${scan.computer ? `${scan.computer}, ` : ""}${(scan.at ?? "").replace("T", " ").slice(0, 16)}`.replace(/, $/, "") || "this PC" : "")
    : view.installations.at ? `${view.installations.computer ? `${view.installations.computer}, ` : ""}${view.installations.at.replace("T", " ").slice(0, 16)}`
      : view.installations.ides.some((i) => i.found) ? "this PC" : "";
  const kstackFound = uniq([...kstackPaths, ...(scan?.tools ?? []).filter((t) => t.kind === "kstack").map((t) => t.path)]);
  const kstackVersions = uniq([kstack?.version ?? "", ...(scan?.tools ?? []).filter((t) => t.kind === "kstack").map(versionOf)]);

  const save = () => act("save", async () => {
    const body: EnvDraft = {};
    for (const k of changed) (body as Record<string, string>)[k] = (draft[k] ?? "") as string;
    const v = dirty ? await devEnvClient.save(id, body) : await devEnvClient.confirm(id);
    setView(v);
    setDraft({});
    setEditing(false);
    setNotice({ text: !configured ? "The development environment is configured. IDE & Workspace and Build are open."
      : v.record.id ? `Saved as ${v.record.id}.` : "Saved." });
  });
  const apply = () => act("apply", async () => {
    if (dirty) {
      const body: EnvDraft = {};
      for (const k of changed) (body as Record<string, string>)[k] = (draft[k] ?? "") as string;
      await devEnvClient.save(id, body);
      setDraft({});
    }
    const v = await devEnvClient.apply(id);
    setView(v);
    setEditing(false);
    setNotice({ text: "Applied to the project: the K-Stack project and the IDE project were written from these settings.", steps: v.steps });
  });
  const createFolder = () => act("folder", async () => {
    const v = await devEnvClient.createFolder(id, location.trim(), wsElsewhere ? wsLocation.trim() : "");
    setView(v);
    setNotice({ text: `Project folder made: ${v.project.root}.` });
  });

  /** What a scan found: shown, and K-Stack taken when nothing is chosen yet. */
  const took = (found: ToolScan | null) => {
    setScan(found);
    setNotice({ text: found ? scanSummary(found) : "Checked this PC." });
    const k = found?.tools.find((t) => t.kind === "kstack");
    if (k && !cur.kstackExe && !locked) set({ kstackExe: k.path, ...(cur.kstackVersion ? {} : { kstackVersion: versionOf(k) }) });
  };

  /** One click: the PC app scans itself; on the hosted site the KStack Local Agent on this PC scans it. */
  const checkPc = () => act("scan", async () => {
    let found: ToolScan | null = null;
    if (view.hosted) {
      try {
        found = await scanWithAgent((agent.current ??= new KStackAgent()), (code) => setNotice({ text: `Confirm the code ${code} in the K-Stack dialog on your PC.` }));
      } catch (e) {
        if (e instanceof PcScanError && e.reason === "no-agent")
          throw new Error("The KStack Local Agent is not running on this PC: start it (tray icon) and check again.");
        if (e instanceof PcScanError && e.reason === "old-agent") { setByFile(e.message); return; }
        throw e;
      }
      keepScan(found);
      setByFile(null);
    } else {
      const [inst, o] = await Promise.all([ideClient.scan(), checkThisComputer().catch(() => null)]);
      setView((v) => (v ? { ...v, installations: inst } : v));
      found = (o?.scanned as ToolScan | null | undefined) ?? null;
      if (o) setKstackPaths(o.kstack.map((k) => k.path).filter(Boolean));
    }
    took(found);
  });

  /** The ECU-Tools.json Check-this-PC.bat wrote: read in the browser, kept like the agent's scan. */
  const fromFile = (file: File | undefined) => file && act("scan", async () => {
    const text = await new Promise<string>((ok, no) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result ?? ""));
      r.onerror = () => no(new Error("The result file could not be read."));
      r.readAsText(file);
    });
    const found = parseScan(text);
    keepScan(found);
    setByFile(null);
    took(found);
  });

  const issues = view.checks.filter((c) => c.level !== "ok").length;
  const errors = view.checks.filter((c) => c.level === "error").length;
  const tile = (ok: boolean | null) => (ok === null ? "ideb__warn" : ok ? "ideb__ok" : "ideb__err");
  // the hosted site's server is not the engineer's PC: there the tiles follow Check this PC, not the server
  // (KARNEX, 2026-12-09: the tiles said not installed while sections 3 and 4 showed versions)
  const ideOk: boolean | null = view.hosted ? (ideHit ? true : checkedAt ? false : null)
    : view.installed.ide ? ["ok", "unknown"].includes(view.installed.ide.status) : false;
  const tcOk: boolean | null = view.hosted ? (tcHit ? true : checkedAt ? false : null)
    : view.installed.compiler ? ["ok", "unknown"].includes(view.installed.compiler.status) : false;
  const ideTile = view.hosted ? (ideHit ? `installed on this PC${ideHit.version ? ` ${ideHit.version}` : ""}` : checkedAt ? "not installed on this PC" : "not checked on this PC yet")
    : view.installed.ide?.found ? `installed ${view.installed.ide.version}` : "not installed here";
  const tcTile = view.hosted ? (tcHit ? `installed on this PC${tcHit.version ? ` ${tcHit.version}` : ""}` : checkedAt ? "not installed on this PC" : "not checked on this PC yet")
    : view.installed.compiler?.found ? `installed ${view.installed.compiler.version}` : "not installed here";
  // the version boxes hold the version the project asks for; this says what this PC has next to it
  const pcNote = (hit: { version: string } | null, want: string) =>
    !checkedAt ? { cls: "ideb__warn", text: "Not checked on this PC yet" }
      : !hit ? { cls: "ideb__err", text: "Not installed on this PC" }
        : hit.version && want && hit.version !== want ? { cls: "ideb__warn", text: `This PC has version ${hit.version}` }
          : { cls: "ideb__ok", text: `Installed on this PC${hit.version ? ` (${hit.version})` : ""}` };
  const ideNote = pcNote(ideHit, cur.ideVersion);
  const tcNote = pcNote(tcHit, cur.compilerVersion);

  return (
    <div className="ideb denv" data-testid="dev-env">
      <div className="ideb__main" style={{ paddingTop: 14 }}>
        <div className="ideb__head">
          <div style={{ maxWidth: 760 }}>
            <h1 className="ideb__title">Development Environment Setup</h1>
            <p className="ideb__sub">One place for the tools this project is built with: the project directory, K-Stack and its version,
              the IDE workspace, and the compiler and its version. K-Stack, IDE &amp; Workspace and Build read their settings from here.</p>
          </div>
          <div className="ideb__actions">
            <button type="button" className="ideb__btn" disabled={!!busy} aria-busy={busy === "scan"} onClick={() => void checkPc()}>
              {busy === "scan" ? "Checking this PC…" : "Check this PC"}</button>
            {locked ? (
              <button type="button" className="ideb__btn ideb__btn--hi" disabled={!!busy} onClick={() => setEditing(true)}>Change environment</button>
            ) : (
              <>
                {configured && <button type="button" className="ideb__btn" disabled={!!busy} onClick={() => { setDraft({}); setEditing(false); }}>Cancel</button>}
                <button type="button" className="ideb__btn ideb__btn--hi" disabled={!!busy || (configured ? !dirty : !view.created)} onClick={() => void save()}
                  title={view.created ? "" : "Create the project folder first"}>
                  {busy === "save" ? "Saving…" : configured ? "Save environment" : "Save and mark configured"}</button>
              </>
            )}
            <button type="button" className="ideb__btn ideb__btn--go" disabled={!!busy || !view.created} onClick={() => void apply()}
              title={view.created ? "Write the K-Stack project and the IDE project from these settings" : "Create the project folder first"}>
              {busy === "apply" ? "Applying…" : "Apply to project"}</button>
          </div>
        </div>

        <div className={`denv__state ${configured ? "denv__state--ok" : "denv__state--todo"}`} role="status" aria-label="Environment state">
          {configured ? (
            <span><strong>Configured</strong>{view.configured.how === "project" ? " when the project folder was made" : view.configured.at ? ` ${when(view.configured.at)}` : ""}
              {view.configured.by ? ` by ${view.configured.by}` : ""}{view.record.id ? ` · ${view.record.id}` : ""}.
              {" "}{locked ? "Set once for the project: change it when a tool changes." : "Changing: save to record the change."}</span>
          ) : (
            <span><strong>Not configured yet.</strong> Set this up once for the project; IDE &amp; Workspace and Build open after it is configured.</span>
          )}
        </div>

        {error && <div className="ideb__error" role="alert">{error}</div>}
        {byFile && (
          <div className="ideb__error denv__byfile" role="group" aria-label="Check this PC without the agent">
            <div><strong>{byFile}</strong> Its scan (<code>tools-scan</code>) is not in this K-Stack agent. Check this PC another way, in two steps:</div>
            <ol>
              <li><a href={`/api/workspace/check-this-pc.bat`} download="Check-this-PC.bat">Download Check-this-PC.bat</a> and run it
                (double-click; it only reads what is installed and writes <code>ECU-Tools.json</code> to your Downloads folder).</li>
              <li><label className="ideb__btn">Choose the result file
                <input type="file" accept=".json,application/json" aria-label="Result file" hidden
                  onChange={(e) => { void fromFile(e.target.files?.[0]); e.target.value = ""; }} /></label></li>
            </ol>
            <div className="ideb__small">For one click again, update the agent with <code>tools\setup-kstack-agent.bat</code> once K-Stack ships the scan,
              or use AI Studio as the PC app, which checks the PC itself.</div>
          </div>
        )}
        {notice && (
          <div className="ideb__notice" role="status">
            {notice.text} <button type="button" className="ideb__link" onClick={() => setNotice(null)}>Close</button>
            {notice.steps && notice.steps.length > 0 && <ul>{notice.steps.map((st) => <li key={st}>{st}</li>)}</ul>}
          </div>
        )}
        {dirty && <div className="ideb__banner" role="status"><span>{changed.length} change{changed.length === 1 ? "" : "s"} not saved yet.</span>
          <button type="button" className="ideb__bannerbtn" onClick={() => setDraft({})}>Undo</button></div>}
        {view.hosted && (
          <div className="ideb__notice">This site runs on a server: Check this PC asks the KStack Local Agent on your PC. Builds run in the IDE on your PC.</div>
        )}

        <div className="denv__tiles">
          <div className="ideb__tile"><div className="ideb__k">K-Stack</div>
            <div className={`ideb__tilev ${tile(kstack ? kstack.connected : null)}`}>{cur.kstackVersion || kstack?.version || "Version not stated"}</div>
            <div className="ideb__tilen">{kstack ? kstack.text : "Checking the K-Stack agent…"}</div></div>
          <div className="ideb__tile"><div className="ideb__k">IDE</div>
            <div className={`ideb__tilev ${tile(ideOk)}`}>{ideDef?.label ?? cur.ide}</div>
            <div className="ideb__tilen">{ideTile}</div></div>
          <div className="ideb__tile"><div className="ideb__k">Compiler</div>
            <div className={`ideb__tilev ${tile(tcOk)}`}>{tcDef?.label ?? cur.toolchain}</div>
            <div className="ideb__tilen">{tcTile}</div></div>
          <div className="ideb__tile"><div className="ideb__k">Environment</div>
            <div className={`ideb__tilev ${errors ? "ideb__err" : issues ? "ideb__warn" : "ideb__ok"}`}>{issues ? `${issues} to look at` : "Ready to build"}</div>
            <div className="ideb__tilen">MCU {view.mcu || "not chosen"}</div></div>
        </div>

        <div className="denv__cols">
          <div className="denv__left">
            {/* 1 · project directory */}
            <section className="ideb__card ideb__pad denv__sec" aria-label="Project directory">
              <h2 className="ideb__h3">1 · Project directory</h2>
              {view.created ? (
                <>
                  <label className="ideb__lbl">Project folder<input className="ideb__input ideb__mono" readOnly value={view.project.root} /></label>
                  <div className="denv__tree ideb__mono" aria-label="Project folders">
                    <div className="ideb__dim">{view.project.root}</div>
                    {view.project.folders.map((f) => (
                      <div key={f.key} className="denv__treerow">
                        <span className="denv__tname">{f.name}</span>
                        <span className="denv__tpurpose">{f.elsewhere ? `Not used: the workspace is in ${f.path}` : f.purpose}</span>
                        <span className={f.exists || view.hosted ? "ideb__ok" : "ideb__err"}>{f.exists ? "exists" : view.hosted ? "on your PC" : "missing"}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <p className="ideb__small" style={{ margin: 0 }}>This project has no project folder yet. It holds 01_User_Data, 02_KStack, 03_Workspace and 04_AI_Data.</p>
                  <label className="ideb__lbl">Where the project folder goes
                    <input className="ideb__input ideb__mono" value={location} placeholder="D:\ECU Projects" onChange={(e) => setLocation(e.target.value)} /></label>
                  <fieldset className="ideb__fs">
                    <legend className="ideb__legend">Workspace folder</legend>
                    <label className="denv__radio"><input type="radio" name="denv-ws" checked={!wsElsewhere} onChange={() => setWsElsewhere(false)} /> Inside the project folder, in 03_Workspace</label>
                    <label className="denv__radio"><input type="radio" name="denv-ws" checked={wsElsewhere} onChange={() => setWsElsewhere(true)} /> In another folder</label>
                    {wsElsewhere && <input className="ideb__input ideb__mono" aria-label="Workspace folder" placeholder="D:\Workspaces" value={wsLocation} onChange={(e) => setWsLocation(e.target.value)} />}
                  </fieldset>
                  <div><button type="button" className="ideb__btn ideb__btn--hi" disabled={!!busy || !location.trim()} onClick={() => void createFolder()}>
                    {busy === "folder" ? "Creating…" : "Create project folder"}</button></div>
                </>
              )}
            </section>

            {/* 2 · K-Stack */}
            <section className="ideb__card ideb__pad denv__sec" aria-label="K-Stack">
              <div className="ideb__row" style={{ justifyContent: "space-between" }}>
                <h2 className="ideb__h3">2 · K-Stack</h2>
                <span className={`ideb__small ${kstack?.connected ? "ideb__ok" : "ideb__warn"}`}>{kstack ? kstack.text : "Checking…"}</span>
              </div>
              <fieldset className="denv__fs" disabled={locked}>
              <div className="denv__grid">
                <label className="ideb__lbl">K-Stack version
                  <input className="ideb__input" list="denv-kv" value={cur.kstackVersion} placeholder="For example 2.0.50" onChange={(e) => set({ kstackVersion: e.target.value })} />
                  <datalist id="denv-kv">{kstackVersions.map((v) => <option key={v} value={v} />)}</datalist></label>
                <label className="ideb__lbl">Target device in K-Stack
                  <input className="ideb__input ideb__mono" value={cur.targetDevice} placeholder="For example S32K144" onChange={(e) => set({ targetDevice: e.target.value })} /></label>
                <label className="ideb__lbl denv__wide">K-Stack program{view.hosted ? " (optional on this site: K-Stack runs through the KStack Local Agent)" : ""}
                  <input className="ideb__input ideb__mono" list="denv-kexe" value={cur.kstackExe} placeholder="C:\Program Files\KSTACK Configurator\KstackConfigurator.exe"
                    onChange={(e) => set({ kstackExe: e.target.value })} />
                  <datalist id="denv-kexe">{kstackFound.map((p) => <option key={p} value={p} />)}</datalist></label>
                <label className="ideb__lbl denv__wide">K-Stack project directory
                  <input className="ideb__input ideb__mono" readOnly value={view.kstack.kpaPath || view.kstack.folder || "Made with the project folder (02_KStack)"} /></label>
              </div>
              </fieldset>
              <p className="ideb__small" style={{ margin: 0 }}>The crystal and MCU peripherals stay with the K-Stack configuration:{" "}
                <button type="button" className="ideb__link" onClick={() => onOpenTab?.("kstack")}>open K-Stack</button>.</p>
            </section>

            {/* 3 · IDE workspace */}
            <section className="ideb__card ideb__pad denv__sec" aria-label="IDE workspace">
              <h2 className="ideb__h3">3 · IDE workspace</h2>
              <fieldset className="denv__fs" disabled={locked}>
              <div className="ideb__seg" role="group" aria-label="IDE">
                {view.ides.map((i) => (
                  <button key={i.id} type="button" className="ideb__segbtn" aria-pressed={cur.ide === i.id} disabled={!!busy}
                    onClick={() => cur.ide !== i.id && pickIde(i.id)}>{i.label}</button>
                ))}
              </div>
              <div className="denv__grid">
                <label className="ideb__lbl">IDE version for the project
                  <input className="ideb__input" list="denv-iv" value={cur.ideVersion} placeholder={ideVersions[0] || "Version"} onChange={(e) => set({ ideVersion: e.target.value })} />
                  <datalist id="denv-iv">{ideVersions.map((v) => <option key={v} value={v} />)}</datalist>
                  <span className={`ideb__small ${ideNote.cls}`} data-testid="ide-pc-note">{ideNote.text}</span></label>
                <label className="ideb__lbl">Configuration
                  <select className="ideb__input" value={cur.configuration} onChange={(e) => set({ configuration: e.target.value })}>
                    <option>Debug</option><option>Release</option></select></label>
                <label className="ideb__lbl denv__wide">SIP / SDK package
                  <input className="ideb__input ideb__mono" value={cur.sipPath} placeholder="Folder of the SIP or SDK" onChange={(e) => set({ sipPath: e.target.value })} /></label>
                <label className="ideb__lbl denv__wide">IDE workspace folder
                  <input className="ideb__input ideb__mono" readOnly value={view.settings.workspaceFolder || "Made with the project folder (03_Workspace)"} /></label>
              </div>
              </fieldset>
              <div className="denv__found" role="status" aria-label="IDE on this PC">
                {!checkedAt ? <span>Not checked on this PC yet.</span>
                  : ideHit ? <span className="ideb__ok">{ideDef?.label ?? "The IDE"} is installed{ideHit.version ? ` · version ${ideHit.version}` : ""} · {ideHit.path}</span>
                  : <span className="ideb__err">{ideDef?.label ?? "The IDE"} was not found on this PC.</span>}
                {checkedAt && <span className="ideb__small"> (checked {checkedAt})</span>}
                <span className="denv__grow" />
                {ideHit && ideHit.version && ideHit.version !== cur.ideVersion && !locked && (
                  <button type="button" className="ideb__btn" onClick={() => set({ ideVersion: ideHit!.version })}>Use version {ideHit.version}</button>
                )}
                <button type="button" className="ideb__btn" disabled={!!busy} aria-busy={busy === "scan"} onClick={() => void checkPc()}>
                  {busy === "scan" ? "Checking…" : "Check if installed"}</button>
              </div>
              <p className="ideb__small" style={{ margin: 0 }}>Supported: {ideDef?.rangeText || "any version"}. Apply to project makes the IDE project for this IDE.</p>
            </section>

            {/* 4 · compiler */}
            <section className="ideb__card ideb__pad denv__sec" aria-label="Compiler">
              <h2 className="ideb__h3">4 · Compiler</h2>
              <fieldset className="denv__fs" disabled={locked}>
              <div className="denv__grid">
                <label className="ideb__lbl">Compiler
                  <select className="ideb__input" value={cur.toolchain} onChange={(e) => set({ toolchain: e.target.value })}>
                    {(ideDef?.toolchains ?? []).map((t) => {
                      const f = instIde?.toolchains.find((x) => x.id === t.id);
                      return <option key={t.id} value={t.id}>{t.label}{f?.found ? ` (found ${f.version || ""})`.replace(" )", ")") : ""}</option>;
                    })}
                  </select></label>
                <label className="ideb__lbl">Compiler version for the project
                  <input className="ideb__input" list="denv-cv" value={cur.compilerVersion} placeholder={compilerVersions[0] || "Version"} onChange={(e) => set({ compilerVersion: e.target.value })} />
                  <datalist id="denv-cv">{compilerVersions.map((v) => <option key={v} value={v} />)}</datalist>
                  <span className={`ideb__small ${tcNote.cls}`} data-testid="tc-pc-note">{tcNote.text}</span></label>
                <label className="ideb__lbl denv__wide">Compiler path
                  <input className="ideb__input ideb__mono" readOnly value={tcHit ? tcHit.path : checkedAt ? "Not found on this PC" : "Not checked yet: Check if installed"} /></label>
              </div>
              </fieldset>
              <div className="denv__found" role="status" aria-label="Compiler on this PC">
                {!checkedAt ? <span>Not checked on this PC yet.</span>
                  : tcHit ? <span className="ideb__ok">{tcDef?.label ?? "The compiler"} is installed{tcHit.version ? ` · version ${tcHit.version}` : ""} · {tcHit.path}</span>
                  : <span className="ideb__err">{tcDef?.label ?? "The compiler"} was not found on this PC.</span>}
                {checkedAt && <span className="ideb__small"> (checked {checkedAt})</span>}
                <span className="denv__grow" />
                {tcHit && tcHit.version && tcHit.version !== cur.compilerVersion && !locked && (
                  <button type="button" className="ideb__btn" onClick={() => set({ compilerVersion: tcHit!.version })}>Use version {tcHit.version}</button>
                )}
                <button type="button" className="ideb__btn" disabled={!!busy} aria-busy={busy === "scan"} onClick={() => void checkPc()}>
                  {busy === "scan" ? "Checking…" : "Check if installed"}</button>
              </div>
              <p className={`ideb__small ${instTc && !instTc.found && !view.hosted ? "ideb__err" : ""}`} style={{ margin: 0 }}>
                Supported: {tcDef?.rangeText || "any version"}.{instTc && !instTc.found && !view.hosted ? " Not found on this PC: install it, choose another, or set its path. Build stays blocked until then." : ""}</p>
            </section>
          </div>

          <div className="denv__right">
            {view.hosted ? (
              <section className="ideb__card ideb__pad denv__sec" aria-label="Found on this PC">
                <h2 className="ideb__h3">Found on this PC</h2>
                {scan ? (
                  <div className="ideb__scroll"><table className="ideb__table ideb__table--tight">
                    <thead><tr><th>Tool</th><th>Installed</th><th>Where</th></tr></thead>
                    <tbody>{scan.tools.map((t) => (
                      <tr key={`${t.kind}-${t.path}`}><td>{t.label}</td><td className="ideb__mono">{versionOf(t) || "?"}</td><td className="ideb__mono ideb__small">{t.path}</td></tr>
                    ))}</tbody>
                  </table></div>
                ) : <p className="ideb__small" style={{ margin: 0 }}>Not checked yet: press Check this PC.</p>}
                {scan && <p className="ideb__small" style={{ margin: 0 }}>{scanSummary(scan)}</p>}
              </section>
            ) : (
              <InstallationsCard view={{ installations: view.installations, settings: { ide: cur.ide, toolchain: cur.toolchain } }} busy={!!busy}
                setAsk={setAsk} act={act} onInstallations={(installations) => setView((v) => (v ? { ...v, installations } : v))} />
            )}

            <section className="ideb__card ideb__pad denv__sec" aria-label="Environment check">
              <h2 className="ideb__h3">Environment check</h2>
              <ul className="denv__checks">
                {view.checks.map((c) => (
                  <li key={c.text}><span className={`denv__dot ${DOT[c.level]}`} aria-label={c.level === "ok" ? "OK" : c.level === "warn" ? "Check" : "Problem"} />{c.text}</li>
                ))}
              </ul>
              {dirty && <p className="ideb__small" style={{ margin: 0 }}>The check is for the saved settings: save to check your changes.</p>}
            </section>

            <section className="ideb__card ideb__pad denv__sec" aria-label="Environment record">
              <div className="ideb__row" style={{ justifyContent: "space-between" }}>
                <h2 className="ideb__h3">Environment record</h2>
                <span className="ideb__small ideb__mono">{view.record.id || "Not saved yet"} · {view.record.short}</span>
              </div>
              <p className="ideb__small" style={{ margin: 0 }}>Saved with the project and written into every build and software release, so a release can be rebuilt with the same tools.</p>
              {view.record.history.length === 0 ? <p className="ideb__small" style={{ margin: 0 }}>No changes saved here yet.</p> : (
                <ul className="denv__hist" aria-label="Environment history">
                  {view.record.history.map((h) => (
                    <li key={h.id}>
                      <span className="ideb__mono ideb__dim">{h.id} · {when(h.at)}{h.by ? ` · ${h.by}` : ""}</span>
                      <span>{h.changes.map((c) => `${c.label} ${c.new || "(none)"}${c.old ? ` (was ${c.old})` : ""}`).join("; ")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </div>
      {ask && <AskDialog ask={ask} close={() => setAsk(null)} />}
    </div>
  );
}
