// Phase 7 requirement contract — mirrors backend app/models/requirement.py.

export type ReqGroup = "system" | "hardware" | "software";
export type Priority = "high" | "medium" | "low";
export type ApprovalStatus = "draft" | "approved" | "rejected";

export interface ChangeEntry {
  at: string;
  change: string;
  by?: string | null;
}

export interface Requirement {
  id: string;
  group: ReqGroup;
  title: string;
  statement: string;
  type: string;
  priority: Priority;
  rationale: string;
  source: string[];
  assumptions: string[];
  safetyClass: string;
  securityRelevant: boolean;
  verificationMethod: string;
  acceptanceCriteria: string;
  parentId?: string | null;
  childIds: string[];
  relatedArchId?: string | null;
  changeHistory: ChangeEntry[];
  approvalStatus: ApprovalStatus;
  sourceStatementId?: string | null;
}

export interface RequirementPatch {
  title?: string;
  statement?: string;
  priority?: Priority;
  rationale?: string;
  acceptanceCriteria?: string;
  safetyClass?: string;
}
