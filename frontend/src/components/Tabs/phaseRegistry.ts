// The project's structure: six phases, each with its areas, in the order the work goes.
// An area is either an existing screen of the studio (shown unchanged) or a new one
// that is not built yet (a placeholder). The old tab ids stay valid: each opens its area,
// so a saved tab, a wizard "open the IDE tab" or a link inside a screen still lands right.

import type { Project, WorkflowStageState } from "../../types/project";

export type PhaseId = "config" | "syseng" | "swdesign" | "hwdesign" | "vv" | "status";

export interface AreaDef {
  id: string;
  label: string;
  /** one line for the overview card and the placeholder */
  desc: string;
  phase: PhaseId;
  /** an existing screen of the studio, or one still to be built */
  kind: "existing" | "new";
  icon: string;
  /** the studio tab whose availability (and workflow stage) the area follows; none = always open */
  tab?: string;
  /** shared by every project, not this project's own */
  global?: boolean;
}

export interface PhaseDef {
  id: PhaseId;
  label: string;
  desc: string;
  /** the workflow stages counted for this phase's progress */
  stages: string[];
}

export const PHASES: PhaseDef[] = [
  { id: "config", label: "Project Configuration", desc: "The project itself: name, domain and ECU, and the AI agent with who may use it.", stages: [] },
  { id: "syseng", label: "System Engineering", desc: "From the requirement documents to a finalized set of signals, a board and a system configuration.", stages: ["requirements"] },
  { id: "swdesign", label: "Software Design", desc: "The development environment, the software requirements, the software architecture, K-Stack configuration, the build, and the software release.", stages: ["clarifications", "architecture", "build"] },
  { id: "hwdesign", label: "Hardware Design", desc: "The ECU hardware: architecture, circuits, schematic, PCB and bill of materials.", stages: [] },
  { id: "vv", label: "Validation & Verification", desc: "The test bench, the test specification and its automation, runs and the delivery report.", stages: ["simulation", "reports"] },
  { id: "status", label: "Project Status Report", desc: "Where the project stands: summary, milestones, risks and issues, and the report.", stages: [] },
];

