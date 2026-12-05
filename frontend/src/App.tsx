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
import { clearDraft, setWizardOpen, wizardOpen } from "./components/Wizard/wizardDraft";

type Dialog = "create" | "open" | "manual" | null;

function Workspace() {
  const { project, restoring, createConfigured, openProject, importFiles, createManual, closeProject } =
    useProject();
  // a refresh keeps the page: the set-up wizard opens again where it was
  const [dialog, setDialogState] = useState<Dialog>(() => (wizardOpen() ? "create" : null));
  const setDialog = (d: Dialog) => {
    if (d === "create") setWizardOpen(true);
    else if (dialog === "create") clearDraft();          // cancelled or finished: nothing to come back to
    setDialogState(d);
  };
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
          <TitleBar project={project} />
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
          onFinish={(setup) => createConfigured(setup)}
          onCancel={() => setDialog(null)}
          onDone={() => setDialog(null)}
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
