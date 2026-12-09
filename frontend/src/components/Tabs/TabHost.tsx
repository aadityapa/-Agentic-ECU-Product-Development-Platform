import { useEffect, useState, type ReactNode } from "react";
import type { Project } from "../../types/project";
import { useProject } from "../../state/projectStore";
import {
  PHASES, STATUS_TEXT, areaOpen, areasOf, resolvePlace,
  type AreaDef, type AreaStatus, type PhaseDef,
} from "./phaseRegistry";
import { SetupWizard, STEP_LABEL, type SetupFacts, type StepId } from "../Wizard/SetupWizard";
import { ProjectSetupSummary } from "./ProjectSetupSummary";
import { ProjectAgentSettingsCard } from "../Agent/AgentModelField";
import { ecuSelectClient } from "../../api/ecuSelectClient";
import { projectClient } from "../../api/projectClient";
import { DomainDialog } from "../DomainDialog";
import { STEP_AREA, keepSetup, loadSetupMode, stepsIn, type SetupMode } from "./setupSteps";
import { measureArea, measuredStatus, percent, phaseMeasure, type Measure, type MeasureInput, type ProgressData } from "./areaMeasures";
import { Icon } from "../Icon";
import { Dashboard } from "../Tabs/Dashboard";
import { Requirements } from "../Tabs/Requirements";
import { Clarifications } from "../Tabs/Clarifications";
import { ArchitecturePage } from "../Tabs/ArchitecturePage";
import { WorkspacePanel } from "../Tabs/WorkspacePanel";
import { SwReqLayerPanel } from "../SwRequirements/SwReqLayerPanel";
import "../SpecAnalysis/specAnalysis.css";
import "../SwRequirements/swRequirements.css";
import { PeripheralSettingsPanel } from "../Tabs/PeripheralSettingsPanel";
import { SimulationPanel, ReportsPanel } from "../Tabs/LaterPhasePanels";
import { AgentPanel } from "../Agent/AgentPanel";
import { IdeWorkspacePage } from "../IdeBuild/IdeWorkspacePage";
import { DevEnvArea } from "../DevEnv/DevEnvArea";
import { HwEnvArea } from "../HwEnv/HwEnvArea";
import { HwSpecPanel } from "../HwDesign/HwSpecPanel";
import { EnvGate } from "../DevEnv/EnvGate";
import { TestEnvPage } from "../TestEnv/TestEnvPage";
import { FlashPage } from "../Flash/FlashPage";
import { ReprogrammingCard } from "../Reprogramming/ReprogrammingCard";
import { TestSpecView } from "../Wizard/TestSpecView";
import { HwDesignArea } from "../HwDesign/HwDesignArea";
import { SpecAnalysisArea, SpecQuestionsPanel } from "../SpecAnalysis/SpecAnalysisArea";
import { SwRequirementsArea } from "../SwRequirements/SwRequirementsArea";
import { BaselinePanel } from "./BaselinePanel";
import { MilestonesSection } from "./MilestonesSection";
import { StageBaselineBar } from "./StageBaselineBar";
import { SoftwareValidationArea } from "../SoftwareValidation/SoftwareValidationArea";
import { MilestonesOverview } from "./MilestonesOverview";
import { BuildBaselineChip, ReleasePanel } from "./ReleasePanel";
import type { SysStageId, StageInfo } from "./sysStages";
import "./phases.css";