export const AREAS: AreaDef[] = [
  // Project Configuration
  { id: "setup", label: "Project setup", desc: "Project name, domain and ECU.", phase: "config", kind: "existing", icon: "gear", tab: "settings" },
  { id: "agent", label: "AI agent & access", desc: "Give the AI agent a task and approve its changes; models and access per engineer.", phase: "config", kind: "existing", icon: "chat", tab: "agent" },
  // System Engineering
  { id: "specs", label: "Collect system specifications", desc: "The project's specification files: add, keep, upload a new version or set obsolete; the networks it connects to.", phase: "syseng", kind: "existing", icon: "doc", tab: "requirements" },
  { id: "analysis", label: "Analysis", desc: "Every specification file with its analysis status; Re-Analysis and Sync All.", phase: "syseng", kind: "existing", icon: "pulse" },
  { id: "sync", label: "Sync", desc: "The analysed specifications synced into the project, with the ambiguities and errors to answer or skip; the reprogramming procedure and the specification questions.", phase: "syseng", kind: "existing", icon: "share" },
  { id: "sysconfig", label: "HW Signals", desc: "The hardware signals finalized: duplicates merged, then the connector and pin mapping.", phase: "syseng", kind: "existing", icon: "plug" },
  { id: "sysarch", label: "System architecture", desc: "Every feature with its inputs and outputs, flow diagram and flow chart, and the complete system overview.", phase: "syseng", kind: "existing", icon: "sitemap" },
  { id: "baseline", label: "Baseline", desc: "Freeze System Engineering as an approved baseline (SYS-BL vX.Y) in a milestone; the later phases work on it.", phase: "syseng", kind: "existing", icon: "check" },
  // Software Design
  // the very first Software Design stage, set once for the project and changed only when a tool changes; not reviewed or
  // counted in each iteration and not tied to a baseline (KARNEX, 2026-12-08 18:47 IST); IDE & Workspace and Build wait for it
  { id: "devenv", label: "Development Environment Setup", desc: "Set once for the project, not part of each iteration: the project directory, K-Stack and its version, the IDE workspace and the compiler and its version. Change it later when a tool changes.", phase: "swdesign", kind: "existing", icon: "code" },
  { id: "swspec", label: "System specification analysis", desc: "Each feature of the baseline: block diagram of its signals, its requirements to review, and the software requirement, SWC and ports each one is allocated to.", phase: "swdesign", kind: "existing", icon: "doc" },
  // ASPICE SWE.1 (KARNEX, 2026-12-08 19:45 IST): the software requirements generated from the accepted requirements, and derived ones, reviewed and approved
  { id: "swreq", label: "Software requirements", desc: "The software requirements of the baseline by feature, each traced to its system requirement, with derived ones: edited, reviewed, approved and exported as the specification.", phase: "swdesign", kind: "existing", icon: "check" },
  // the software architecture comes before K-Stack, which configures it (KARNEX, 2026-12-08 18:46 IST)
  { id: "swarch", label: "Software architecture", desc: "The ECU's layered AUTOSAR architecture: platform, software components, RTE, BSW and ARXML.", phase: "swdesign", kind: "existing", icon: "sitemap", tab: "clarifications" },
  { id: "kstack", label: "K-Stack", desc: "The K-Stack project: push the configuration, review and verify it.", phase: "swdesign", kind: "existing", icon: "layers" },
  { id: "build", label: "Build", desc: "The IDE project from K-Stack's output (BSW modules, files, include paths), kept in sync and built, with the build log, problems, memory use and history.", phase: "swdesign", kind: "existing", icon: "hammer", tab: "build" },
  { id: "release", label: "Release software", desc: "Make a release from a passed build, marked with its System Engineering baseline: files, hashes and release notes.", phase: "swdesign", kind: "existing", icon: "box" },
  { id: "flashing", label: "Flashing", desc: "Flash a released build onto the ECU through its bootloader with K-Flash.", phase: "swdesign", kind: "existing", icon: "bolt", tab: "flash" },
  // Hardware Design
  { id: "hwenv", label: "Tool and Environment Setup", desc: "Set once for the project, before the hardware is designed: the EDA tool and its version, libraries and parts, the board's form factor, design rules and export pack, and the bench for testing the board.", phase: "hwdesign", kind: "existing", icon: "gear" },
  { id: "hwspec", label: "System specification analysis", desc: "The hardware-related requirements of the baseline by feature: review them, make the hardware requirements allocated to the architecture, check them against the automotive hardware standards (ISO 26262-5, ISO 16750, ISO 7637, CISPR 25, ISO 11452, ISO 10605, AEC-Q, IEC 60529) and freeze the hardware specification.", phase: "hwdesign", kind: "existing", icon: "doc" },
  { id: "hwarch", label: "Hardware architecture", desc: "AI Hardware Architecture Specification (ASPICE HWE.1 / HWE.2): MCU choice, I/O sizing, block diagram, interfaces, power modes, safety, traceability.", phase: "hwdesign", kind: "existing", icon: "cube" },
  { id: "circuit", label: "Circuit design", desc: "Input conditioning, output drivers and protection circuits per signal.", phase: "hwdesign", kind: "existing", icon: "pulse" },
  { id: "schematic", label: "Schematic design", desc: "Schematic sheets, net list and electrical rule check from the circuit blocks.", phase: "hwdesign", kind: "existing", icon: "file" },
  { id: "pcb", label: "PCB design", desc: "Board size, stack-up, trace widths and design rules.", phase: "hwdesign", kind: "existing", icon: "stack" },
  { id: "pcblayout", label: "PCB layout", desc: "Placement floorplan and layout rules for the PCB tool.", phase: "hwdesign", kind: "existing", icon: "grid" },
  { id: "bom", label: "BOM", desc: "Bill of materials with parts, values and suppliers.", phase: "hwdesign", kind: "existing", icon: "box" },
  // Validation & Verification
  { id: "testenv", label: "Test environment", desc: "The test bench in VEH-SIM or CANoe: simulated ECUs, panels, channels and HIL wiring.", phase: "vv", kind: "existing", icon: "wave", tab: "testenv" },
  { id: "vvspec", label: "System specification analysis", desc: "Each feature of the baseline: block diagram of its signals, its requirements to review, and the test cases that verify each one.", phase: "vv", kind: "existing", icon: "doc" },
  { id: "testspec", label: "Test specification", desc: "One test specification per feature: functional, network and hardware tests.", phase: "vv", kind: "existing", icon: "check" },
  { id: "swvalidation", label: "Software validation", desc: "Test suites: the approved test cases of a baseline run on a released software, approved for execution, with each verdict, its evidence and attachments.", phase: "vv", kind: "existing", icon: "check" },
  { id: "flash", label: "Flash", desc: "Flash the build under test onto the bench or HIL ECU before a run, with K-Flash.", phase: "vv", kind: "existing", icon: "bolt", tab: "flash" },
  { id: "automation", label: "Automation", desc: "The test scripts: Python (pytest) and CAPL for CANoe.", phase: "vv", kind: "existing", icon: "code" },
  { id: "reportanalysis", label: "Report analysis", desc: "Results of the test runs: passed, failed, trends and the failing signals.", phase: "vv", kind: "new", icon: "pulse" },
  { id: "delivery", label: "Delivery report", desc: "Project summary and the complete delivery package.", phase: "vv", kind: "existing", icon: "box", tab: "reports" },
  // Project Status Report
  { id: "summary", label: "Status summary", desc: "Project overview: documents, requirements, open questions and the state of each stage.", phase: "status", kind: "existing", icon: "grid", tab: "dashboard" },
  { id: "milestones", label: "Milestones", desc: "The project's milestones with their dates, baselines, the stages working on them and open change requests.", phase: "status", kind: "existing", icon: "check" },
  { id: "risks", label: "Risks & issues", desc: "Open risks and issues with owner and due date.", phase: "status", kind: "new", icon: "shield" },
  { id: "export", label: "Report export", desc: "Export the status report for the customer or management.", phase: "status", kind: "new", icon: "share" },
];

