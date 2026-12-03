// Phase 6 validation contract — mirrors backend app/models/issue.py.

import type { SourceRef } from "./document";

export type Severity =
  | "blocker"
  | "critical"
  | "major"
  | "minor"
  | "info"
  | "assumption";

export type ResolutionAction =
  | "open"
  | "accepted_recommendation"
  | "modified"
  | "deferred"
  | "ignored"
  | "accepted_risk";

export interface Resolution {
  action: ResolutionAction;
  justification?: string | null;
  response?: string | null;
  at?: string | null;
  by?: string | null;
}

export interface ValidationIssue {
  id: string;
  ruleId: string;
  severity: Severity;
  description: string;
  why: string;
  recommendation: string;
  options: string[];
  affectedStatementIds: string[];
  sourceRefs: SourceRef[];
  resolution: Resolution;
}
