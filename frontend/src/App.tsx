import { useEffect, useRef, useState } from "react";
import { watchSession } from "./api/authClient";
import { ProjectProvider, useProject } from "./state/projectStore";
import { TitleBar } from "./components/TitleBar";
import { WorkflowProgress } from "./components/WorkflowProgress";
import { NotificationBar } from "./components/NotificationBar";
import { MenuBar } from "./components/MenuBar/MenuBar";
import { TabHost } from "./components/Tabs/TabHost";
import { EmptyWorkspace } from "./components/EmptyWorkspace";
import { SetupWizard } from "./components/Wizard/SetupWizard";
import { OpenProjectDialog } from "./components/OpenProjectDialog";
import { ManualRequirementPrompt } from "./components/ManualRequirementPrompt";
import { AssistantChat } from "./components/Assistant/AssistantChat";
import { clearDraft, keepServerDraft, serverDraft, setWizardOpen, wizardOpen, type WizardDraft } from "./components/Wizard/wizardDraft";
import { projectClient } from "./api/projectClient";
import { ecuSelectClient } from "./api/ecuSelectClient";
import { documentClient } from "./api/documentClient";
import { workspaceClient } from "./api/workspaceClient";

type Resume = { projectId: string; name: string; draft: WizardDraft | null };
/** A project whose set-up was not finished: what the wizard needs to go on where it was left. */
async function unfinished(id: string, name: string): Promise<Resume | null> {
  const draft = await serverDraft(id);
  if (draft) return { projectId: id, name, draft };
  // made by the wizard but nothing set yet (no hardware, no folder, no documents): the wizard goes on after the name
  try {
    const [sel, docs, ws] = await Promise.all([ecuSelectClient.get(id), documentClient.list(id), workspaceClient.get(id)]);
    return sel === null && ws === null && Array.isArray(docs) && docs.length === 0 ? { projectId: id, name, draft: null } : null;
  } catch { return null; }
}
/** Keeps the wizard's set-up with its project; the project is made the first time. */
async function keepSetup(draft: WizardDraft, projectId: string | null, name: string): Promise<string | null> {
  const id = projectId ?? (await projectClient.create(name)).id;
  await keepServerDraft(id, { ...draft, createdId: id });
  return id;
}

type Dialog = "create" | "open" | "manual" | null;

function Workspace() {
  const { project, restoring, createConfigured, openProject, importFiles, createManual, closeProject, setActiveTab } =
    useProject();
  // a refresh keeps the page: the set-up wizard opens again where it was
  const [dialog, setDialogState] = useState<Dialog>(() => (wizardOpen() ? "create" : null));
  const [resume, setResume] = useState<Resume | null>(null);
  const setDialog = (d: Dialog) => {
    if (d === "create") setWizardOpen(true);
    else if (dialog === "create") { clearDraft(); setResume(null); }   // closed or finished: this tab has nothing to reopen
    setDialogState(d);
  };
  // a project whose set-up was left unfinished opens in the wizard, at the step it was left
  const wizardUp = dialog === "create";
  useEffect(() => {
    if (!project || wizardUp) return;
    let alive = true;
    void unfinished(project.id, project.name).then((r) => {
      if (!alive || !r) return;
      setResume(r);
      setWizardOpen(true);
      setDialogState("create");
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);
  const importRef = useRef<HTMLInputElement>(null);

  // the session ended while working (expired, or the account was removed): back to the home page
  useEffect(() => watchSession(() => { if (project) window.location.reload(); }), [project]);

  const doOpen = (id: string) => {
    setDialog(null);
    void openProject(id);
  };
  const doManual = (text: string, name?: string) => {
    setDialog(null);
    void createManual(text, name);
  };

  // the project that was open before the refresh is being read back: no flash of the home page
  if (restoring && !project && dialog !== "create") return <div className="app app--home" aria-busy="true" />;

  return (
    <div className={project ? "app" : "app app--home"}>
      {/* the home page stands alone; the bars appear once a project is open */}
      {project && (
        <>
          <TitleBar project={project} onOpenTab={setActiveTab} />
          <MenuBar
            onNewProject={() => setDialog("create")}
            onOpenProject={() => setDialog("open")}
          />
          <NotificationBar />
          <WorkflowProgress project={project} />
        </>
      )}

      <main className="app__body">
        {project ? (
          <TabHost />
        ) : (
          <EmptyWorkspace
            onCreateNew={() => setDialog("create")}
            onOpenExisting={() => setDialog("open")}
            onImportRequirements={() => importRef.current?.click()}
            onCreateRequirementsManually={() => setDialog("manual")}
            onOpenProject={doOpen}
          />
        )}
      </main>

      <input
        ref={importRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files && e.target.files.length) void importFiles(e.target.files);
        }}
      />

      {/* on every page, also over the set-up wizard and the dialogs */}
      <AssistantChat projectId={project?.id} projectName={project?.name} />

      {dialog === "create" && (
        <SetupWizard
          key={resume?.projectId ?? "new"}
          resume={resume ?? undefined}
          onKeep={keepSetup}
          onFinish={(setup) => createConfigured(setup)}
          onCancel={() => { const left = resume; setDialog(null); if (left) void closeProject(); }}
          onDone={(tab) => { setDialog(null); if (tab) setActiveTab(tab); }}
        />
      )}
      {dialog === "open" && (
        <OpenProjectDialog
          onOpen={doOpen}
          onCancel={() => setDialog(null)}
          onDeleted={(id) => {
            if (project?.id === id) void closeProject();
          }}
        />
      )}
      {dialog === "manual" && (
        <ManualRequirementPrompt onSubmit={doManual} onCancel={() => setDialog(null)} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ProjectProvider>
      <Workspace />
    </ProjectProvider>
  );
}
