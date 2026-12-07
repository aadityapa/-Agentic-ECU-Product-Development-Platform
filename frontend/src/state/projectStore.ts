// Minimal client-side project state via a React hook + context.
// Deliberately dependency-free (no Redux/Zustand) for Phase 1.

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Project, ProjectSetup } from "../types/project";
import { projectClient } from "../api/projectClient";
import { documentClient } from "../api/documentClient";
import { ecuSelectClient } from "../api/ecuSelectClient";
import type { WizardOutcome, WizardResult } from "../components/Wizard/SetupWizard";
import { workspaceClient, type ProjectWorkspace } from "../api/workspaceClient";
import { dropServerDraft } from "../components/Wizard/wizardDraft";

export interface ProjectState {
  project: Project | null;
  /** The project that was open before a page refresh is being read back. */
  restoring: boolean;
  activeTab: string;
  busy: boolean;
  error: string | null;
  createProject: (name: string) => Promise<void>;
  createConfigured: (setup: WizardResult) => Promise<WizardOutcome>;
  importFiles: (files: FileList | File[]) => Promise<void>;
  createManual: (text: string, name?: string) => Promise<void>;
  openProject: (id: string) => Promise<void>;
  closeProject: () => Promise<void>;
  updateSetup: (setup: ProjectSetup) => Promise<void>;
  refreshProject: () => Promise<void>;
  setActiveTab: (tab: string) => void;
  clearError: () => void;
  /** The ECU picked in the set-up of a project still being set up (the project gets its ECU type on Create). */
  setupEcu: string | null;
  setSetupEcu: (ecu: string | null) => void;
}

const OPEN_KEY = "karnexOpenProject";
const TAB_KEY = "karnexOpenTab";
const kept = (k: string): string => { try { return window.sessionStorage.getItem(k) ?? ""; } catch { return ""; } };
const keep = (k: string, v: string): void => {
  try { if (v) window.sessionStorage.setItem(k, v); else window.sessionStorage.removeItem(k); } catch { /* not kept */ }
};

const Ctx = createContext<ProjectState | null>(null);