// The project view: a row of six phase tabs (a phase opens its overview: one card per area), a small "‹ Phase
// overview › Area" line inside an area (the area tab row was removed, engineer 2026-12-07), and the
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
function AreaScreen({ area, project, open, settingUp }: { area: AreaDef; project: Project; open: (id: string) => void; settingUp: boolean }) {
  const av = project.tabAvailability;
  switch (area.id) {
    // the project summary (or, before the ECU is set, the ECU step) is the whole area; the old setup form is gone
    case "setup": return null;
    // the project's AI model, steps per run and agent memory live here, beside the agent itself
    case "agent": return (
      <>
        <ProjectAgentSettingsCard projectId={project.id} />
        <AgentPanel key={project.id} project={project} />
      </>
    );
    // while the project is being set up, the Requirements step above is the one place to add documents;
    // the old "Requirements input" screen is not shown under it (engineer, 2026-12-08)
    case "specs": return settingUp ? null : <Requirements project={project} />;
    // System Engineering as one chain of stages (KARNEX, 2026-12-08): Analysis, Sync and HW Signals are the set-up
    // steps above and nothing else; the AI ECU identification is gone, the ECU breakdown, its platform and the AUTOSAR
    // architecture moved to Software Design → Software architecture, Sync from K-Stack and the MCU peripherals to
    // K-Stack, the application diagram to the System architecture overview
    case "analysis": return null;
    // Sync: under the sync step, the reprogramming procedure and the questions from Software Design and V&V
    // (engineer, 2026-12-08)
    case "sync": return (
      <>
        <ReprogrammingCard key={`rp-${project.id}`} projectId={project.id} onOpenBaseline={() => open("baseline")} />
        <SpecQuestionsPanel key={project.id} projectId={project.id} />
      </>
    );
    case "sysconfig": return null;
    // System architecture: the features (with the overview) are the set-up step above and nothing else
    case "sysarch": return null;
    case "swarch": return (
      <>
        <AreaHead area={area} />
        <Clarifications project={project} />
        {av?.architecture ? <ArchitecturePage project={project} />
          : <p className="ph-note">The layered architecture opens once the platform above is confirmed.</p>}
      </>
    );
    case "baseline": return <BaselinePanel key={project.id} projectId={project.id} onOpen={open} />;
    case "milestones": return <MilestonesOverview key={project.id} projectId={project.id} onOpen={open} />;
    case "release": return <ReleasePanel key={project.id} projectId={project.id} onOpen={open} />;
    case "swreq": return (<><AreaHead area={area} /><SwRequirementsArea key={project.id} project={project} onOpenTab={open} /></>);
    case "hwspec": return <HwSpecArea key={`${project.id}-hw`} project={project} area={area} open={open} />;
    case "swspec": return (<><AreaHead area={area} /><SpecAnalysisArea key={`${project.id}-sw`} project={project} stage="swdesign" onOpenTab={open} /></>);
    case "vvspec": return (<><AreaHead area={area} /><SpecAnalysisArea key={`${project.id}-vv`} project={project} stage="vv" /></>);
    case "devenv": return <DevEnvArea key={project.id} project={project} onOpenTab={open} />;
    case "hwenv": return <HwEnvArea key={project.id} project={project} onOpenTab={open} />;
    case "kstack": return (<><AreaHead area={area} /><SwReqLayerPanel projectId={project.id} onOpenTab={open} /><WorkspacePanel project={project} /><PeripheralSettingsPanel project={project} /></>);
    // IDE & Workspace and Build wait until the development environment is set up (Project Configuration)
    // Build holds the IDE project and its build (the IDE & Workspace tab is gone: its tools are set in Development Environment Setup)
    case "ide":
    case "build": return <EnvGate projectId={project.id} open={open}><IdeWorkspacePage key={project.id} project={project} onOpenTab={open} /></EnvGate>;
    case "testenv": return (
      <>
        <TestEnvPage key={project.id} project={project} />
        {av?.simulation && <SimulationPanel project={project} />}
      </>
    );
    case "flashing": return <FlashPage key={`${project.id}-sw`} project={project} stage="swdesign" />;
    case "flash": return <FlashPage key={`${project.id}-vv`} project={project} stage="vv" />;
    case "testspec": return settingUp ? null : (
      <><AreaHead area={area} /><TestSpecView key="spec" source={{ kind: "project", projectId: project.id }} projectName={project.name} approvalProjectId={project.id} /></>
    );
    case "swvalidation": return (<><AreaHead area={area} /><SoftwareValidationArea key={project.id} project={project} /></>);
    case "automation": return (
      <><AreaHead area={area} /><TestSpecView key="auto" source={{ kind: "project", projectId: project.id }} projectName={project.name} initialTab="auto" /></>
    );
    case "delivery": return <ReportsPanel project={project} />;
    case "summary": return <Dashboard project={project} />;
    case "hwarch": case "circuit": case "schematic": case "pcb": case "pcblayout": case "bom":
      return <HwDesignArea key={`${project.id}-${area.id}`} project={project} areaId={area.id} onOpenTab={open} />;
    default: return <NewArea area={area} />;
  }
}

/** Hardware Design → System specification analysis: the hardware-related requirements of the baseline (as in Software
 *  Design) and, below them, the hardware specification made from the accepted ones, reviewed and frozen. */
