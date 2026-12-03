// Single source of truth for the Project contract on the frontend.
// Mirrors shared/schemas/project.schema.json and backend app/models/project.py.
// Keep these three in sync when the contract changes.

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

/** The 8 trimmed-flow tabs the workspace can display. Order matches the spec. */
// Trimmed flow: legacy HW/SW/SWC/BSW/MCAL/Comm/Diag/Safety/Security/
// Configuration/Code/Testing/Traceability tabs are folded into
// Clarifications -> Architecture -> Build.
export type TabId =
  | "dashboard"
  | "requirements"
  | "clarifications"
  | "architecture"
  | "build"
  | "simulation"
  | "reports"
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
}

export interface WorkflowStage {
  id: string;
  label: string;
  state: WorkflowStageState;
}

export interface HistoryEvent {
  at: string; // ISO-8601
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

/** Lightweight entry used by "Open Existing Project" / "Recent Projects". */
export interface ProjectSummary {
  id: string;
  name: string;
  status: ProjectStatus;
  ecuType: string | null;
  updatedAt: string;
}
