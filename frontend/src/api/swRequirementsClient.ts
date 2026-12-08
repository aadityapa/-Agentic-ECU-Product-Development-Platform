// Software requirements in Software Design (ASPICE SWE.1). Server: app/api/sw_requirements.py (app/services/sw_requirements.py).

import type { SwPort } from "./specAnalysisClient";

export type SwrStatus = "draft" | "reviewed" | "approved";

export interface SwrRow {
  id: string; source: "generated" | "derived"; feature: string; featureCode: string; featureShort: string;
  text: string; generatedText: string; edited: boolean; parentKey: string; parentId: string; sysRef: string; parentStatus: string;
  rationale: string; type: string; asil: string; swc: string; runnable: string; periodMs: number | null; ports: SwPort[]; dem: string[];
  code: string; suspect: boolean; missingFeature?: boolean; status: SwrStatus; statusLabel: string; changed: boolean; orphan: boolean;
  reviewedBy: string; reviewedAt: string; approvedBy: string; approvedAt: string; approvedMethod: string;
}
export interface SwrFeature { code: string; short: string; name: string; asil: string; accepted: number; notGenerated: number; requirements: SwrRow[] }
export interface SwrSummary { total: number; draft: number; reviewed: number; approved: number; suspect: number; derived: number; orphan: number }
export interface SwrView {
  baselineId: string; baselineLabel: string; features: SwrFeature[]; summary: SwrSummary; empty: string;
  history: { at: string; by: string; id: string; what: string }[];
}
export interface DerivedInput { feature: string; text: string; rationale: string; swc?: string; asil?: string; type?: string }

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = "";
    try { const b = await r.json(); detail = typeof b.detail === "string" ? b.detail : ""; } catch { /* no JSON */ }
    throw new Error(detail || `Request failed (${r.status}).`);
  }
  return r.json() as Promise<T>;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/sw-requirements`;
const send = (url: string, method: string, body?: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }).then((r) => json<SwrView>(r));

export const swRequirementsClient = {
  get: (id: string) => fetch(base(id)).then((r) => json<SwrView>(r)),
  edit: (id: string, swr: string, text: string, rationale?: string) => send(`${base(id)}/${encodeURIComponent(swr)}`, "PUT", { text, rationale }),
  addDerived: (id: string, d: DerivedInput) => send(`${base(id)}/derived`, "POST", d),
  remove: (id: string, swr: string) => fetch(`${base(id)}/${encodeURIComponent(swr)}`, { method: "DELETE" }).then((r) => json<SwrView>(r)),
  review: (id: string, ids: string[] | null) => send(`${base(id)}/review`, "POST", { ids }),
  approve: (id: string, ids: string[] | null, who: { password?: string; name?: string }) => send(`${base(id)}/approve`, "POST", { ids, ...who }),
  reopen: (id: string, ids: string[]) => send(`${base(id)}/reopen`, "POST", { ids }),
  exportUrl: (id: string, format: "pdf" | "docx") => `${base(id)}/export?format=${format}`,
};
