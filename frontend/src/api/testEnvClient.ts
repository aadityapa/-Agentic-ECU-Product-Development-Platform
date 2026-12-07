// Test Environment & HIL: the server side is backend/app/api/test_env.py.

export interface Port { id: string; kinds: string[] }
export interface BusInterface { id: string; label: string; ports: Port[] }
export interface ToolLicense { state: "licensed" | "evaluation" | "not-licensed" | "unknown"; text: string; daysLeft?: number | null }
export interface TestTool {
  id: "vehsim" | "canoe" | string; label: string; vendor?: string; description?: string;
  found: boolean; path: string; version: string; source?: string; rangeText: string;
  status: "ok" | "old" | "new" | "missing" | "unknown";
  license: ToolLicense; driver?: { label: string; found: boolean; path: string } | null;
  interfaces: BusInterface[]; agent?: boolean;
}
export interface Ecu {
  key: string; name: string; channel: string; kind: string; databases: string[]; dut: boolean;
  role: "real" | "simulate"; sends: number;
}
export interface Channel {
  name: string; kind: "CAN" | "CAN FD" | "LIN" | string; bitrate: number | null; dataBitrate: number | null;
  databases: string[]; ecus: string[]; port: string; how: "auto" | "manual" | ""; options: string[]; free: boolean; note: string;
}
export interface HilOption { id: string; label: string; type: string }
export interface HilRow {
  signal: string; kind: string; type: string; need: string[]; pins: string; min: number | null; max: number | null; unit: string;
  load: number | null; options: HilOption[]; channel: string; channelType: string; control: string;
  status: "mapped" | "unmapped" | "no channel" | "conflict" | "incompatible"; note?: string;
}
export interface HilSystem { id: string; label: string; modules: { id: string; label: string; channels: number; types: string[] }[] }
export interface HilView {
  available: boolean | null; systems: HilSystem[]; note: string;
  mapping: { rows: HilRow[]; mapped: number; total: number; system: string; systemLabel: string } | null;
}
export interface FilePlan { path: string; status: "new" | "changed" | "same" | "kept" | "user" | "stale"; why?: string }
export interface CreateResult {
  preview: boolean; folder: string; files: FilePlan[]; summary: Record<string, number>;
  steps?: string[]; agent?: boolean | null; view?: TestEnvView;
}
export interface TestEnvView {
  settings: { tool: string; interface: string; hil: boolean | null; hilSystem: string };
  tools: TestTool[]; tool: TestTool | null; locked: boolean; lockReasons: string[];
  ecus: Ecu[]; counts: { ecus: number; simulated: number; real: number };
  channels: { interface: string; interfaces: BusInterface[]; channels: Channel[]; noPort: string[] };
  project: { folder: string; exists: boolean; files: number; at: string; blockers: string[] };
  hil: HilView; hosted: boolean; scannedAt: string; todo: string;
}
export interface TestEnvSettings {
  tool?: string; roles?: Record<string, "real" | "simulate">; interface?: string; ports?: Record<string, string>;
  hil?: boolean; hilSystem?: string; hilMap?: Record<string, string>;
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

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/test-env`;

export const testEnvClient = {
  view: (id: string) => call<TestEnvView>(base(id)),
  settings: (id: string, s: TestEnvSettings) => call<TestEnvView>(base(id), { method: "PUT", json: s }),
  create: (id: string, preview = false) => call<CreateResult>(`${base(id)}/create`, { method: "POST", json: { preview } }),
  buildCfg: (id: string) => call<{ started: boolean; message: string; log?: string }>(`${base(id)}/canoe/build-cfg`, { method: "POST" }),
  automap: (id: string) => call<HilView>(`${base(id)}/hil/automap`, { method: "POST" }),
  wiringUrl: (id: string, format: "xlsx" | "csv") => `${base(id)}/hil/wiring-sheet?format=${format}`,
  downloadUrl: (id: string) => `${base(id)}/download`,
  tools: () => call<{ tools: TestTool[] }>("/api/test-env/tools"),
  scan: () => call<{ tools: TestTool[] }>("/api/test-env/tools/scan", { method: "POST" }),
  setPath: (toolId: string, path: string) => call<{ tools: TestTool[] }>("/api/test-env/tools/path", { method: "PUT", json: { id: toolId, path } }),
};

export function bitrateText(b: number | null): string {
  if (!b) return "?";
  return b >= 1e6 ? `${b / 1e6} Mbit/s` : `${b / 1e3} kbit/s`;
}
