// Hardware specification (Hardware Design → System specification analysis): backend/app/api/hw_spec.py.
import type { HwAllocation } from "./specAnalysisClient";

export type HwSpecState = "" | "accepted" | "edited" | "excluded";
export interface HwSpecItem {
  id: string; kind: "requirement" | "standard" | "added"; topic: string; standard: string; text: string; source: string;
  allocation: HwAllocation[]; asil: string; type: string; note?: string; state: HwSpecState; changed: boolean;
  generated?: string; reason?: string; decided: { by: string; at: string } | null;
  /** requirement items: where it comes from (document / signal / network / board / safety), its key in the analysis, the
   *  analysis's review status and an open question's id */
  category?: string; key?: string; analysis?: string; question?: string;
}
export interface HwSpecView {
  baselineLabel: string; items: HwSpecItem[];
  counts: { total: number; requirements: number; undecided: number; accepted: number; excluded: number };
  frozen: boolean; version: string; frozenAt: string; frozenBy: string;
  changes: { id: string; kind: "added" | "changed" | "removed"; text: string; was?: string }[];
  canFreeze: boolean; why: string; asil: string;
  /** the IDs of the items still to decide */
  openIds?: string[];
  versions: { version: string; at: string; by: string; baselineLabel: string; counts: HwSpecView["counts"] }[];
}

async function call<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const headers: Record<string, string> = {};
  let body = init?.body;
  if (init?.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(init.json); }
  const r = await fetch(url, { ...init, headers, body });
  const text = await r.text();
  const data = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error((data && typeof data.detail === "string" ? data.detail : "") || r.statusText);
  return data as T;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/hw-spec`;

export const hwSpecClient = {
  view: (id: string) => call<HwSpecView>(base(id)),
  decide: (id: string, ids: string[], state: HwSpecState, text = "", reason = "") =>
    call<HwSpecView>(`${base(id)}/decide`, { method: "POST", json: { ids, state, text, reason } }),
  add: (id: string, topic: string, text: string, standard = "") => call<HwSpecView>(`${base(id)}/items`, { method: "POST", json: { topic, text, standard } }),
  remove: (id: string, iid: string) => call<HwSpecView>(`${base(id)}/items/${encodeURIComponent(iid)}`, { method: "DELETE" }),
  freeze: (id: string) => call<HwSpecView>(`${base(id)}/freeze`, { method: "POST" }),
};