/** The studio's earlier tab ids, and the area each now opens. */
export const TAB_TO_AREA: Record<string, string> = {
  dashboard: "summary",
  settings: "setup",
  agent: "agent",
  requirements: "specs",
  // the Hardware board & HSIS area is gone (KARNEX, 2026-12-08): the board question sits in Project setup and here
  board: "specs",
  // the ECU breakdown, its platform and the AUTOSAR architecture belong to Software Design (KARNEX, 2026-12-08)
  clarifications: "swarch",
  architecture: "swarch",
  build: "build",
  // IDE & Workspace is part of Build: its tools are set in Development Environment Setup (KARNEX, 2026-12-08 18:54 IST)
  ide: "build",
  testenv: "testenv",
  simulation: "testenv",
  testing: "testspec",
  reports: "delivery",
};

export const DEFAULT_AREA = "summary";

export function areasOf(phase: PhaseId): AreaDef[] {
  return AREAS.filter((a) => a.phase === phase);
}

export type Place = { kind: "phase"; phase: PhaseDef } | { kind: "area"; area: AreaDef; phase: PhaseDef };

/** What the active tab value opens: a phase overview ("phase:<id>"), an area, or an old tab's area. */
export function resolvePlace(active: string | null | undefined): Place {
  const v = active ?? "";
  if (v.startsWith("phase:")) {
    const phase = PHASES.find((p) => p.id === v.slice(6));
    if (phase) return { kind: "phase", phase };
  }
  const id = AREAS.some((a) => a.id === v) ? v : TAB_TO_AREA[v] ?? DEFAULT_AREA;
  const area = AREAS.find((a) => a.id === id)!;
  return { kind: "area", area, phase: PHASES.find((p) => p.id === area.phase)! };
}

// Tabs the server's workflow does not list are open in every project.
const ALWAYS_OPEN = new Set(["dashboard", "settings", "agent", "ide", "build", "testenv", "flash"]);

/** Whether the area's screen can be used yet (an area whose tab the workflow still holds is locked). */
export function areaOpen(area: AreaDef, availability: Record<string, boolean> | undefined): boolean {
  if (area.kind === "new") return false;
  if (!area.tab || ALWAYS_OPEN.has(area.tab)) return true;
  return !!availability?.[area.tab];
}

export type AreaStatus = WorkflowStageState | "ready" | "locked" | "new";

export function areaStatus(area: AreaDef, project: Pick<Project, "workflow" | "tabAvailability"> | null): AreaStatus {
  if (area.kind === "new") return "new";
  if (!areaOpen(area, project?.tabAvailability)) return "locked";
  const stage = project?.workflow.find((s) => s.id === area.tab);
  return stage ? stage.state : "ready";
}

export const STATUS_TEXT: Record<AreaStatus, string> = {
  pending: "Pending", active: "In progress", done: "Done", blocked: "Blocked",
  ready: "Available", locked: "Opens later", new: "Not available yet",
};

/** Done / counted workflow stages of a phase; null when the phase has no stage the server tracks. */
export function phaseProgress(phase: PhaseDef, workflow: { id: string; state: string }[] | undefined): { done: number; total: number } | null {
  const stages = (workflow ?? []).filter((s) => phase.stages.includes(s.id));
  if (stages.length === 0) return null;
  return { done: stages.filter((s) => s.state === "done").length, total: stages.length };
}
