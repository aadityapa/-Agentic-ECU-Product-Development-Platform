import { useEffect, useRef, useState } from "react";
import {
  workspaceClient,
  type PathCheck,
  type ProjectSetupChoice,
  type WorkspaceOptions,
} from "../../api/workspaceClient";
import { FolderPicker } from "./FolderPicker";
import { KStackAgent, devicesFor, type AgentDevice } from "../../api/kstackAgent";
import { KStackDevicePicker, pickPart, type DevicePick } from "./KStackDevicePicker";
import { PICKED, canSaveToFolder, pickProjectFolder } from "../../api/saveToPc";
import {
  PcScanError, checkThisComputer, compilersFound, keepScan, platformVersions, scanFor, scanSummary, scanWithAgent, withScan,
  type ToolScan,
} from "../../api/pcTools";
import { ALL_COMPILERS, COMPILERS, COMPILER_VERSIONS, WORKSPACE_VERSIONS, versionInPath } from "./toolVersions";

// Where the project lives and which tools it uses: project folder, workspace
// folder, the K-Stack installation and the IDE platform. Shown as the first
// wizard step and again on the Dashboard for projects that have no folder yet.

const OTHER = "__other__";
const LATER = "";

export const emptyChoice: ProjectSetupChoice = {
  location: "", workspaceLocation: "", kstackExe: "", platformId: "", platformExe: "",
};

const OTHER_V = "__other__";

