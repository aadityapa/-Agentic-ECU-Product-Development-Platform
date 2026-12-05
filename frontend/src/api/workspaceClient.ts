// Project folder, tool choice, DBC inputs and the K-Stack hand-over.
const BASE = "/api";

export interface ToolOption {
  id: string;
  label: string;
  path: string;
  found: boolean;
  vendors: string[];
  note: string;
}

export interface FolderInfo { key: string; name: string; purpose: string }

export interface WorkspaceOptions {
  defaultLocation: string;
  folders: FolderInfo[];
  kstack: ToolOption[];
  platforms: ToolOption[];
  canBrowse: boolean;
  /** The app runs on a server: project folders are folders of the engineer's own PC. */
  hosted?: boolean;
  /** PC app: what the last "Check this computer" found. */
  scanned?: unknown;
}

export interface PathCheck { ok: boolean; projectDir: string; exists: boolean; message: string }
export interface BrowseResult { path: string | null; supported: boolean; message: string }
/** One folder of the computer the app runs on ("" = the list of drives). */
export interface FolderList { path: string; parent: string | null; folders: string[]; drives: string[]; home: string; message: string }

export interface DomainSuggestion { domain: string; score: number; reason: string; ecuNos: number[] }
export interface DomainSuggestResult { name: string; suggestions: DomainSuggestion[]; provider: string }

export interface DbcFile {
  /** dbc (CAN), ldf (LIN) or cdd (diagnostics). */
  kind?: "dbc" | "ldf" | "cdd" | "other";
  services?: number;
  bitrate?: string;
  name: string;
  path: string;
  kstackPath: string;
  channel: string;
  network: string;
  nodes: string[];
  node: string;
  messages: number;
  signals: number;
  sha256: string;
  bytes: number;
}

export interface PortPinPlan {
  mcuPin: string;
  pad: string;
  signal: string;
  function: string;
  description: string;
  kind: string;
  channel: number;
  role: string;
  used: boolean;
  direction: "IN" | "OUT";
  mode: string;
  muxSignal: string;
  level: string;
  modeKnown: boolean;
  connector: string;
  label: string;
  /** Accepted on a pin whose HSIS function does not suit the signal. */
  deviation?: string;
}

export interface SyncResult { added: string[]; changed: string[]; removed: string[]; errors: string[]; at: string }

export interface GenerateResult {
  ok: boolean;
  configured: boolean;
  method?: string;
  steps?: { name: string; ok: boolean; detail: string }[];
  failed?: number;
  command: string[];
  returncode: number | null;
  generated: number;
  log: string[];
  logFile: string;
  message: string;
  at: string;
}

export interface CreatedItem { key: string; title: string; path: string; detail: string; ok: boolean }

export interface ProjectWorkspace {
  projectId: string;
  projectName: string;
  root: string;
  /** Hosted site: `root` is the server's copy, `clientRoot` the folder on the engineer's PC. */
  hosted?: boolean;
  clientRoot?: string;
  /** Hosted site: K-Stack on the engineer's PC keeps its project in the project folder's 02_KStack. */
  kstackOnPc?: boolean;
  userData: string;
  kstack: string;
  workspace: string;
  aiData: string;
  kstackExe: string;
  platformId: string;
  platformLabel: string;
  platformExe: string;
  toolchain?: Toolchain;
  kpaPath: string;
  portXmlPath: string;
  ideProjectPath: string;
  genFolder: string;
  device: Record<string, string>;
  modules: string[];
  dbcFiles: DbcFile[];
  pinsConfigured: number;
  pinsTotal: number;
  pinsToCheck: number;
  items: CreatedItem[];
  notes: string[];
  lastSync?: SyncResult | null;
  lastGenerate?: GenerateResult | null;
  genFiles?: number;
  generateConfigured?: boolean;
  /** How code is generated without you: K-Stack's command line, its buttons pressed for you, or not at all. */
  automation?: "cli" | "ui" | "none";
  createdAt: string;
  updatedAt: string;
}

/** What the wizard asks about where the project lives and which tools it uses. */
export interface ProjectSetupChoice {
  location: string;
  workspaceLocation: string;
  kstackExe: string;
  platformId: string;
  platformExe: string;
  /** Tool-chain details the engineer states for the project (step "K-Stack and IDE"). */
  workspaceVersion?: string;
  targetDevice?: string;
  /** Package of the target device, chosen from the devices K-Stack on this PC has data for. */
  devicePackage?: string;
  compiler?: string;
  compilerVersion?: string;
  sipPath?: string;
}

/** The stated tool chain as kept with the project folder. */
export interface Toolchain {
  workspaceVersion?: string;
  targetDevice?: string;
  compiler?: string;
  compilerVersion?: string;
  sipPath?: string;
}

export interface OpenToolResult { ok: boolean; message: string; command: string[] }

