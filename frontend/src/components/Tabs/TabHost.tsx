import type { ReactNode } from "react";
import type { Project } from "../../types/project";
import { useProject } from "../../state/projectStore";
import {
  PHASES, STATUS_TEXT, areaOpen, areaStatus, areasOf, phaseProgress, resolvePlace,
  type AreaDef, type PhaseDef,
} from "./phaseRegistry";
import { Icon } from "../Icon";
import { Dashboard } from "../Tabs/Dashboard";
import { ProjectSetupForm } from "../Tabs/ProjectSetupForm";
import { Requirements } from "../Tabs/Requirements";
import { Clarifications } from "../Tabs/Clarifications";
import { ArchitecturePage } from "../Tabs/ArchitecturePage";
import { BuildPage } from "../Tabs/BuildPage";
import { AnalysisPanel } from "../Tabs/AnalysisPanel";
import { EcuSelectPanel } from "../Tabs/EcuSelectPanel";
import { WorkspacePanel } from "../Tabs/WorkspacePanel";
import { PeripheralSettingsPanel } from "../Tabs/PeripheralSettingsPanel";
import { ApplicationDiagramPanel } from "../Tabs/ApplicationDiagramPanel";
import { SimulationPanel, ReportsPanel } from "../Tabs/LaterPhasePanels";
import { AgentPanel } from "../Agent/AgentPanel";
import { IdeWorkspacePage } from "../IdeBuild/IdeWorkspacePage";
import { TestEnvPage } from "../TestEnv/TestEnvPage";
import { FlashPage } from "../Flash/FlashPage";
import { TestSpecView } from "../Wizard/TestSpecView";
import "./phases.css";

// The project view: a phase bar along the top, a side menu grouped by phase, and the
// active area (or a phase's overview) on the right. Existing areas show the studio's
// screens as they were; new areas show what they will be, and that they are not built yet.

function AreaHead({ area, children }: { area: AreaDef; children?: ReactNode }) {
  return (
    <header className="ph-area__head">
      <h2 className="ph-area__title">{area.label}</h2>
      {area.global && <span className="ph-tag ph-tag--global" title="The Open ECU board is shared by every project">Global</span>}
      <p className="ph-area__desc">{area.desc}</p>
      {children}
    </header>
  );
}

function NewArea({ area }: { area: AreaDef }) {
  return (
    <section className="ph-new" data-testid="area-new">
      <span className="ph-new__icon" aria-hidden><Icon name={area.icon} /></span>
      <h2 className="ph-new__title">{area.label}</h2>
      <p className="ph-new__desc">{area.desc}</p>
      <span className="ph-tag ph-tag--new">Not available yet</span>
    </section>
  );
}

function LockedArea({ area }: { area: AreaDef }) {
  return (
    <section className="ph-new" data-testid="area-locked">
      <span className="ph-new__icon" aria-hidden><Icon name="lock" /></span>
      <h2 className="ph-new__title">{area.label}</h2>
      <p className="ph-new__desc">{area.desc}</p>
      <p className="ph-new__desc">This opens when the project's workflow reaches it.</p>
    </section>
  );
}

/** The existing screen(s) of an area, as they were. */
function AreaScreen({ area, project, open }: { area: AreaDef; project: Project; open: (id: string) => void }) {
  const av = project.tabAvailability;
  switch (area.id) {
    case "setup": return <ProjectSetupForm project={project} />;
    case "agent": return <AgentPanel key={project.id} project={project} />;
    case "board": return (<><AreaHead area={area} /><EcuSelectPanel project={project} /></>);
    case "specs": return <Requirements project={project} />;
    case "analysis": return (
      <>
        <AreaHead area={area} />
        <AnalysisPanel project={project} />
        {av?.clarifications ? <Clarifications project={project} />
          : <p className="ph-note">Clarifications open once the requirement analysis is done.</p>}
      </>
    );
    case "sync": return (
      <>
        <AreaHead area={area}><p className="ph-note">Sync from K-Stack is in the K-Stack panel below, beside the push.</p></AreaHead>
        <WorkspacePanel project={project} />
      </>
    );
    case "sysconfig": return (
      <>
        <AreaHead area={area}>
          <p className="ph-note">
            Pins and buses are set in the hardware set-up (Edit hardware).{" "}
            <button type="button" className="ph-link" onClick={() => open("board")}>Open Hardware board &amp; HSIS</button>
          </p>
        </AreaHead>
        <PeripheralSettingsPanel project={project} />
        <ApplicationDiagramPanel project={project} />
      </>
    );
    case "sysarch": return <ArchitecturePage project={project} />;
    case "kstack": return (<><AreaHead area={area} /><WorkspacePanel project={project} /></>);
    case "ide": return <IdeWorkspacePage key={project.id} project={project} onOpenTab={open} />;
    case "build": return <BuildPage project={project} />;
    case "testenv": return (
      <>
        <TestEnvPage key={project.id} project={project} />
        {av?.simulation && <SimulationPanel project={project} />}
      </>
    );
    case "flashing":
    case "flash": return <FlashPage key={project.id} project={project} />;
    case "testspec": return (
      <><AreaHead area={area} /><TestSpecView key="spec" source={{ kind: "project", projectId: project.id }} projectName={project.name} /></>
    );
    case "automation": return (
      <><AreaHead area={area} /><TestSpecView key="auto" source={{ kind: "project", projectId: project.id }} projectName={project.name} initialTab="auto" /></>
    );
    case "delivery": return <ReportsPanel project={project} />;
    case "summary": return <Dashboard project={project} />;
    default: return <NewArea area={area} />;
  }
}

