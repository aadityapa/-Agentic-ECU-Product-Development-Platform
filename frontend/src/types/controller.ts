// Phase 10 controller contract — mirrors backend app/models/controller.py.

export interface ControllerRecommendation {
  manufacturer: string;
  family: string;
  part: string;
  score: number;
  features: string[];
  reason: string;
  limitations: string[];
  alternatives: string[];
  compiler: string;
  debugger: string;
  kstackCompatible: boolean;
}

export interface ControllerCriteria {
  ecuType?: string | null;
  asil: string;
  needCan: boolean;
  needLin: boolean;
  needEth: boolean;
  security: boolean;
  flashKb?: number | null;
  ramKb?: number | null;
}

export interface ControllerResult {
  projectId: string;
  createdAt: string;
  criteria: ControllerCriteria;
  recommendations: ControllerRecommendation[];
  approvedPart?: string | null;
}
