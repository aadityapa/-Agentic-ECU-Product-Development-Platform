// Guided ECU flow types. Mirrors backend app/models/ecu_build.py.

export interface EcuItem {
  id: string;
  name: string;
  quantity?: number | null;
  detail?: string | null;
  recommended: boolean;
  selected: boolean;
  rationale?: string | null;
}

export interface EcuCategory {
  id: string;
  label: string;
  multiSelect: boolean;
  items: EcuItem[];
  manualNote: string;
}

export interface EcuExpansion {
  projectId: string;
  ecuType: string;
  segment?: string | null;
  provider: string;
  model?: string | null;
  createdAt: string;
  categories: EcuCategory[];
  confirmed: boolean;
}

// Stage 3 — refinement
export interface RefineField {
  id: string;
  label: string;
  type: "text" | "number" | "boolean" | "select";
  value?: unknown;
  options: string[];
  unit?: string | null;
  rationale?: string | null;
}

export interface RefineSegment {
  id: string;
  label: string;
  fields: RefineField[];
  manualNote: string;
}

export interface EcuRefinement {
  projectId: string;
  ecuType: string;
  provider: string;
  model?: string | null;
  createdAt: string;
  segments: RefineSegment[];
  confirmed: boolean;
}

// Stage 4 — platform + L1
export interface PlatformOption {
  id: string;
  name: string;
  kind: string;
  detail?: string | null;
  rationale?: string | null;
  recommended: boolean;
  selected: boolean;
}

export interface L1Requirement {
  id: string;
  text: string;
  category?: string | null;
}

export interface PlatformRecommendation {
  projectId: string;
  ecuType: string;
  provider: string;
  model?: string | null;
  createdAt: string;
  controllers: PlatformOption[];
  toolchain: PlatformOption[];
  l1Requirements: L1Requirement[];
  manualNote: string;
  confirmed: boolean;
}
