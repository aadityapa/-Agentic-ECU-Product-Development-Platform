// IDE Workspace & Build: the server side is backend/app/api/ide.py.
// K-Stack's licence and module catalogue are read here, in the browser, from K-Stack's local agent
// (the server cannot reach the engineer's PC) and reported to the server.

import { KStackAgent } from "./kstackAgent";

export interface ToolRow {
  id: string; label: string; found: boolean; path: string; version: string; source: string;
  supported: { min?: string; max?: string }; rangeText: string; status: "ok" | "old" | "new" | "missing" | "unknown";
}
export interface IdeRow extends ToolRow { toolchains: ToolRow[] }
export interface Installations { at: string; computer: string; ides: IdeRow[]; hosted: boolean; todo: string }

export interface LicenseState { state: "licensed" | "evaluation" | "not-licensed" | "unknown"; daysLeft: number | null; message: string }
export interface ModuleRow {
  name: string; reasons: string[]; origin: "base" | "signals" | "manual"; removed: boolean;
  where: "kstack" | "not-licensed" | "outside"; inBuild?: boolean; why?: string;
  license?: LicenseState;
  static?: { path: string; shown: string; version: string; ar: string };
  config?: { path: string; files: number; at: string; shown: string };
  versionCheck?: { status: "ok" | "warn" | "error" | "unknown"; text: string };
  provider?: { kind: "wrapper" | "cdd" | "import"; folder?: string; sdk?: string } | null;
}
export interface Blocker { module: string; kind: "version" | "license" | "provider" | "dependency"; text: string }
export interface Mismatch { kind: "add" | "remove" | "sync"; module: string; text: string; action: string }
export interface ModulesView {
  modules: ModuleRow[]; blockers: Blocker[]; mismatches: Mismatch[];
  license: { state: "online" | "grace" | "offline" | "unchecked"; text: string; checkedAt: string; graceUntil: string; graceHours: number };
  catalogRead: boolean; catalogAt: string; kstackModules: string[]; kstackRoot: string; sdk: string;
}
export interface IncludeRow { path: string; kind: "auto" | "manual"; new: boolean; origin: string }
export interface IncludesView {
  paths: IncludeRow[]; pending: string[]; kstackNew: string[]; duplicates: Record<string, string[]>;
  defines: string[]; autoInclude: boolean; inSync: boolean;
}
export interface FileNode {
  path: string; name: string; type: "dir" | "file"; origin: string; excluded: boolean; protected: boolean;
  movable: boolean; depth: number; linked: boolean; target?: string; files?: number;
}
export interface FilesView { nodes: FileNode[]; truncated: boolean; root: string; genRel: string; name: string; result?: unknown }
export interface Problem { severity: "error" | "warning" | "info"; file: string; line: number; message: string; code: string; source: "K-Stack" | "SWC" | "App" }
export interface MemoryRow { name: string; used: number; total: number }
export interface BuildSummary {
  id: string; at: string; status: "running" | "passed" | "failed" | "cancelled"; configuration: string; toolchain: string;
  ide: string; clean: boolean; seconds: number; errors: number; warnings: number; outputs: string[]; outputDir: string;
}
export interface BuildResult extends BuildSummary { running: boolean; problems?: Problem[]; memory?: MemoryRow[]; log?: string[] }
export interface ReadyItem { label: string; state: "ok" | "warn" | "error"; detail: string }
export interface IdeView {
  settings: { ide: string; toolchain: string; configuration: "Debug" | "Release"; folder: string; copyStatic: boolean; autoInclude: boolean };
  ides: { id: string; label: string; toolchains: { id: string; label: string }[] }[];
  mcu: string; projectName: string;
  workspace: { state: "Up to date" | "Update needed" | "Not created"; at: string; from: string; exists: boolean };
  includes: IncludesView; modules: ModulesView;
  ready: { items: ReadyItem[]; blockers: string[]; canBuild: boolean };
  installations: Installations;
  build: { running: boolean; current: string; last: BuildSummary | null; history: BuildSummary[] };
  hosted: boolean;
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

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/ide`;

export const ideClient = {
  view: (id: string) => call<IdeView>(base(id)),
  settings: (id: string, s: Partial<IdeView["settings"]>) => call<IdeView>(`${base(id)}/settings`, { method: "PUT", json: s }),
  update: (id: string) => call<IdeView>(`${base(id)}/update`, { method: "POST" }),
  modules: (id: string) => call<ModulesView>(`${base(id)}/modules`),
  setModules: (id: string, edit: { add?: string[]; remove?: string[]; restore?: string[] }) =>
    call<ModulesView>(`${base(id)}/modules`, { method: "PUT", json: edit }),
  provider: (id: string, module: string, kind: string | null) =>
    call<ModulesView>(`${base(id)}/modules/${encodeURIComponent(module)}/provider`, { method: "PUT", json: { kind } }),
  license: (id: string, report: { reached: boolean; product?: unknown; modules?: unknown }) =>
    call<ModulesView>(`${base(id)}/license`, { method: "POST", json: report }),
  catalog: (id: string, report: unknown) => call<ModulesView>(`${base(id)}/catalog`, { method: "POST", json: report }),
  files: (id: string) => call<FilesView>(`${base(id)}/files`),
  upload: (id: string, folder: string, files: { name: string; file: Blob }[]) => {
    const fd = new FormData();
    fd.append("folder", folder);
    files.forEach((f) => fd.append("files", f.file, f.name));
    return call<FilesView>(`${base(id)}/files`, { method: "POST", body: fd });
  },
  newFolder: (id: string, parent: string, name: string) => call<FilesView>(`${base(id)}/files/folder`, { method: "POST", json: { parent, name } }),
  move: (id: string, src: string, dst: string) => call<FilesView>(`${base(id)}/files/move`, { method: "POST", json: { src, dst } }),
  exclude: (id: string, path: string, excluded: boolean) => call<FilesView>(`${base(id)}/files/exclude`, { method: "POST", json: { path, excluded } }),
  setIncludes: (id: string, b: { manual?: string[]; defines?: string[]; autoInclude?: boolean }) =>
    call<IncludesView>(`${base(id)}/includes`, { method: "PUT", json: b }),
  syncIncludes: (id: string) => call<IncludesView>(`${base(id)}/includes/sync`, { method: "POST" }),
  build: (id: string, configuration?: string) => call<BuildSummary & { commands: string[][] }>(`${base(id)}/build`, { method: "POST", json: { configuration } }),
  result: (id: string, buildId: string, offset = 0) => call<BuildResult>(`${base(id)}/build/${encodeURIComponent(buildId)}?offset=${offset}`),
  streamUrl: (id: string, buildId: string, offset = 0) => `${base(id)}/build/${encodeURIComponent(buildId)}/stream?offset=${offset}`,
  cancel: (id: string) => call<{ cancelled: boolean }>(`${base(id)}/build/cancel`, { method: "POST" }),
  clean: (id: string) => call<{ removed: boolean; folder: string; message: string }>(`${base(id)}/clean`, { method: "POST" }),
  open: (id: string) => call<{ ok: boolean; message: string }>(`${base(id)}/open`, { method: "POST" }),
  installations: () => call<Installations>("/api/ide/installations"),
  scan: () => call<Installations>("/api/ide/installations/scan", { method: "POST" }),
  setPath: (toolId: string, path: string) => call<Installations>("/api/ide/path", { method: "PUT", json: { id: toolId, path } }),
};

export interface KStackStatus { connected: boolean; version: string; text: string }

/** Read K-Stack's licence and module catalogue through its local agent and report them to the server.
 *  Called when the tab opens and before every build. K-Stack not reachable: reported as "not reached",
 *  so the server applies its offline grace period. */
export async function checkKStack(projectId: string, agent: Pick<KStackAgent, "detect" | "get"> = new KStackAgent(), part = ""):
  Promise<{ status: KStackStatus; modules: ModulesView | null }> {
  const hello = await agent.detect();
  if (!hello) {
    const modules = await ideClient.license(projectId, { reached: false }).catch(() => null);
    return { status: { connected: false, version: "", text: "Not connected" }, modules };
  }
  let product: unknown = hello.license ?? { valid: hello.licensed };
  let reached = true;
  try { product = await agent.get("/api/license"); } catch { reached = hello.paired ? false : true; }
  let modules = await ideClient.license(projectId, { reached, product }).catch(() => null);
  if (hello.paired) {
    try {
      const catalog = await agent.get<{ layer: string; modules: unknown[] }[]>("/api/modules/catalog");
      let deviceModules: unknown[] = [];
      if (part) {
        try { deviceModules = ((await agent.get<{ modules?: unknown[] }>(`/api/devices/${encodeURIComponent(part)}`)).modules ?? []); } catch { deviceModules = []; }
      }
      modules = await ideClient.catalog(projectId, { part, catalog, deviceModules, generator: hello.version }).catch(() => modules);
    } catch { /* the catalogue stays as last read */ }
  }
  return { status: { connected: true, version: hello.version, text: hello.paired ? "Connected" : "Running, not paired" }, modules };
}

export function kb(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

export function hhmm(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toTimeString().slice(0, 5);
}
