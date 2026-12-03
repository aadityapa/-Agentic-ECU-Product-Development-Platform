// Phase 9 architecture contract — mirrors backend app/models/architecture.py.

export interface Runnable {
  name: string;
  trigger: string;
  period_ms?: number | null;
}

export interface Swc {
  id: string;
  name: string;
  purpose: string;
  responsibilities: string[];
  providedInterfaces: string[];
  requiredInterfaces: string[];
  ports: string[];
  dataElements: string[];
  runnables: Runnable[];
  events: string[];
  timing: string;
  dependencies: string[];
  diagnostics: string;
  safetyClass: string;
  resourceEstimate: string;
  testRequirements: string[];
  requirementIds: string[];
}

export interface Module {
  name: string;
  category: string;
  rationale: string;
  recommended: boolean;
}

export interface ArchDecision {
  topic: string;
  recommendation: string;
  alternatives: string[];
  tradeoff: string;
  risk: string;
  open: boolean;
}

export interface Architecture {
  projectId: string;
  createdAt: string;
  systemContext: string;
  swBoundary: string;
  communicationArch: string;
  diagnosticArch: string;
  memoryArch: string;
  modeArch: string;
  safetyArch: string;
  securityArch: string;
  bootArch: string;
  deploymentArch: string;
  swcs: Swc[];
  bsw: Module[];
  mcal: Module[];
  decisions: ArchDecision[];
  risks: string[];
  approvalStatus: "draft" | "approved";
}
