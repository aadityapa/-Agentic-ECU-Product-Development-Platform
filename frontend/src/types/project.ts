import type { ProgressData } from "../components/Tabs/areaMeasures";
// Re-exported frontend copy of the shared contract.
// Source of truth: ../../../shared/types/project.ts (kept identical).

export type ProjectStatus =
  | "draft"
  | "analyzing"
  | "in_progress"
  | "validated"
  | "error";

export type WorkflowStageState = "pending" | "active" | "done" | "blocked";

export type HistoryEventKind =
  | "created"
  | "opened"
  | "saved"
  | "renamed"
  | "status_changed"
  | "stage_changed"
  | "closed";

// Trimmed flow: legacy HW/SW/SWC/BSW/MCAL/Comm/Diag/Safety/Security/
// Configuration/Code/Testing/Traceability tabs are folded into
// Clarifications -> Architecture -> Build.
export type TabId =
  | "dashboard"
  | "requirements"
  | "clarifications"
  | "architecture"
  | "build"
  | "ide"
  | "testenv"
  | "flash"
  | "simulation"
  | "reports"
  | "agent"
  | "settings";

export type DevelopmentStandard =
  | "autosar_classic"
  | "autosar_adaptive"
  | "non_autosar"
  | "unknown";

export type Confidentiality =
  | "public"
  | "internal"
  | "confidential"
  | "restricted";

export interface ProjectSetup {
  customer: string | null;
  vehiclePlatform: string | null;
  ecuName: string | null;
  ecuType: string | null;
  description: string | null;
  vehicleSegment: string | null;
  developmentStandard: DevelopmentStandard;
  targetOS: string | null;
  microcontroller: string | null;
  compiler: string | null;
  ide: string | null;
  kstackLocation: string | null;
  outputDir: string | null;
  sourceDir: string | null;
  simulationTool: string | null;
  vcsRepo: string | null;
  confidentiality: Confidentiality;
}

export interface ProjectSnapshot {
  importedFiles: number;
  analysisStatus: string;
  identifiedEcu: string | null;
  requirementCount: number;
  openQuestions: number;
  validationStatus: string;
  architectureStatus: string;
  generationStatus: string;
  buildStatus: string;
  testStatus: string;
  latestActivity: string | null;
  /** what has really been done, per area (backend app/services/progress.py) */
  progress?: ProgressData;
}

export interface WorkflowStage {
  id: string;
  label: string;
  state: WorkflowStageState;
}

export interface HistoryEvent {
  at: string;
  kind: HistoryEventKind;
  message: string;
}

export interface Project {
  id: string;
  name: string;
  status: ProjectStatus;
  ecuType: string | null;
  createdAt: string;
  updatedAt: string;
  setup: ProjectSetup;
  workflow: WorkflowStage[];
  tabAvailability: Record<string, boolean>;
  history: HistoryEvent[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  status: ProjectStatus;
  ecuType: string | null;
  updatedAt: string;
  /** the first workflow stage not done yet ("" when all are done) */
  stage?: string;
  stagesDone?: number;
  stagesTotal?: number;
  /** every workflow stage with its state (progress per phase on the home page) */
  workflow?: WorkflowStage[];
  /** from the project's set-up, when known */
  customer?: string | null;
  mcu?: string | null;
  /** the project's phase from Project setup (RFI, RFQ, Nominated, Development, SOP, EOL; "" = not set) */
  projectStatus?: string;
  /** whose project it is: filled in for the administrator only */
  owner?: string | null;
  ownerName?: string | null;
  /** what has really been done, per area (backend app/services/progress.py) */
  progress?: ProgressData;
}
