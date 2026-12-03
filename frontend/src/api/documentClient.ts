// Document import client (Phase 3). Uploads go to the backend, which stores the
// original untouched and extracts content. The browser never parses untrusted
// files itself.

import type { EcuDocument, ExtractedUnit } from "../types/document";
import type { Project } from "../types/project";

const BASE = "/api";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const documentClient = {
  list(projectId: string): Promise<EcuDocument[]> {
    return fetch(`${BASE}/projects/${projectId}/documents`).then((r) =>
      json<EcuDocument[]>(r),
    );
  },

  upload(projectId: string, files: FileList | File[]): Promise<EcuDocument[]> {
    const fd = new FormData();
    Array.from(files).forEach((f) => fd.append("files", f));
    return fetch(`${BASE}/projects/${projectId}/documents`, {
      method: "POST",
      body: fd,
    }).then((r) => json<EcuDocument[]>(r));
  },

  createManual(projectId: string, text: string, title?: string): Promise<EcuDocument> {
    return fetch(`${BASE}/projects/${projectId}/requirements/manual`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, title: title ?? null }),
    }).then((r) => json<EcuDocument>(r));
  },

  units(projectId: string, docId: string): Promise<ExtractedUnit[]> {
    return fetch(`${BASE}/projects/${projectId}/documents/${docId}/units`).then(
      (r) => json<ExtractedUnit[]>(r),
    );
  },

  // Spec opening behavior: importing auto-creates a (draft) project.
  importCreate(
    files: FileList | File[],
  ): Promise<{ project: Project; documents: EcuDocument[]; autoCreated: boolean }> {
    const fd = new FormData();
    Array.from(files).forEach((f) => fd.append("files", f));
    return fetch(`${BASE}/import`, { method: "POST", body: fd }).then((r) =>
      json<{ project: Project; documents: EcuDocument[]; autoCreated: boolean }>(r),
    );
  },

  // "Create Requirements Manually": type requirements, auto-create the project.
  manualCreate(
    text: string,
    name?: string,
  ): Promise<{ project: Project; documents: EcuDocument[]; autoCreated: boolean }> {
    return fetch(`${BASE}/import-manual`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, name: name ?? null }),
    }).then((r) =>
      json<{ project: Project; documents: EcuDocument[]; autoCreated: boolean }>(r),
    );
  },
};
