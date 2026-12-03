import { useEffect, useState } from "react";
import {
  workspaceClient,
  type PathCheck,
  type ProjectSetupChoice,
  type WorkspaceOptions,
} from "../../api/workspaceClient";

// Where the project lives and which tools it uses: project folder, workspace
// folder, the K-Stack installation and the IDE platform. Shown as the first
// wizard step and again on the Dashboard for projects that have no folder yet.

const OTHER = "__other__";
const LATER = "";

export const emptyChoice: ProjectSetupChoice = {
  location: "", workspaceLocation: "", kstackExe: "", platformId: "", platformExe: "",
};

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
  onCheck?: (c: PathCheck | null) => void;
  /** "folder": where the project and workspace are stored. "tools": which
   *  K-Stack and IDE platform. "all": both. */
  section?: "all" | "folder" | "tools";
}

export function ProjectSetupFields({ name, choice, onChoice, options, vendor, onCheck, section = "all" }: Props) {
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

  const browse = async (field: "location" | "workspaceLocation", title: string) => {
    setBrowseNote("");
    try {
      const r = await workspaceClient.browse(choice[field] || choice.location, title);
      if (r.path) set({ [field]: r.path });
      else if (!r.supported) setBrowseNote(r.message);
    } catch (e) {
      setBrowseNote(e instanceof Error ? e.message : String(e));
    }
  };

  const kstack = options?.kstack ?? [];
  const known = kstack.some((k) => k.path === choice.kstackExe);
  const kstackValue = kstackOther || (choice.kstackExe && !known) ? OTHER : choice.kstackExe;
  const platforms = options?.platforms ?? [];
  const platform = platforms.find((p) => p.id === choice.platformId);
  const recommended = recommendedPlatform(options, vendor);
  const projectDir = check?.projectDir || "";
  const sep = projectDir.includes("\\") ? "\\" : "/";

  return (
    <div className="pset">
      {!toolsOnly && (
      <>
      <div className="wiz__section">
        <label className="wiz__h3 pset__label" htmlFor="pset-location">Where should the project be stored?</label>
        <div className="pset__path">
          <input
            id="pset-location"
            className="wiz__input"
            spellCheck={false}
            placeholder={options?.defaultLocation || "D:\\ECU Projects"}
            value={choice.location}
            onChange={(e) => set({ location: e.target.value })}
          />
          {options?.canBrowse && (
            <button type="button" className="btn btn--sm" onClick={() => void browse("location", "Where should the project be stored?")}>Browse…</button>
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
              <button type="button" className="btn btn--sm" onClick={() => void browse("workspaceLocation", "Where is the workspace stored?")}>Browse…</button>
            )}
          </div>
        )}
      </fieldset>
      </>
      )}

      {showTools && (
      <div className="pset__tools">
        <label className="wiz__f">
          <span>Which K-Stack is used?</span>
          <select
            className="wiz__input"
            aria-label="Which K-Stack is used?"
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
          <select className="wiz__input" aria-label="Which workspace platform?" value={choice.platformId} onChange={(e) => set({ platformId: e.target.value, platformExe: "" })}>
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
      </div>
      )}
    </div>
  );
}