// ---- tier-1 peripheral settings (ADC resolution, PWM frequency …)
export interface SettingChoice { label: string; value: string }
export interface SettingField {
  id: string;
  label: string;
  type: "number" | "choice" | "text";
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  choices?: SettingChoice[];
  placeholder?: string;
  /** AUTOSAR standard name not yet seen in a K-Stack file. */
  unconfirmed?: boolean;
  help?: string;
}
export interface SettingValue {
  value: number | string;
  /** where the value shown comes from */
  source: "yours" | "kstack" | "default";
  /** ok: in the file · add: will be added · noModule / noContainer / noParam: cannot be written yet */
  status: "ok" | "add" | "noModule" | "noContainer" | "noParam";
  param: string;
  module: string;
}
export interface SettingLink {
  module: string;
  kind: string;
  options: string[];
  chosen: string;
  create: boolean;
  /** the engineer's own choice ("" = matched by the tool) */
  linked: string;
}
export interface SettingItem {
  id: string;
  key: string;
  label: string;
  detail: string;
  values: Record<string, SettingValue>;
  links: SettingLink[];
}
export interface SettingGroup {
  id: string;
  title: string;
  help: string;
  scope: string;
  fields: SettingField[];
  items: SettingItem[];
}
export interface PeripheralSettings {
  family: string;
  mcu: string;
  groups: SettingGroup[];
  notes: string[];
  kstackConfig: string;
}
export interface PeripheralSettingsSaved {
  written: number;
  files: string[];
  notes: string[];
  view: PeripheralSettings;
}

// ---- application block diagram
export interface AppSignal {
  name: string;
  via: "hw" | "can" | "lin" | "net" | "internal";
  kind?: string;
  pin?: string;
  mcu?: string;
  /** number of applications that use the signal */
  shared?: number;
  notConsidered?: boolean;
  /** What the signal is, in the document's words: description | Source: … | Data type: … */
  info?: string;
  /** "ai": not in the requirement documents, proposed for a function added in the wizard */
  origin?: "ai";
}
export interface AppState { name: string; description: string }
export interface AppTransition { id: string; source: string; target: string; condition: string; action: string }
export interface Application {
  id: string;
  name: string;
  inputs: AppSignal[];
  outputs: AppSignal[];
  note: string;
  document: string;
  where: string;
  /** The state machine the document defines for the feature, when it has one. */
  states?: AppState[];
  transitions?: AppTransition[];
  /** Requirements and preconditions the reviewer added in the wizard. */
  extra?: string[];
}
export interface ApplicationSet {
  applications: Application[];
  source: "" | "matrix" | "sections" | "ai" | "manual";
  sourceText: string;
  documents: string[];
  edited: boolean;
  aiAvailable: boolean;
}

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = r.statusText;
    try {
      const body = await r.text();
      try { detail = (JSON.parse(body) as { detail?: string }).detail ?? body; } catch { detail = body; }
    } catch { /* keep the status text */ }
    throw new Error(detail || `API ${r.status}`);
  }
  return (await r.json()) as T;
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Where K-Stack on this PC keeps the project inside the project's own folder: full paths for
 *  K-Stack, and the same places relative to the project folder (`rel`) for the browser. */
export interface KStackPlaceAnswer {
  possible: boolean;
  /** Why not: "local" (AI Studio runs on this computer), "path" (the full path is not known), "setup". */
  reason?: string;
  message?: string;
  /** With reason "path": the name of the folder chosen with Browse. */
  folder?: string;
  clientRoot?: string;
  kpa?: string; workspace?: string; input?: string; config?: string; gen?: string;
  rel?: { kpa: string; workspace: string; input: string; config: string; gen: string };
}