function HwSpecArea({ project, area, open }: { project: Project; area: AreaDef; open: (id: string) => void }) {
  const [rev, setRev] = useState(0);
  return (
    <>
      <AreaHead area={area} />
      <SpecAnalysisArea project={project} stage="hwdesign" onChanged={() => setRev((n) => n + 1)} />
      <HwSpecPanel projectId={project.id} onOpenTab={open} refresh={rev} />
    </>
  );
}

function PhaseOverview({ phase, open, statusOf, measureOf }: {
  phase: PhaseDef; open: (id: string) => void; statusOf: (a: AreaDef) => AreaStatus; measureOf: (a: AreaDef) => Measure | null;
}) {
  return (
    <section className="ph-ov" data-testid="phase-overview">
      <header className="ph-area__head">
        <h2 className="ph-area__title">{phase.label}</h2>
        <p className="ph-area__desc">{phase.desc}</p>
      </header>
      <ul className="ph-ov__grid" aria-label={`${phase.label} areas`}>
        {areasOf(phase.id).map((a) => {
          const st = statusOf(a);
          const m = measureOf(a);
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
                {m && (
                  <span className="ph-card__prog" data-testid={`area-progress-${a.id}`}>
                    <span className="ph-card__pct">{percent(m)}%</span>
                    <span className="ph-card__basis" title={m.text}>{m.text}</span>
                    <span className="ph-card__bar" aria-hidden><i style={{ width: `${percent(m)}%` }} /></span>
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function TabHost() {
  const { project, activeTab, setActiveTab, createConfigured, refreshProject, setSetupEcu } = useProject();
  const place = resolvePlace(activeTab);
  const curPhase = place.phase.id;
  const curArea = place.kind === "area" ? place.area.id : null;

  // The set-up steps (the old wizard's) live in their areas: one SetupWizard per project, kept while the project
  // is open, shown inline in the area of the step it is on and hidden elsewhere.
  const [mode, setMode] = useState<SetupMode | null>(null);
  // bumped when a stage moves to another baseline: the area below is opened again and reads that baseline
  const [baselineRev, setBaselineRev] = useState(0);
  const [ready, setReady] = useState<Partial<Record<StepId, boolean>> | null>(null);
  const [confirmed, setConfirmed] = useState<StepId[] | null>(null);
  // what the server counted as done in this project (for the progress of every area)
  const [pdata, setPdata] = useState<ProgressData | null>(null);
  useEffect(() => {
    if (!project) { setPdata(null); return; }
    let alive = true;
    projectClient.snapshot(project.id).then((s) => { if (alive) setPdata(s?.progress ?? null); }).catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, project?.updatedAt, activeTab]);
  const [picks, setPicks] = useState<Record<string, StepId>>({});
  const [lastStep, setLastStep] = useState<StepId | null>(null);
  // the vehicle domain: asked once in a pop-up (at New project; for an older project without one, the first time
  // a step needs it), never as a step
  const [domain, setDomain] = useState("");
  const [pickedDomain, setPickedDomain] = useState<{ value: string; own: boolean } | null>(null);
  const [askDomain, setAskDomain] = useState(false);
  const [domainLater, setDomainLater] = useState(false);       // the engineer closed the pop-up: ask again only on request
  const [facts, setFacts] = useState<SetupFacts | null>(null);
  const [ecuEdit, setEcuEdit] = useState(false);               // "Change" the ECU from the project information
  // the System Engineering stages as the set-up steps work them out now (sysStages.ts)
  const [liveStages, setLiveStages] = useState<Record<SysStageId, StageInfo> | null>(null);
  useEffect(() => {
    setMode(null); setReady(null); setConfirmed(null); setPdata(null); setPicks({}); setLastStep(null);
    setDomain(""); setPickedDomain(null); setAskDomain(false); setDomainLater(false); setFacts(null); setEcuEdit(false); setLiveStages(null);
    if (!project) return;
    let alive = true;
    void loadSetupMode(project.id).then((m) => { if (alive) setMode(m); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);
  const areaUsable = place.kind === "area" && place.area.kind !== "new" && !!project && areaOpen(place.area, project.tabAvailability);
  // Project setup with its ECU set shows the project summary, not the ECU step (unless asked to change it)
  const infoShown = curArea === "setup" && areaUsable && !!ready?.ecu && !ecuEdit;
  // with the project summary shown, Project setup still asks whether the board is fixed (its board step)
  const hosted = curArea && areaUsable ? stepsIn(curArea, mode).filter((st) => !infoShown || st !== "ecu") : [];
  useEffect(() => { if (curArea !== "setup") setEcuEdit(false); }, [curArea]);
  // an area opened for the first time shows its first step not filled in yet; after that the step stays put
  useEffect(() => {
    if (!curArea || hosted.length === 0 || picks[curArea] || !ready) return;
    setPicks((p) => ({ ...p, [curArea]: hosted.find((x) => ready && !ready[x]) ?? hosted[0] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curArea, hosted.join(), !!ready]);
  const firstOpen = hosted.find((x) => ready && !ready[x]) ?? hosted[0];
  const shownStep: StepId | null = hosted.length ? (picks[curArea!] && hosted.includes(picks[curArea!]) ? picks[curArea!] : firstOpen) : null;
  useEffect(() => { if (shownStep && shownStep !== lastStep) setLastStep(shownStep); }, [shownStep, lastStep]);
  const wizardStep = shownStep ?? lastStep ?? (mode?.kind === "new" ? "domain" : "domain");
  // a step that needs the domain, on a project that has none: the pop-up, once
  const needsDomain = !!ready && ready.domain === false && !!shownStep && shownStep !== "name";
  useEffect(() => { if (needsDomain && !domainLater && !pickedDomain) setAskDomain(true); }, [needsDomain, domainLater, pickedDomain]);
  const goStep = (st: StepId) => {
    // the Domain step is not shown anywhere: going there (Back from the ECU, "Go to Domain") opens the pop-up
    if (st === "domain") { if (ready?.domain === false) setAskDomain(true); else if (mode?.kind === "new") goStep("name"); return; }
    const area = STEP_AREA[st];
    setPicks((p) => ({ ...p, [area]: st }));
    setActiveTab(area);
  };
  // progress = coverage and implementation of each area in this project (areaMeasures.ts): the server's counts,
  // with the open set-up steps' live values (steps confirmed, domain, ECU) over what it last kept
  const measureIn: MeasureInput = {
    data: pdata, workflow: project?.workflow, ecuType: project?.ecuType,
    live: mode?.kind === "new" ? { steps: confirmed ?? undefined, domain: facts ? !!facts.domain : undefined, ecu: facts ? !!facts.ecu : undefined, stages: liveStages ?? undefined }
      : liveStages ? { stages: liveStages } : null,
  };
  // the title bar shows the ECU picked in the set-up until the project itself has one (it gets it on Create)
  const setupEcuName = mode?.kind === "new" ? facts?.ecu || null : null;
  useEffect(() => { setSetupEcu(setupEcuName); }, [setupEcuName, setSetupEcu]);
  const measureOf = (a: AreaDef): Measure | null => measureArea(a, measureIn);
  const statusOf = (a: AreaDef): AreaStatus => measuredStatus(a, measureOf(a), project?.tabAvailability);
  const phasePct = (p: PhaseDef): number | null => phaseMeasure(p, measureIn);
  const stepDone = (st: StepId) => (mode?.kind === "edit" ? !!mode.selection : (confirmed ?? []).includes(st));
  const wizard = project && mode && (
    <div className="ph-setup" hidden={!shownStep} data-testid="setup-steps">
      {curArea === "setup" && domain && (
        <p className="ph-domain">Vehicle domain <strong>{domain}</strong></p>
      )}
      {hosted.length > 1 && (
        <div className="ph-steps" role="tablist" aria-label="Set-up steps">
          {hosted.map((st) => (
            <button key={st} type="button" role="tab" aria-selected={st === shownStep}
              className={`ph-step ${st === shownStep ? "is-on" : ""}`} onClick={() => setPicks((p) => ({ ...p, [curArea!]: st }))}>
              <span className={`ph-dot ph-dot--${stepDone(st) ? "done" : "pending"}`} />
              {STEP_LABEL[st]}
            </button>
          ))}
        </div>
      )}
      {mode.kind === "new" ? (
        <SetupWizard
          key={`${project.id}:new`}
          resume={{ projectId: project.id, name: project.name, draft: mode.draft }}
          onKeep={keepSetup}
          onFinish={async (r) => { const out = await createConfigured(r); setActiveTab("kstack"); return out; }}
          onCancel={() => undefined}
          onDone={(tab) => setActiveTab(tab ?? "summary")}
          inline={{ step: wizardStep, onStep: goStep, onReady: setReady, onConfirmed: setConfirmed, domain: pickedDomain, onDomain: setDomain, onFacts: setFacts, onStages: setLiveStages, area: curArea }}
        />
      ) : (
        <SetupWizard
          key={`${project.id}:edit`}
          existing={{ name: project.name, selection: mode.selection, projectId: project.id }}
          onFinish={async (r) => {
            const saved = await ecuSelectClient.confirm(project.id, r.ecuNo, r.requirement, r.variantId, r.hardware, r.custom);
            setMode({ kind: "edit", selection: saved });
            await refreshProject();
          }}
          onCancel={() => undefined}
          onDone={(tab) => setActiveTab(tab ?? "summary")}
          inline={{ step: wizardStep, onStep: goStep, onReady: setReady, onConfirmed: setConfirmed, domain: pickedDomain, onDomain: setDomain, onFacts: setFacts, onStages: setLiveStages, area: curArea }}
        />
      )}
      {askDomain && (
        <DomainDialog
          name={project.name}
          value={domain}
          onCancel={() => { setAskDomain(false); setDomainLater(true); }}
          onPick={(d, own) => { setPickedDomain({ value: d, own }); setAskDomain(false); }}
        />
      )}
    </div>
  );

  return (
    <div className="tabhost tabhost--phases">
      <nav className="phasetabs" role="tablist" aria-label="Phases" data-testid="phasebar">
        {PHASES.map((p, i) => {
          const pct = phasePct(p);
          const n = areasOf(p.id).length;
          return (
            <button key={p.id} type="button" role="tab" aria-selected={curPhase === p.id}
              className={`phasetab ${curPhase === p.id ? "is-on" : ""}`} onClick={() => setActiveTab(`phase:${p.id}`)}>
              <span className="phasetab__t"><span className="phasetab__no">{i + 1}</span><span className="phasetab__label">{p.label}</span></span>
              <small className="phasetab__sub">{n} areas · {pct === null ? "not tracked yet" : `${pct}% done`}</small>
              <span className="phasetab__bar" aria-hidden><i style={{ width: `${pct ?? 0}%` }} /></span>
            </button>
          );
        })}
      </nav>
      {place.kind === "area" && (
        <nav className="ph-crumb" aria-label="Where you are">
          <button type="button" className="ph-crumb__back" onClick={() => setActiveTab(`phase:${curPhase}`)}>
            ‹ {place.phase.label} overview
          </button>
          <span className="ph-crumb__sep" aria-hidden>›</span>
          <span className="ph-crumb__here" aria-current="page">
            <span className={`ph-dot ph-dot--${statusOf(place.area)}`} title={STATUS_TEXT[statusOf(place.area)]} />
            {place.area.label}
          </span>
        </nav>
      )}

      <div className="tabpanel" role="tabpanel" data-testid="tabpanel">
        {project && place.kind === "phase" && <PhaseOverview phase={place.phase} open={setActiveTab} statusOf={statusOf} measureOf={measureOf} />}
        {project && infoShown && <ProjectSetupSummary name={project.name} facts={facts} onChangeEcu={() => { setEcuEdit(true); setPicks((p) => ({ ...p, setup: "ecu" })); }} />}
        {wizard}
        {project && infoShown && <MilestonesSection key={project.id} projectId={project.id} />}
        {project && areaUsable && (curPhase === "hwdesign" || curPhase === "swdesign" || curPhase === "vv") && curArea !== "devenv" && curArea !== "hwenv" && (
          <StageBaselineBar key={`${project.id}:${curPhase}`} projectId={project.id} stage={curPhase} onOpenBaseline={() => setActiveTab("baseline")}
            onChanged={() => setBaselineRev((n) => n + 1)} />
        )}
        {project && areaUsable && (curArea === "build" || curArea === "ide") && (
          <BuildBaselineChip key={`${project.id}:build`} projectId={project.id} onOpen={setActiveTab} />
        )}
        {project && place.kind === "area" && (
          place.area.kind === "new" ? <NewArea area={place.area} />
            : !areaOpen(place.area, project.tabAvailability) ? <LockedArea area={place.area} />
              : <AreaScreen key={`${place.area.id}:${baselineRev}`} area={place.area} project={project} open={setActiveTab} settingUp={mode?.kind === "new"} />
        )}
      </div>
    </div>
  );
}

