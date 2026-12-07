import { useProject } from "../../state/projectStore";
import { TAB_DEFS, groupedVisibleTabs, visibleTabs } from "./tabRegistry";
import { Icon } from "../Icon";
import { Dashboard } from "../Tabs/Dashboard";
import { ProjectSetupForm } from "../Tabs/ProjectSetupForm";
import { Requirements } from "../Tabs/Requirements";
import { Clarifications } from "../Tabs/Clarifications";
import { ArchitecturePage } from "../Tabs/ArchitecturePage";
import { BuildPage } from "../Tabs/BuildPage";
import { SimulationPanel, ReportsPanel } from "../Tabs/LaterPhasePanels";
import { AgentPanel } from "../Agent/AgentPanel";
import { IdeWorkspacePage } from "../IdeBuild/IdeWorkspacePage";
import { TestEnvPage } from "../TestEnv/TestEnvPage";
import { FlashPage } from "../Flash/FlashPage";

// Signature layout: a grouped engineering-pipeline navigation rail on the left
// (with icons + live stage status) and the active panel on the right.
// Trimmed flow: legacy HW/SW/SWC/BSW/MCAL/Configuration/Code/Testing/Safety/
// Security/Traceability panels are folded into Clarifications -> Architecture
// -> Build and are no longer routed here.
export function TabHost() {
  const { project, activeTab, setActiveTab } = useProject();
  const flat = visibleTabs(project?.tabAvailability);
  const groups = groupedVisibleTabs(project?.tabAvailability);
  const active =
    TAB_DEFS.find((t) => t.id === activeTab && flat.some((v) => v.id === t.id)) ??
    flat[0];

  const stageState: Record<string, string> = {};
  project?.workflow.forEach((s) => (stageState[s.id] = s.state));

  const CONTENT_IDS = [
    "dashboard", "settings", "requirements", "clarifications", "architecture",
    "build", "ide", "testenv", "flash", "simulation", "reports", "agent",
  ];

  return (
    <div className="tabhost">
      <aside className="rail">
        <nav className="tabstrip" role="tablist" data-testid="tabstrip">
          {groups.map((g) => (
            <div className="rail__group" key={g.id}>
              <div className="rail__grouplabel">{g.label}</div>
              {g.tabs.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={active?.id === t.id}
                  className={`navitem ${active?.id === t.id ? "is-active" : ""}`}
                  onClick={() => setActiveTab(t.id)}
                >
                  <span className="navitem__icon"><Icon name={t.icon} /></span>
                  <span className="navitem__label">{t.label}</span>
                  {stageState[t.id] && (
                    <span className={`navitem__dot navitem__dot--${stageState[t.id]}`} />
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <div className="tabpanel" role="tabpanel" data-testid="tabpanel">
        {active && project && active.id === "dashboard" && <Dashboard project={project} />}
        {active && project && active.id === "settings" && <ProjectSetupForm project={project} />}
        {active && project && active.id === "requirements" && <Requirements project={project} />}
        {active && project && active.id === "clarifications" && <Clarifications project={project} />}
        {active && project && active.id === "architecture" && <ArchitecturePage project={project} />}
        {active && project && active.id === "build" && <BuildPage project={project} />}
        {active && project && active.id === "ide" && <IdeWorkspacePage key={project.id} project={project} onOpenTab={setActiveTab} />}
        {active && project && active.id === "testenv" && <TestEnvPage key={project.id} project={project} />}
        {active && project && active.id === "flash" && <FlashPage key={project.id} project={project} />}
        {active && project && active.id === "simulation" && <SimulationPanel project={project} />}
        {active && project && active.id === "reports" && <ReportsPanel project={project} />}
        {active && project && active.id === "agent" && <AgentPanel key={project.id} project={project} />}
        {active && !CONTENT_IDS.includes(active.id) && (
          <div className="placeholder">
            <h2 className="placeholder__title">{active.label}</h2>
            <p className="placeholder__hint">{active.hint}</p>
            {active.phase > 1 ? (
              <span className="placeholder__phase">Arrives in Phase {active.phase}</span>
            ) : (
              <span className="placeholder__phase placeholder__phase--live">Available now</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