export const workspaceClient = {
  /** The place of the K-Stack project in the project's folder on this PC. `root`: the full path of
   *  the folder chosen with Browse, when the browser told only its name. */
  kstackPlace(projectId: string, root = ""): Promise<KStackPlaceAnswer> {
    return fetch(`${BASE}/projects/${projectId}/workspace/kstack-place`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ root }),
    }).then((r) => json<KStackPlaceAnswer>(r));
  },
  /** K-Stack on this PC works in the project folder now (or not): a save then leaves 02_KStack to it.
   *  `root`: the full path K-Stack found the project by; it is kept as the folder's place. */
  setKStackOnPc(projectId: string, owned: boolean, root = ""): Promise<ProjectWorkspace> {
    return fetch(`${BASE}/projects/${projectId}/workspace/kstack-on-pc`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ owned, root }),
    }).then((r) => json<ProjectWorkspace>(r));
  },

  applications(projectId: string): Promise<ApplicationSet> {
    return fetch(`${BASE}/projects/${projectId}/applications`).then((r) => json<ApplicationSet>(r));
  },
  rebuildApplications(projectId: string, ai = false): Promise<ApplicationSet> {
    return fetch(`${BASE}/projects/${projectId}/applications/rebuild?ai=${ai}`, { method: "POST" }).then((r) => json<ApplicationSet>(r));
  },
  saveApplications(projectId: string, applications: Application[]): Promise<ApplicationSet> {
    return fetch(`${BASE}/projects/${projectId}/applications`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ applications }),
    }).then((r) => json<ApplicationSet>(r));
  },

  peripheralSettings(projectId: string): Promise<PeripheralSettings> {
    return fetch(`${BASE}/projects/${projectId}/peripheral-settings`).then((r) => json<PeripheralSettings>(r));
  },

  savePeripheralSettings(projectId: string, values: Record<string, number | string>,
                         links: Record<string, Record<string, string>> = {}): Promise<PeripheralSettingsSaved> {
    return fetch(`${BASE}/projects/${projectId}/peripheral-settings`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values, links }),
    }).then((r) => json<PeripheralSettingsSaved>(r));
  },

  options(refresh = false): Promise<WorkspaceOptions> {
    return fetch(`${BASE}/workspace/options${refresh ? "?refresh=true" : ""}`).then((r) => json<WorkspaceOptions>(r));
  },
  folders(path: string): Promise<FolderList> {
    return fetch(`${BASE}/workspace/folders?path=${encodeURIComponent(path)}`).then((r) => json<FolderList>(r));
  },
  newFolder(parent: string, name: string): Promise<FolderList> {
    return post(`${BASE}/workspace/folders`, { parent, name }).then((r) => json<FolderList>(r));
  },
  browse(initial: string, title: string): Promise<BrowseResult> {
    return post(`${BASE}/workspace/browse`, { initial, title }).then((r) => json<BrowseResult>(r));
  },
  check(location: string, name: string): Promise<PathCheck> {
    return post(`${BASE}/workspace/check`, { location, name }).then((r) => json<PathCheck>(r));
  },
  suggestDomain(name: string, ai = false): Promise<DomainSuggestResult> {
    return post(`${BASE}/ecu-catalog/suggest-domain${ai ? "?ai=true" : ""}`, { name }).then((r) =>
      json<DomainSuggestResult>(r));
  },
  get(projectId: string): Promise<ProjectWorkspace | null> {
    return fetch(`${BASE}/projects/${projectId}/workspace`).then((r) => json<ProjectWorkspace | null>(r));
  },
  create(projectId: string, choice: ProjectSetupChoice): Promise<ProjectWorkspace> {
    return post(`${BASE}/projects/${projectId}/workspace`, choice).then((r) => json<ProjectWorkspace>(r));
  },
  setTools(projectId: string, tools: Pick<ProjectSetupChoice, "kstackExe" | "platformId" | "platformExe">): Promise<ProjectWorkspace> {
    return post(`${BASE}/projects/${projectId}/workspace/tools`, tools).then((r) => json<ProjectWorkspace>(r));
  },
  /** What the app read from the installed S32 Design Studio. */
  ideKnowledge(): Promise<{ scanned: boolean; summary: string }> {
    return fetch(`${BASE}/ide/knowledge`).then((r) => json<{ scanned: boolean; summary: string }>(r));
  },
  ideScan(): Promise<{ scanned: boolean; summary: string }> {
    return post(`${BASE}/ide/scan`, {}).then((r) => json<{ scanned: boolean; summary: string }>(r));
  },
  sync(projectId: string): Promise<ProjectWorkspace> {
    return post(`${BASE}/projects/${projectId}/workspace/sync`, {}).then((r) => json<ProjectWorkspace>(r));
  },
  generateCode(projectId: string): Promise<ProjectWorkspace> {
    return post(`${BASE}/projects/${projectId}/workspace/generate-code`, {}).then((r) => json<ProjectWorkspace>(r));
  },
  generate(projectId: string): Promise<ProjectWorkspace> {
    return post(`${BASE}/projects/${projectId}/workspace/generate`, {}).then((r) => json<ProjectWorkspace>(r));
  },
  pinmap(projectId: string): Promise<PortPinPlan[]> {
    return fetch(`${BASE}/projects/${projectId}/workspace/pinmap`).then((r) => json<PortPinPlan[]>(r));
  },
  addDbc(projectId: string, file: File, channel = ""): Promise<ProjectWorkspace> {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("channel", channel);
    return fetch(`${BASE}/projects/${projectId}/workspace/dbc`, { method: "POST", body: form }).then((r) =>
      json<ProjectWorkspace>(r));
  },
  updateDbc(projectId: string, name: string, patch: { channel?: string; node?: string }): Promise<ProjectWorkspace> {
    const q = new URLSearchParams();
    if (patch.channel) q.set("channel", patch.channel);
    if (patch.node !== undefined) q.set("node", patch.node);
    return fetch(`${BASE}/projects/${projectId}/workspace/dbc/${encodeURIComponent(name)}?${q}`, { method: "PATCH" })
      .then((r) => json<ProjectWorkspace>(r));
  },
  removeDbc(projectId: string, name: string): Promise<ProjectWorkspace> {
    return fetch(`${BASE}/projects/${projectId}/workspace/dbc/${encodeURIComponent(name)}`, { method: "DELETE" })
      .then((r) => json<ProjectWorkspace>(r));
  },
  open(projectId: string, target: "kstack" | "ide" | "folder"): Promise<OpenToolResult> {
    return post(`${BASE}/projects/${projectId}/workspace/open`, { target }).then((r) => json<OpenToolResult>(r));
  },
};