function PhaseOverview({ phase, project, open }: { phase: PhaseDef; project: Project; open: (id: string) => void }) {
  return (
    <section className="ph-ov" data-testid="phase-overview">
      <header className="ph-area__head">
        <h2 className="ph-area__title">{phase.label}</h2>
        <p className="ph-area__desc">{phase.desc}</p>
      </header>
      <ul className="ph-ov__grid" aria-label={`${phase.label} areas`}>
        {areasOf(phase.id).map((a) => {
          const st = areaStatus(a, project);
          return (
            <li key={a.id}>
              <button type="button" className={`ph-card ph-card--${a.kind}`} onClick={() => open(a.id)}>
                <span className="ph-card__top">
                  <span className={`ph-dot ph-dot--${st}`} title={STATUS_TEXT[st]} aria-label={STATUS_TEXT[st]} role="img" />
                  <span className="ph-card__name">{a.label}</span>
                  <span className={`ph-tag ph-tag--${a.kind}`}>{a.kind === "new" ? "New" : "Existing"}</span>
                  {a.global && <span className="ph-tag ph-tag--global">Global</span>}
                </span>
                <span className="ph-card__desc">{a.desc}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function TabHost() {
  const { project, activeTab, setActiveTab } = useProject();
  const place = resolvePlace(activeTab);
  const curPhase = place.phase.id;
  const curArea = place.kind === "area" ? place.area.id : null;

  return (
    <div className="tabhost tabhost--phases">
      <nav className="phasebar" aria-label="Phases" data-testid="phasebar">
        {PHASES.map((p, i) => {
          const prog = phaseProgress(p, project?.workflow);
          return (
            <button key={p.id} type="button" className={`phasebar__item ${curPhase === p.id ? "is-on" : ""}`}
              aria-current={curPhase === p.id ? "step" : undefined} onClick={() => setActiveTab(`phase:${p.id}`)}>
              <span className="phasebar__no">{i + 1}</span>
              <span className="phasebar__label">{p.label}</span>
              {prog && <span className="phasebar__prog" title="Workflow stages done">{prog.done}/{prog.total}</span>}
            </button>
          );
        })}
      </nav>
      <div className="tabhost__body">
        <aside className="rail">
          <nav className="tabstrip" aria-label="Project areas" data-testid="tabstrip">
            {PHASES.map((p) => (
              <div className="rail__group" key={p.id} role="tablist" aria-label={p.label}>
                <button type="button" className={`rail__phase ${place.kind === "phase" && curPhase === p.id ? "is-active" : ""}`}
                  onClick={() => setActiveTab(`phase:${p.id}`)} title={`${p.label}: overview`}>
                  {p.label}
                </button>
                {areasOf(p.id).map((a) => {
                  const st = areaStatus(a, project);
                  return (
                    <button
                      key={a.id}
                      role="tab"
                      aria-selected={curArea === a.id}
                      className={`navitem ${curArea === a.id ? "is-active" : ""} ${a.kind === "new" ? "navitem--new" : ""}`}
                      onClick={() => setActiveTab(a.id)}
                    >
                      <span className="navitem__icon"><Icon name={a.icon} /></span>
                      <span className="navitem__label">{a.label}</span>
                      <span className={`ph-dot ph-dot--${st}`} title={STATUS_TEXT[st]} />
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </aside>

        <div className="tabpanel" role="tabpanel" data-testid="tabpanel">
          {project && place.kind === "phase" && <PhaseOverview phase={place.phase} project={project} open={setActiveTab} />}
          {project && place.kind === "area" && (
            place.area.kind === "new" ? <NewArea area={place.area} />
              : !areaOpen(place.area, project.tabAvailability) ? <LockedArea area={place.area} />
                : <AreaScreen area={place.area} project={project} open={setActiveTab} />
          )}
        </div>
      </div>
    </div>
  );
}