export function ProjectProvider({
  children,
  initialProject = null,
}: {
  children: ReactNode;
  initialProject?: Project | null;
}) {
  const [project, setProject] = useState<Project | null>(initialProject);
  const [activeTab, setActiveTab] = useState<string>(() => (initialProject ? "dashboard" : kept(TAB_KEY) || "dashboard"));
  // a refresh keeps the page: the open project and its tab are remembered for this browser tab
  const [restoring, setRestoring] = useState(() => !initialProject && !!kept(OPEN_KEY));
  const settled = useRef(false);
  useEffect(() => {
    if (settled.current) return;
    settled.current = true;
    const id = initialProject ? "" : kept(OPEN_KEY);
    if (!id) return;
    const tab = kept(TAB_KEY);
    projectClient.get(id)
      .then((p) => { setProject((cur) => cur ?? p); if (tab) setActiveTab(tab); })
      .catch(() => keep(OPEN_KEY, ""))            // deleted, or signed out: the home page
      .finally(() => setRestoring(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (!restoring) keep(OPEN_KEY, project?.id ?? ""); }, [project?.id, restoring]);
  useEffect(() => { if (!restoring) keep(TAB_KEY, project ? activeTab : ""); }, [activeTab, project, restoring]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (fn: () => Promise<Project | null>) => {
      setBusy(true);
      setError(null);
      try {
        const p = await fn();
        setProject(p);
        if (p) setActiveTab("dashboard");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const createProject = useCallback(
    (name: string) => run(() => projectClient.create(name)),
    [run],
  );
  // Wizard path: create the project, then save its ECU + hardware in one go.
  const createConfigured = useCallback(
    async (setup: WizardResult) => {
      setBusy(true);
      setError(null);
      try {
        // refuse a bad project folder before anything is created
        if (setup.setup?.location.trim()) {
          const chk = await workspaceClient.check(setup.setup.location, setup.name);
          if (!chk.ok) throw new Error(chk.message);
        }
        // the wizard went back after creating: the same project is updated, not made a second time
        const created = setup.projectId ? await projectClient.get(setup.projectId) : await projectClient.create(setup.name);
        try {
        if (setup.projectId && created.name !== setup.name) await projectClient.rename(created.id, setup.name).catch(() => undefined);
        await ecuSelectClient.confirm(
          created.id, setup.ecuNo, setup.requirement, setup.variantId, setup.hardware, setup.custom);
        // project folder, K-Stack project (with DBC files and pin mapping), workspace project
        let workspace: ProjectWorkspace | null = null;
        let warning: string | null = null;
        if (setup.setup?.location.trim()) {
          try {
            workspace = await workspaceClient.create(created.id, setup.setup);
            for (const d of setup.dbc) workspace = await workspaceClient.addDbc(created.id, d.file, d.channel);
            // network files among the requirement documents go to K-Stack too, each with the node
            // the engineer said is this ECU (so its Tx and Rx signals are mapped to it)
            const picked = (setup.hardware.networkNodes ?? []).filter((n) => !n.where && n.node);
            const isNet = (n: string) => /\.(dbc|kdbc|ldf|kldf)$/i.test(n);
            for (const f of setup.docs ?? [])
              if (isNet(f.name) && !setup.dbc.some((d) => d.file.name === f.name))
                workspace = await workspaceClient.addDbc(created.id, f);
            // updating: a network or input file taken out in the wizard is taken out of the project
            if (setup.projectId && setup.keepFiles && workspace) {
              const asServer = (n: string) => n.split(/[\\/]/).pop()!.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
              const keep = new Set(setup.keepFiles.map(asServer));
              for (const d of workspace.dbcFiles.filter((x) => !keep.has(x.name)))
                workspace = await workspaceClient.removeDbc(created.id, d.name);
            }
            for (const n of picked) {
              const name = n.document.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");   // as the server names the copy
              const hit = workspace?.dbcFiles.find((d) => d.name === n.document || d.name === name);
              if (hit && hit.node !== n.node && hit.nodes.includes(n.node))
                workspace = await workspaceClient.updateDbc(created.id, hit.name, { node: n.node });
            }
          } catch (e) {
            warning = `The project was created, but not everything in its folder: ${e instanceof Error ? e.message : String(e)}`;
          }
        }
        // the requirement documents from the ECU step go into the project's requirements
        if (setup.docs?.length) {
          try {
            // in batches, so a long list of documents does not become one huge upload
            for (let i = 0; i < setup.docs.length; i += 25) await documentClient.upload(created.id, setup.docs.slice(i, i + 25));
          } catch (e) {
            const msg = `The requirement documents were not imported: ${e instanceof Error ? e.message : String(e)}. Add them on the Requirements tab.`;
            warning = warning ? `${warning} ${msg}` : msg;
          }
        }
        void dropServerDraft(created.id);                  // set up: nothing left to come back to
        setProject(await projectClient.get(created.id));
        setActiveTab("dashboard");
        return { projectId: created.id, workspace, warning };
        } catch (e) {
          // the project exists: the wizard's next try updates it
          if (e && typeof e === "object") (e as { projectId?: string }).projectId = created.id;
          throw e;
        }
      } finally {
        setBusy(false);
      }
    },
    [],
  );
  const importFiles = useCallback(
    (files: FileList | File[]) =>
      run(async () => {
        const res = await documentClient.importCreate(files);
        return res.project;
      }),
    [run],
  );
  const createManual = useCallback(
    (text: string, name?: string) =>
      run(async () => {
        const res = await documentClient.manualCreate(text, name);
        return res.project;
      }),
    [run],
  );
  const openProject = useCallback(
    (id: string) => run(() => projectClient.open(id)),
    [run],
  );
  const updateSetup = useCallback(
    async (setup: ProjectSetup) => {
      if (!project) return;
      setBusy(true);
      setError(null);
      try {
        const updated = await projectClient.updateSetup(project.id, setup);
        setProject(updated);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [project],
  );

  const refreshProject = useCallback(async () => {
    if (!project) return;
    try {
      setProject(await projectClient.get(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [project]);

  const closeProject = useCallback(async () => {
    if (project) {
      try {
        await projectClient.close(project.id);
      } catch {
        /* closing is best-effort in Phase 1 */
      }
    }
    setProject(null);
    setActiveTab("dashboard");
  }, [project]);

  const [setupEcu, setSetupEcu] = useState<string | null>(null);
  // the set-up's ECU belongs to the project that is open
  useEffect(() => { setSetupEcu(null); }, [project?.id]);

  const value: ProjectState = {
    project,
    setupEcu,
    setSetupEcu,
    restoring,
    activeTab,
    busy,
    error,
    createProject,
    createConfigured,
    importFiles,
    createManual,
    openProject,
    closeProject,
    updateSetup,
    refreshProject,
    setActiveTab,
    clearError: () => setError(null),
  };

  // createElement avoids requiring JSX in a .ts file.
  return createElement(Ctx.Provider, { value }, children);
}

export function useProject(): ProjectState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useProject must be used within ProjectProvider");
  return ctx;
}
