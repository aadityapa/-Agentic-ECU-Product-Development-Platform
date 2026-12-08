// Tool and Environment Setup (Hardware Design): the server side is backend/app/api/hw_env.py.

export interface Connector { name: string; kind?: string; edge?: string; note?: string; source?: string }
export interface Instrument { role: string; model: string; connection: string; address: string; status: string }
export interface SoftwareRow { id?: string; name: string; version: string }
export interface BringUp { check: string; limit: string; instruments: string; source?: string }

export interface HwEnvSettings {
  edaTool: string; edaVersion: string; edaLicense: string; edaProject: string; hwFolder: string;
  symbolLib: string; footprintLib: string; modelLib: string; partsSource: string;
  automotiveOnly: boolean; needFootprint3d: boolean; secondSource: boolean;
  outline: string; outlinePreset: string; outlineFile: string; width: string; height: string; thickness: string;
  layers: string; copper: string; holes: string; connectors: Connector[];
  dfmProfile: string; ipcClass: string; minTrack: string; minGap: string; minDrill: string; hvClearance: string;
  exports: string[]; exportFolder: string;
  instruments: Instrument[]; software: SoftwareRow[]; bringup: BringUp[];
}
export type HwEnvDraft = Partial<HwEnvSettings>;
export interface HwEnvChange { field: string; label: string; old: string; new: string }
export interface HwEnvEntry { id: string; at: string; by: string; changes: HwEnvChange[]; fingerprint: string }
export interface HwEnvCheck { level: "ok" | "warn" | "error"; text: string }
/** A licence as the tool's own licence files show it (Altium: the .alf files), read without starting the tool. */
export interface ToolLicense { state: "licensed" | "expired" | "managed by Altium" | "unknown"; type: string; expiry: string; files: string[]; text: string }
export interface HwScanTool {
  id: string; kind: string; label: string; status: "found" | "missing" | "not checked"; version: string; path: string; source: string;
  versionFrom?: string; license?: ToolLicense;
}
export interface HwScan {
  at: string; hosted: boolean; tools: HwScanTool[];
  python: { python?: string; pyvisa?: string; resources?: string[]; visaError?: string };
}
export interface HilSummary { answered: boolean; hil: boolean | null; system: string; mapped: number; unmapped: number; tool: string }
export interface HwEnvView {
  projectName: string; created: boolean; hosted: boolean; root: string;
  configured: { configured: boolean; at: string; by: string };
  generatedAt: string; benchAt: string;
  settings: HwEnvSettings;
  folders: { name: string; exists: boolean }[]; hwFolderExists: boolean;
  choices: {
    edaTools: { id: string; label: string; project: string }[]; licenses: string[];
    partsSources: { id: string; label: string }[]; exports: { id: string; label: string }[]; outlines: string[]; roles: string[];
  };
  scan: HwScan | null;
  hil: HilSummary;
  design: { made: boolean; board: string; mcu: string; docId: string };
  checks: HwEnvCheck[];
  record: { id: string; fingerprint: string; short: string; text: string; history: HwEnvEntry[] };
  steps?: string[];
}

async function call<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const headers: Record<string, string> = {};
  let body = init?.body;
  if (init?.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(init.json); }
  const r = await fetch(url, { ...init, headers, body });
  const text = await r.text();
  const data = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error((data && (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail))) || r.statusText);
  return data as T;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/hw-env`;

export const hwEnvClient = {
  view: (id: string) => call<HwEnvView>(base(id)),
  save: (id: string, changes: HwEnvDraft) => call<HwEnvView>(base(id), { method: "PUT", json: changes }),
  bench: (id: string, changes: HwEnvDraft) => call<HwEnvView>(`${base(id)}/bench`, { method: "PUT", json: changes }),
  checkPc: (id: string) => call<HwEnvView>(`${base(id)}/check-pc`, { method: "POST" }),
  generate: (id: string) => call<HwEnvView>(`${base(id)}/generate`, { method: "POST" }),
};
