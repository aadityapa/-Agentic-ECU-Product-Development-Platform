// Generate schematic in Altium (Hardware Design → Schematic design): the server side is backend/app/api/altium.py.
import type { ToolLicense } from "./hwEnvClient";

export interface AltiumReason { text: string; area: string }
export interface NetResult { net: string; state: "matched" | "missing" | "different"; missingPins: string[]; extraPins: string[] }
export interface AltiumResult {
  components: { planned: number; placed: number; missing: string[]; extra: string[] };
  nets: NetResult[]; matched: number; planned: number; extraNets: string[];
  erc: { level: "error" | "warning"; kind: string; text: string }[]; errors: number; warnings: number;
  placeholders: string[]; noPin: string[];
}
export interface AltiumRun {
  id: string; at: string; by: string; altiumVersion: string; scriptHash: string; designVersion: string; source: string; result: AltiumResult;
}
export interface AltiumView {
  gate: { ok: boolean; reasons: AltiumReason[]; hosted: boolean; altium: { version: string; path: string; license?: ToolLicense | null } };
  folder: string;
  generated: { at: string; by: string; scriptHash: string; designVersion: string; docId: string; mode: string } | null;
  plan: { sheets: string[]; components: number; nets: number; placeholders: string[]; manual: string[] } | null;
  resultsReady: boolean; runs: AltiumRun[]; steps: string[];
  done?: string[]; readback?: AltiumRun;
}
/** A refusal with its reason code ("blocked", "sheets_exist") and the reasons / sheets it names. */
export class AltiumRefusal extends Error {
  constructor(message: string, public code: string, public reasons: AltiumReason[]) { super(message); }
}

async function call<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const headers: Record<string, string> = {};
  let body = init?.body;
  if (init?.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(init.json); }
  const r = await fetch(url, { ...init, headers, body });
  const text = await r.text();
  const data = text ? JSON.parse(text) : null;
  if (!r.ok) {
    const d = data?.detail;
    if (d && typeof d === "object") throw new AltiumRefusal(d.message ?? r.statusText, d.code ?? "", d.reasons ?? []);
    throw new Error((typeof d === "string" ? d : "") || r.statusText);
  }
  return data as T;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/altium`;

export const altiumClient = {
  view: (id: string) => call<AltiumView>(base(id)),
  generate: (id: string, mode = "") => call<AltiumView>(`${base(id)}/generate`, { method: "POST", json: { mode } }),
  run: (id: string) => call<{ started: boolean; command: string }>(`${base(id)}/run`, { method: "POST" }),
  open: (id: string) => call<{ started: boolean; command: string }>(`${base(id)}/open`, { method: "POST" }),
  downloadUrl: (id: string) => `${base(id)}/download`,
  readback: (id: string, files?: File[]) => {
    if (!files?.length) return call<AltiumView>(`${base(id)}/readback`, { method: "POST" });
    const fd = new FormData();
    for (const f of files) fd.append("files", f, f.name);
    return call<AltiumView>(`${base(id)}/readback`, { method: "POST", body: fd });
  },
};
