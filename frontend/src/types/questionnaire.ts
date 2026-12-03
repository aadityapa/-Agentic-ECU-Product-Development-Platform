// Phase 5 questionnaire contract — mirrors backend app/models/questionnaire.py.

export type Provenance =
  | "source_derived"
  | "ai_recommendation"
  | "user_entered"
  | "default"
  | "assumption"
  | "unknown";

export type FieldType = "text" | "number" | "boolean" | "select" | "multiselect";

export interface ShowIf {
  fieldId: string;
  equals: unknown;
}

export interface QuestionField {
  id: string;
  section: string;
  label: string;
  type: FieldType;
  value: unknown;
  options: string[];
  provenance: Provenance;
  confidence?: number | null;
  source?: string | null;
  showIf?: ShowIf | null;
  deferred: boolean;
}

export interface Questionnaire {
  projectId: string;
  fields: QuestionField[];
}

export interface FieldUpdate {
  id: string;
  value: unknown;
  provenance: Provenance;
  deferred?: boolean;
}
