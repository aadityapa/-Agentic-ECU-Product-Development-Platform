// Phase 4 analysis contract — mirrors backend app/models/analysis.py.

import type { SourceRef } from "./document";

export type StatementFlag =
  | "duplicate"
  | "conflict"
  | "incomplete"
  | "unverifiable"
  | "ambiguous"
  | "missing_units";

export interface Statement {
  id: string;
  text: string;
  docId?: string | null;
  sourceRefs: SourceRef[];
  classification: string;
  flags: StatementFlag[];
  // AI proposal for the data a flagged requirement is missing.
  suggestion?: string | null;
}

export interface EcuAlternative {
  type: string;
  confidence: number;
}

export interface EcuIdentification {
  recommended: string | null;
  confidence: number;
  evidence: string[];
  alternatives: EcuAlternative[];
  questions: string[];
  lowConfidence: boolean;
}

export interface Clarification {
  question: string;
  suggestedAnswer: string;
  rationale?: string | null;
  userAnswer?: string | null;
}

export interface ParamSuggestion {
  fieldId: string;
  value: unknown;
  confidence: number;
  rationale?: string | null;
}

export interface AnalysisResult {
  id: string;
  projectId: string;
  createdAt: string;
  provider: string;
  model?: string | null;
  ecuIdentification: EcuIdentification;
  statements: Statement[];
  clarifications: Clarification[];
  parameters: ParamSuggestion[];
}

export interface AnalysisSummary {
  result: AnalysisResult;
  classificationCounts: Record<string, number>;
  flagCounts: Record<string, number>;
}
