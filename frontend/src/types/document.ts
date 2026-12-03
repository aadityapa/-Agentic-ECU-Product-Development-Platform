// Phase 3 document contract — mirrors backend app/models/document.py.

export type DocumentStatus = "imported" | "extracted" | "error";
export type DocumentKind = "file" | "manual";

export interface SourceRef {
  page?: number | null;
  sheet?: string | null;
  row?: number | null;
  paragraph?: number | null;
}

export interface ExtractedUnit {
  id: string;
  docId: string;
  kind: string;
  sourceRef: SourceRef;
  content: string;
}

export interface EcuDocument {
  id: string;
  projectId: string;
  filename: string;
  kind: DocumentKind;
  mimeType?: string | null;
  sizeBytes: number;
  sha256: string;
  version: number;
  importedAt: string;
  importedBy?: string | null;
  status: DocumentStatus;
  unreadableNote?: string | null;
  unitCount: number;
}