/** A list of known values with "Other…" for anything else. */
function PickOrType({ label, value, options, onChange, empty, placeholder, marks = {} }: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
  /** text of the empty choice */
  empty: string;
  placeholder: string;
  /** option → note shown after it, for example "installed" */
  marks?: Record<string, string>;
}) {
  const listed = options.includes(value);
  const [typing, setTyping] = useState(false);
  const other = typing || (!!value && !listed);
  return (
    <>
      <select className="wiz__input" aria-label={label} value={other ? OTHER_V : value}
        onChange={(e) => {
          const v = e.target.value;
          setTyping(v === OTHER_V);
          onChange(v === OTHER_V ? "" : v);
        }}>
        <option value="">{empty}</option>
        {options.map((o) => <option key={o} value={o}>{o}{marks[o] ? ` (${marks[o]})` : ""}</option>)}
        <option value={OTHER_V}>Other…</option>
      </select>
      {other && (
        <input className="wiz__input" aria-label={`${label}, typed`} spellCheck={false} autoFocus={typing} placeholder={placeholder}
          value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </>
  );
}

/** The IDE platform that suits the board's MCU vendor: an installed one first. */
export function recommendedPlatform(options: WorkspaceOptions | null, vendor: string | undefined): string {
  if (!options || !vendor) return "";
  const fit = options.platforms.filter((p) => p.vendors.includes(vendor));
  return (fit.find((p) => p.found) ?? fit[0])?.id ?? "";
}

/** Fill the blanks from what was detected on this computer. */
export function defaultChoice(options: WorkspaceOptions, current: ProjectSetupChoice): ProjectSetupChoice {
  return {
    ...current,
    location: current.location || options.defaultLocation,
    kstackExe: current.kstackExe || options.kstack[0]?.path || "",
  };
}

interface Props {
  name: string;
  choice: ProjectSetupChoice;
  onChoice: (c: ProjectSetupChoice) => void;
  options: WorkspaceOptions | null;
  /** MCU vendor of the chosen board, when known: marks the platforms that suit it. */
  vendor?: string;
  /** MCU of the chosen board: the default for "Target device". */
  mcu?: string;
  onCheck?: (c: PathCheck | null) => void;
  /** Called when "Check this PC" found more tools: the options with them. */
  onOptions?: (o: WorkspaceOptions) => void;
  /** "folder": where the project and workspace are stored. "tools": which
   *  K-Stack and IDE platform. "all": both. */
  section?: "all" | "folder" | "tools";
}

export function ProjectSetupFields({ name, choice, onChoice, options: given, vendor, mcu, onCheck, onOptions, section = "all" }: Props) {
  // what "Check this PC" found is part of the options: more K-Stack installations, IDEs marked installed
  const [checked, setChecked] = useState<ToolScan | null>(null);
  const scan = checked ?? scanFor(given);
  // the KStack Local Agent on this PC: scans the PC (hosted site) and reads K-Stack's target devices
  const agent = useRef<KStackAgent | null>(null);
  const options = given ? withScan(given, scan) : given;
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState("");
  // the K-Stack agent could not scan: not running, or too old for the scan
  const [agentProblem, setAgentProblem] = useState<"" | "no-agent" | "old-agent">("");
  const found = (s: ToolScan, base: WorkspaceOptions) => {
    setChecked(s);
    const o = withScan(base, s);
    onOptions?.(o);
    // nothing chosen yet: take what was found
    const patch: Partial<ProjectSetupChoice> = {};
    if (!choice.kstackExe && o.kstack[0]) patch.kstackExe = o.kstack[0].path;
    const v = platformVersions(s, choice.platformId)[0];
    if (v && !choice.workspaceVersion) patch.workspaceVersion = v;
    if (Object.keys(patch).length) onChoice({ ...choice, ...patch });
  };
  /** One click: the PC app scans itself; on the hosted site the KStack Local Agent on this PC scans it. */
  const checkPc = async () => {
    if (!given) return;
    setCheckNote(""); setAgentProblem(""); setChecking(true);
    try {
      if (given.hosted) {
        const s = await scanWithAgent((agent.current ??= new KStackAgent()), (code) => setCheckNote(`Confirm the code ${code} in the K-Stack dialog on your PC.`));
        setCheckNote("");
        keepScan(s);
        found(s, given);
      } else {
        const o = await checkThisComputer();
        found((o.scanned as ToolScan | null) ?? { tools: [] }, o);
      }
    } catch (e) {
      if (e instanceof PcScanError && e.reason !== "failed") { setCheckNote(""); setAgentProblem(e.reason); }
      else setCheckNote(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  };
  // the target devices K-Stack on this PC has data for, read through its Local Agent
  const [kdev, setKdev] = useState<AgentDevice[] | null>(null);
  const [kpick, setKpick] = useState<DevicePick>({ vendor: "", family: "", part: "", pkg: "" });
  const [kbusy, setKbusy] = useState("");
  const [knote, setKnote] = useState("");
  const readDevices = async () => {
    const k = (agent.current ??= new KStackAgent());
    setKnote(""); setKbusy("Looking for K-Stack on this PC…");
    try {
      let h = await k.detect();
      if (!h) { setKnote("K-Stack did not answer on this PC. The KStack Local Agent must be running (tray icon) and this site allowed to reach it."); return; }
      if (!h.paired) {
        await k.pair((code) => setKbusy(`Confirm the code ${code} in the dialog on your PC.`));
        h = await k.detect();
      }
      const all = await k.get<AgentDevice[]>("/api/devices");
      if (!Array.isArray(all) || !all.length) { setKnote("K-Stack on this PC has no device pack installed."); return; }
      setKdev(all);
      const mine = devicesFor(all, choice.targetDevice || mcu || "")[0];
      if (mine) setKpick(pickPart(all, mine.part, choice.devicePackage ?? ""));
    } catch (e) {
      setKnote(e instanceof Error ? e.message : String(e));
    } finally {
      setKbusy("");
    }
  };
  const takeDevice = (v: DevicePick) => {
    setKpick(v);
    if (!v.part) return;
    // as the board names its MCU: vendor, family, part
    const words = [v.vendor, ...v.family.split(/\s+/).filter((w) => !v.part.toLowerCase().startsWith(w.toLowerCase().replace(/x+$/, "")) && w.toLowerCase() !== v.vendor.toLowerCase()), v.part];
    onChoice({ ...choice, targetDevice: words.filter(Boolean).join(" "), devicePackage: v.pkg });
  };
  const pickedName = choice.location.startsWith(PICKED) ? choice.location.slice(PICKED.length) : null;
  const pickFolder = async () => {
    setBrowseNote("");
    try {
      const n = await pickProjectFolder();
      if (n) onChoice({ ...choice, location: PICKED + n });
    } catch (e) {
      setBrowseNote(e instanceof Error ? e.message : String(e));
    }
  };
  const toolsOnly = section === "tools";
  const showTools = section !== "folder";
  const [check, setCheck] = useState<PathCheck | null>(null);
  const [elsewhere, setElsewhere] = useState(!!choice.workspaceLocation);
  const [kstackOther, setKstackOther] = useState(false);
  const [browseNote, setBrowseNote] = useState("");
  const set = (patch: Partial<ProjectSetupChoice>) => onChoice({ ...choice, ...patch });

  useEffect(() => {
    if (toolsOnly || !choice.location.trim()) { setCheck(null); onCheck?.(null); return; }
    let alive = true;
    onCheck?.(null); // the last answer was for another folder or name: wait for the new one
    const t = setTimeout(() => {
      workspaceClient
        .check(choice.location, name)
        .then((c) => { if (alive) { setCheck(c); onCheck?.(c); } })
        .catch(() => { if (alive) { setCheck(null); onCheck?.(null); } });
    }, 250);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choice.location, name]);

  // "Target device" follows the board until the engineer types something else
  const autoDevice = useRef("");
  useEffect(() => {
    if (!showTools || !mcu) return;
    const cur = choice.targetDevice ?? "";
    if (cur === "" || cur === autoDevice.current) {
      autoDevice.current = mcu;
      if (cur !== mcu) onChoice({ ...choice, targetDevice: mcu });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mcu, showTools]);

  // Browse opens the folder chooser on the page (the folders of this computer, read by the backend)
  type PathField = "location" | "workspaceLocation" | "sipPath";
  const [picker, setPicker] = useState<{ field: PathField; title: string } | null>(null);
  const browse = (field: PathField, title: string) => { setBrowseNote(""); setPicker({ field, title }); };
  const browseButton = (field: PathField, title: string) => options?.canBrowse && (
    <button type="button" className="btn btn--sm" onClick={() => browse(field, title)}>Browse…</button>
  );

  const kstack = options?.kstack ?? [];
  const known = kstack.some((k) => k.path === choice.kstackExe);
  const kstackValue = kstackOther || (choice.kstackExe && !known) ? OTHER : choice.kstackExe;
  const platforms = options?.platforms ?? [];
  const platform = platforms.find((p) => p.id === choice.platformId);
  const recommended = recommendedPlatform(options, vendor);
  // versions offered for the chosen platform; the installed one (read from its folder name) comes first
  const scannedVersions = platformVersions(scan, choice.platformId);
  const installedVersion = scannedVersions[0] || (platform?.found ? versionInPath(platform.path) : "");
  const installedVersions = [...new Set([...scannedVersions, installedVersion].filter(Boolean))];
  const listedVersions = WORKSPACE_VERSIONS[choice.platformId] ?? [];
  const wsVersions = [...installedVersions, ...listedVersions.filter((v) => !installedVersions.includes(v))];
  // compilers found on the PC come first, with the versions found
  const pcCompilers = compilersFound(scan);
  const usual = (vendor && COMPILERS[vendor]) || ALL_COMPILERS;
  const compilers = [...Object.keys(pcCompilers), ...usual.filter((c) => !(c in pcCompilers))];
  const pcCompilerVersions = pcCompilers[choice.compiler ?? ""] ?? [];
  const compilerVersions = [...pcCompilerVersions, ...(COMPILER_VERSIONS[choice.compiler ?? ""] ?? []).filter((v) => !pcCompilerVersions.includes(v))];
  const projectDir = check?.projectDir || "";
  const sep = projectDir.includes("\\") ? "\\" : "/";

  return (
    <div className="pset">
      {!toolsOnly && (
      <>
      <div className="wiz__section">
        <label className="wiz__h3 pset__label" htmlFor="pset-location">{options?.hosted ? "Where on your PC should the project be stored?" : "Where should the project be stored?"}</label>
        {options?.hosted && (
          <p className="wiz__hint">Choose the folder with Browse, or type its path, for example D:\ECU Projects. The project is
            written into it when it is created.</p>
        )}
        <div className="pset__path">
          {pickedName !== null ? (
            <div id="pset-location" className="wiz__input pset__picked" role="status">
              <strong>{pickedName}</strong>
              <span className="wiz__hint"> chosen on this PC. The browser does not tell a web page the full path.</span>
              <button type="button" className="wiz__linkbtn" onClick={() => set({ location: "" })}>Type a path instead</button>
            </div>
          ) : (
          <input
            id="pset-location"
            className="wiz__input"
            spellCheck={false}
            placeholder={options?.defaultLocation || "D:\\ECU Projects"}
            value={choice.location}
            onChange={(e) => set({ location: e.target.value })}
          />
          )}
          {options?.hosted && canSaveToFolder() && (
            <button type="button" className="btn btn--sm" onClick={() => void pickFolder()}>Browse…</button>
          )}
          {options?.canBrowse && (
            <button type="button" className="btn btn--sm" onClick={() => browse("location", "Where should the project be stored?")}>Browse…</button>
          )}
        </div>
        {check && !check.ok && <p className="wiz__error" role="alert">{check.message}</p>}
        {browseNote && <p className="wiz__hint">{browseNote}</p>}
        {check?.ok && (
          <div className="pset__tree" aria-label="Folders that will be created">
            <div className="pset__root">{projectDir}{sep}</div>
            <ul>
              {(options?.folders ?? []).map((f) => (
                <li key={f.key}>
                  <code>{f.name}</code>
                  <span>
                    {f.key === "workspace" && elsewhere && choice.workspaceLocation.trim()
                      ? `Not used: the workspace is stored in ${choice.workspaceLocation}`
                      : f.purpose}
                  </span>
                </li>
              ))}
            </ul>
            {check.message && <p className="wiz__hint">{check.message}</p>}
          </div>
        )}
      </div>

      {!options?.hosted && (
      <fieldset className="wiz__section pset__group">
        <legend className="wiz__h3">Where is the workspace stored?</legend>
        <label className="wiz__check">
          <input type="radio" name="pset-ws" checked={!elsewhere} onChange={() => { setElsewhere(false); set({ workspaceLocation: "" }); }} />
          <span>Inside the project folder, in 03_Workspace</span>
        </label>
        <label className="wiz__check">
          <input type="radio" name="pset-ws" checked={elsewhere} onChange={() => setElsewhere(true)} />
          <span>In another folder</span>
        </label>
        {elsewhere && (
          <div className="pset__path">
            <input
              className="wiz__input"
              aria-label="Workspace folder"
              spellCheck={false}
              placeholder="D:\\Workspaces"
              value={choice.workspaceLocation}
              onChange={(e) => set({ workspaceLocation: e.target.value })}
            />
            {options?.canBrowse && (
              <button type="button" className="btn btn--sm" onClick={() => browse("workspaceLocation", "Where is the workspace stored?")}>Browse…</button>
            )}
          </div>
        )}
      </fieldset>
      )}
      </>
      )}

      {showTools && (
      <div className="pset__check" role="group" aria-label="Check this PC">
        <button type="button" className="btn btn--sm" disabled={checking || !given} aria-busy={checking} onClick={() => void checkPc()}>
          {checking ? <><span className="pset__spin" aria-hidden="true" />Scanning this PC…</> : "Check this PC"}
        </button>
        <span className="wiz__hint" role={checking ? "status" : undefined}>
          {checking ? (checkNote || "Looking for K-Stack, the IDEs and the compilers on this PC (installed programs, install folders, PATH).")
            : scan ? scanSummary(scan)
            : "Finds K-Stack, the IDEs, their versions and the compilers installed on this PC, and fills the lists below."}
        </span>
        {agentProblem === "no-agent" && (
          <p className="wiz__error" role="alert">
            The KStack Local Agent is not running on this PC: <button type="button" className="wiz__linkbtn" onClick={() => (agent.current ??= new KStackAgent()).launch()}>start it</button>{" "}
            (tray icon; install it once with <code>tools\setup-kstack-agent.bat</code>), then click Check this PC again.
          </p>
        )}
        {agentProblem === "old-agent" && (
          <p className="wiz__error" role="alert">
            The K-Stack agent on this PC cannot check the PC yet: update it with <code>tools\setup-kstack-agent.bat</code> (it needs the <code>tools-scan</code> feature), then click Check this PC again.
          </p>
        )}
        {checkNote && !checking && <p className="wiz__error" role="alert">{checkNote}</p>}
      </div>
      )}
      {showTools && (
      <div className="pset__tools">
        <label className="wiz__f">
          <span>Which K-Stack version is used?</span>
          <select
            className="wiz__input"
            aria-label="Which K-Stack version is used?"
            value={kstackValue}
            onChange={(e) => {
              const v = e.target.value;
              setKstackOther(v === OTHER);
              set({ kstackExe: v === OTHER ? "" : v });
            }}
          >
            {kstack.map((k) => <option key={k.id} value={k.path}>{k.label}</option>)}
            <option value={LATER}>{kstack.length ? "Decide later" : "Not found on this computer"}</option>
            <option value={OTHER}>Another installation…</option>
          </select>
          {kstackValue === OTHER ? (
            <input
              className="wiz__input"
              aria-label="Path to the K-Stack program"
              spellCheck={false}
              placeholder="C:\\Program Files\\KSTACK Configurator\\KstackConfigurator.exe"
              value={choice.kstackExe}
              onChange={(e) => set({ kstackExe: e.target.value })}
            />
          ) : (
            <span className={`wiz__hint ${choice.kstackExe ? "pset__exe" : ""}`}>{choice.kstackExe || "The K-Stack project is still created. You can open it by hand."}</span>
          )}
        </label>

        <label className="wiz__f">
          <span>Which workspace platform?</span>
          <select className="wiz__input" aria-label="Which workspace platform?" value={choice.platformId} onChange={(e) => set({ platformId: e.target.value, platformExe: "", workspaceVersion: "" })}>
            <option value={LATER}>Decide later</option>
            {platforms.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}{p.found ? " (installed)" : ""}{p.id === recommended ? " - recommended" : ""}
              </option>
            ))}
          </select>
          <span className={`wiz__hint ${platform?.found ? "pset__exe" : ""}`}>
            {!platform
              ? "A plain project folder is created. Choose the platform any time."
              : platform.found
                ? platform.path
                : `${platform.label} was not found on this computer. The project is created and can be imported later.`}
          </span>
        </label>

        <div className="wiz__f">
          <span>Workspace version</span>
          <PickOrType label="Workspace version" value={choice.workspaceVersion ?? ""}
            options={wsVersions} marks={Object.fromEntries(installedVersions.map((v) => [v, "installed"]))}
            empty={platform ? "Choose the version" : "Choose the platform first"} placeholder="For example 3.5"
            onChange={(v) => set({ workspaceVersion: v })} />
          {platform && <span className="wiz__hint">Versions of {platform.label}.</span>}
        </div>

        <label className="wiz__f">
          <span>Target device</span>
          <input className="wiz__input" aria-label="Target device" spellCheck={false}
            placeholder="For example S32K144"
            value={choice.targetDevice ?? ""} onChange={(e) => set({ targetDevice: e.target.value, devicePackage: "" })} />
          {mcu && (choice.targetDevice ?? "") === mcu && <span className="wiz__hint">Taken from the board. Change it if your part differs.</span>}
          {mcu && !!(choice.targetDevice ?? "").trim() && (choice.targetDevice ?? "").trim() !== mcu && (
            <span className="wiz__hint">Used instead of the board's {mcu} everywhere: hardware views, K-Stack device and the workspace project.{" "}
              <button type="button" className="wiz__linkbtn" onClick={() => set({ targetDevice: mcu })}>Back to the board's device</button>
            </span>
          )}
        </label>

        <div className="pset__kdev" role="group" aria-label="Target devices in K-Stack">
          <div className="pset__check">
            <button type="button" className="btn btn--sm" disabled={!!kbusy} onClick={() => void readDevices()}>
              {kdev ? "Read the devices from K-Stack again" : "Read the target devices from K-Stack"}
            </button>
            <span className="wiz__hint" role="status">
              {kbusy || (kdev ? `K-Stack on this PC has data for ${kdev.length} device${kdev.length === 1 ? "" : "s"}. Choose yours: it becomes the target device, with its package.`
                : "Lists the devices and packages the K-Stack installed on this PC can configure, so the target device is one K-Stack knows.")}
            </span>
          </div>
          {kdev && <KStackDevicePicker devices={kdev} value={kpick} onChange={takeDevice} />}
          {kdev && choice.devicePackage && <span className="wiz__hint">Package {choice.devicePackage} is used for the K-Stack project.</span>}
          {knote && <p className="wiz__error" role="alert">{knote}</p>}
        </div>

        <div className="wiz__f">
          <span>Compiler</span>
          <PickOrType label="Compiler" value={choice.compiler ?? ""} options={compilers}
            marks={Object.fromEntries(Object.keys(pcCompilers).map((c) => [c, "installed"]))}
            empty="Choose the compiler" placeholder="Compiler name"
            onChange={(v) => set({ compiler: v, compilerVersion: "" })} />
        </div>

        <div className="wiz__f">
          <span>Compiler version</span>
          <PickOrType label="Compiler version" value={choice.compilerVersion ?? ""} options={compilerVersions}
            marks={Object.fromEntries(pcCompilerVersions.map((v) => [v, "installed"]))}
            empty={choice.compiler ? "Choose the version" : "Choose the compiler first"} placeholder="For example 6.3.1"
            onChange={(v) => set({ compilerVersion: v })} />
          {choice.compiler && compilerVersions.length > 0 && <span className="wiz__hint">Versions of {choice.compiler}.</span>}
        </div>

        <div className="wiz__f">
          <label htmlFor="pset-wsloc">Workspace location</label>
          <div className="pset__path">
            <input id="pset-wsloc" className="wiz__input" spellCheck={false}
              placeholder="In the project folder"
              value={choice.workspaceLocation} onChange={(e) => set({ workspaceLocation: e.target.value })} />
            {browseButton("workspaceLocation", "Workspace location")}
          </div>
          <span className="wiz__hint">Leave empty to keep the workspace inside the project folder.</span>
        </div>

        <div className="wiz__f">
          <label htmlFor="pset-sip">SIP package path</label>
          <div className="pset__path">
            <input id="pset-sip" className="wiz__input" spellCheck={false}
              placeholder="Folder of the SIP"
              value={choice.sipPath ?? ""} onChange={(e) => set({ sipPath: e.target.value })} />
            {browseButton("sipPath", "SIP package path")}
          </div>
        </div>
      </div>
      )}
      {picker && (
        <FolderPicker title={picker.title} start={choice[picker.field] || choice.location}
          onClose={() => setPicker(null)}
          onPick={(path) => { set({ [picker.field]: path }); setPicker(null); }} />
      )}
    </div>
  );
}
