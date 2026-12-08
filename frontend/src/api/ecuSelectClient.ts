// ECU catalogue (150 ECUs) + Karnex Open ECU variant matching client.
const BASE = "/api";

export interface IoRequirement {
  di: number;
  ai: number;
  wss: number;
  hsOut: number;
  lsOut: number;
  hbridge: number;
  pwmOut: number;
  can: number;
  lin: number;
  ethernet: number;
  flexray: number;
  kline: number;
  specials: string[];
}

export type IoKey = Exclude<keyof IoRequirement, "specials">;

export interface RequirementEvidence { key: IoKey; label: string; value: number; quote: string; document: string; assumed: boolean }
/** One named input or output from a requirement document or load sheet. */
export interface RequirementSignal {
  id: string;
  name: string;
  kind: string;          // an I/O kind, or "other" when not recognised
  device: string;
  option: string;
  details: string;
  pin: string;           // connector pin the document asks for
  mcuPin: string;        // MCU pin the document asks for
  direction: string;
  document: string;
  quote: string;
  source: string;        // table | ai
  /** What the table states about it: type, min, max, resolution, unit, sampling, init, description. */
  spec?: Record<string, string>;
}

/** One signal of a network description: which node sends it, which receive it. */
export interface NetworkSignal { name: string; message: string; sender: string; receivers: string[] }
export interface NetworkNode { name: string; tx: number; rx: number }
/** A DBC / LDF (.kdbc / .kldf) or a communication-matrix sheet found in the documents. */
export interface NetworkDoc {
  document: string;
  where: string;
  kind: "dbc" | "ldf" | "matrix";
  bus: string;
  nodes: string[];
  nodeList: NetworkNode[];
  signals: NetworkSignal[];
  suggested: string;
  /** Matrix rows that name no node: this ECU's own inputs, outputs and internal variables. */
  local?: number;
}
/** The node this ECU is in one network description, and its Tx / Rx signals there. */
export interface NetworkChoice { document: string; where: string; bus: string; node: string; tx: string[]; rx: string[] }
/** An application (software function) the documents describe. */
export interface ScanApplication {
  name: string;
  inputs: string[];
  outputs: string[];
  /** The bus of each input / output, same order: hw | can | lin | net. Missing from older servers. */
  inputVia?: string[];
  outputVia?: string[];
  /** From a feature specification: its numbered requirements, highest ASIL, DTCs and purpose. */
  requirements?: number;
  asil?: string;
  dtcs?: number;
  purpose?: string;
  inputInfo?: string[];
  outputInfo?: string[];
  states?: { name: string; description: string }[];
  transitions?: { id: string; source: string; target: string; condition: string; action: string }[];
  note: string;
  document: string;
}
/** Something the analysis of the requirement documents asks the engineer about. */
export interface RequirementIssue {
  id: string;
  severity: "must" | "check";
  title: string;
  detail: string;
  file: string;
  feature: string;
  status: "open" | "answered" | "skipped";
  response: string;
}
/** One counted fact about the package, with the file and sheet it was counted in. */
export interface OverviewItem { group: string; label: string; value: number; source: string; note: string }
export interface DeepJob { id: string; state: "running" | "done" | "failed"; done: number; total: number; current: string; report: string; error: string; took: number }
export interface RequirementScan {
  overview?: OverviewItem[];
  /** Internal variables of this ECU: matrix rows with no node and no input/output type. */
  internals?: string[];
  networks?: NetworkDoc[];
  applications?: ScanApplication[];
  /** skipped: opened, but a kind that holds no text (a program, a video): not an error */
  documents: { name: string; ok: boolean; chars: number; error: string; skipped?: boolean }[];
  signals?: RequirementSignal[];
  requirement: Partial<Record<IoKey, number>>;
  evidence: RequirementEvidence[];
  functions: string[];
  provider: string;
}

export const IO_FIELDS: { key: IoKey; label: string }[] = [
  { key: "di", label: "Digital inputs" },
  { key: "ai", label: "Analog inputs" },
  { key: "wss", label: "Wheel-speed inputs" },
  { key: "hsOut", label: "High-side outputs" },
  { key: "lsOut", label: "Low-side outputs" },
  { key: "hbridge", label: "H-bridge channels" },
  { key: "pwmOut", label: "Analog (PWM) outputs" },
  { key: "can", label: "CAN" },
  { key: "lin", label: "LIN" },
  { key: "ethernet", label: "Ethernet" },
  { key: "flexray", label: "FlexRay" },
  { key: "kline", label: "K-Line" },
];

export interface CatalogEcu {
  no: number;
  category: string;
  name: string;
  abbr: string | null;
  primaryFunction: string;
  typicalApplication: string;
  implementationNote: string;
  priority: string;
  aliases: string[];
  requirement: IoRequirement;
}

export interface BoardPin {
  pin: string;
  signal: string;
  kind: string;
  group: string;
  order: number;
}

export interface BoardConnector {
  id: string;
  title: string;
  blocks: { prefix: string; rows: number; pins: BoardPin[] }[];
}

export interface KarnexVariant {
  id: string;
  name: string;
  tier: string;
  source: string;
  mcu: string;
  mcuVendor: string;
  mcuAssumed: boolean;
  supply: string;
  dedicated: boolean;
  /** PWM outputs have connector pins of their own (not spare motor drivers). */
  pwmDedicated?: boolean;
  resources: Record<string, number>;
  features: string[];
  notes: string[];
  connectors: BoardConnector[];
  /** MCU peripherals the board's controller offers. max is null when unknown. */
  peripherals?: BoardPeripheral[];
  /** Added from an HSIS document, not built in. */
  custom?: boolean;
  /** The board's schematic, uploaded with its HSIS (file name; GET /karnex-variants/{id}/schematic). Not read yet. */
  schematic?: string;
  /** The main crystal, when the board's HSIS states it. */
  crystal?: { hz: number; quote: string; document: string };
  /** MCU pins behind each connector channel: "kind:order" -> pins. */
  mcuMap?: Record<string, { mcuPin: string; pad: string; signal: string; function: string; direction?: string }[]>;
}

export interface HsisImport {
  variant: KarnexVariant;
  saved: boolean;
  replaces: boolean;
  pins: number;
  mcuPins: number;
  unknown: string[];
  summary: string[];
}

export interface BoardPeripheral {
  id: string;
  label: string;
  instances: string;
  help: string;
  max: number | null;
  modules: string[];
  /** where the list comes from (data sheet), and what to check */
  source?: string;
}

export interface PeripheralSetup {
  id: string;
  name: string;
  count: number;
  custom: boolean;
  note: string;
}

export interface CanChannel {
  name: string;
  bitrate: string;
  canFd: boolean;
  terminated: boolean;
  protocol: string;
}

export interface LinChannel {
  name: string;
  role: string;
  bitrate: string;
  nodes: number;
}

export interface PinSetup {
  connector: string;
  pin: string;
  kind: string;
  boardSignal: string;
  label: string;
  option: string;
}

export interface PinDeviation {
  signal: string; signalKind: string; channelKind: string; pins: string[]; mcu: string; level: "mismatch" | "caution"; note: string;
}

export type BoardMode = "" | "fixed" | "decide";

export interface HardwareSetup {
  domain: string;
  functions: string[];
  canChannels: CanChannel[];
  linChannels: LinChannel[];
  pins: PinSetup[];
  peripherals?: PeripheralSetup[];
  /** Signals accepted on pins whose HSIS function does not suit them. */
  deviations?: PinDeviation[];
  /** Signals named in the documents that the engineer left out ("Do not consider"). */
  notConsidered?: string[];
  /** The hardware signals as finalized in the wizard, with what the documents state about each:
   *  the configuration is checked against them. */
  signals?: RequirementSignal[];
  /** The board's crystal (Hz): from the HSIS or entered by the engineer; 0 when not known. */
  crystalHz?: number;
  crystalSource?: string;
  /** "Is the hardware board already fixed?": "fixed" = given; "decide" = Hardware Design picks or designs it */
  boardMode?: BoardMode;
  /** Issues from the requirement analysis, with the engineer's responses. */
  issues?: RequirementIssue[];
  /** The node this ECU is in each network description, with its Tx and Rx signals. */
  networkNodes?: NetworkChoice[];
}

export interface KnownSignal { name: string; via: string; info: string; dir: "in" | "out" }
export interface FunctionSignal { name: string; via: string; info: string; source: "document" | "ai" | "reviewer" | "changed" }
export interface FunctionIo {
  function: string; inputs: FunctionSignal[]; outputs: FunctionSignal[]; provider: string; model?: string | null;
  /** a function of the documents that the reviewer corrected: written as a reviewed specification */
  edited?: boolean; removed?: FunctionSignal[]; log?: string[]; document?: string; requirements?: string[];
  states?: { name: string; description: string }[];
  transitions?: { id: string; source: string; target: string; condition: string; action: string }[];
}
export interface UpdatedDocument { name: string; basedOn: string; note: string; content: string }
export interface FunctionSuggestion {
  ecuNo: number;
  functions: string[];
  provider: string;
  model: string | null;
}

export interface ResourceCheck {
  key: string;
  label: string;
  required: number;
  available: number;
  ok: boolean;
}

export type MatchStatus = "full" | "external" | "partial" | "not_applicable";

export interface VariantMatch {
  variantId: string;
  variantName: string;
  tier: string;
  mcu: string;
  status: MatchStatus;
  score: number;
  checks: ResourceCheck[];
  gaps: string[];
  externalNeeds: string[];
  reason: string;
  recommended: boolean;
}

export interface MatchResult {
  ecu: CatalogEcu;
  requirement: IoRequirement;
  matches: VariantMatch[];
  recommendedVariantId: string | null;
  summary: string;
}

/** An ECU the engineer described themselves. It travels with ecuNo = 0. */
export interface CustomEcu {
  name: string;
  domain: string;
  primaryFunction: string;
}

export interface EcuSelection {
  projectId: string;
  ecuNo: number;
  ecuName: string;
  category: string;
  requirement: IoRequirement;
  matches: VariantMatch[];
  recommendedVariantId: string | null;
  variantId: string;
  variantName: string;
  mcu: string;
  overridden: boolean;
  hardware: HardwareSetup;
  custom?: CustomEcu | null;
  boardMode?: BoardMode;
  confirmedAt: string;
}

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    const detail = await r.text().catch(() => r.statusText);
    throw new Error(`API ${r.status}: ${detail}`);
  }
  return (await r.json()) as T;
}

const post = (url: string, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const ecuSelectClient = {
  catalog(): Promise<CatalogEcu[]> {
    return fetch(`${BASE}/ecu-catalog`).then((r) => json<CatalogEcu[]>(r));
  },
  specials(): Promise<Record<string, string>> {
    return fetch(`${BASE}/ecu-catalog/specials`).then((r) => json<Record<string, string>>(r));
  },
  variants(): Promise<KarnexVariant[]> {
    return fetch(`${BASE}/karnex-variants`).then((r) => json<KarnexVariant[]>(r));
  },
  /** Read an HSIS document into a board; save=true stores it for every project. */
  importHsis(file: File, opts: { save: boolean; name?: string; mcu?: string; schematic?: File | null }): Promise<HsisImport> {
    const fd = new FormData();
    fd.append("file", file);
    if (opts.schematic) fd.append("schematic", opts.schematic);
    fd.append("save", opts.save ? "true" : "false");
    if (opts.name) fd.append("name", opts.name);
    if (opts.mcu) fd.append("mcu", opts.mcu);
    return fetch(`${BASE}/karnex-variants/import-hsis`, { method: "POST", body: fd }).then((r) => json<HsisImport>(r));
  },
  /** Propose a board that covers the requirement and write its HSIS document; the board joins the list. */
  designBoard(body: { name: string; ecuName: string; requirement: IoRequirement; mcu?: string; signals?: Record<string, string[]>; basedOn?: string; gaps?: string[]; baseId?: string }):
    Promise<{ variant: KarnexVariant; pins: number; replaces: boolean; fileName: string; document: string }> {
    return post(`${BASE}/karnex-variants/design`, body).then((r) => json(r));
  },
  async deleteVariant(variantId: string): Promise<void> {
    const r = await fetch(`${BASE}/karnex-variants/${encodeURIComponent(variantId)}`, { method: "DELETE" });
    if (!r.ok) throw new Error("The board could not be removed.");
  },
  suggestFunctions(ecuNo: number, custom?: CustomEcu | null): Promise<FunctionSuggestion> {
    return post(`${BASE}/ecu-catalog/${ecuNo}/functions`, custom ? { custom } : {}).then((r) =>
      json<FunctionSuggestion>(r),
    );
  },
  /** Inputs and outputs for a function the documents do not specify; document signals come back unchanged. */
  functionIo(ecuNo: number, fn: string, known: KnownSignal[], custom?: CustomEcu | null): Promise<FunctionIo> {
    return post(`${BASE}/ecu-catalog/${ecuNo}/function-io`, { function: fn, known, custom: custom ?? null }).then((r) => json<FunctionIo>(r));
  },
  /** The network and diagnostic databases among the documents, also those inside archives. */
  networkFiles(files: File[]): Promise<{ name: string; kind: "dbc" | "ldf" | "cdd"; kbit: string; content: string }[]> {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    return fetch(`${BASE}/ecu-catalog/network-files`, { method: "POST", body: fd }).then((r) => json(r));
  },
  /** New documents that record the added functions and signals; the originals are not changed. */
  updatedDocuments(files: File[], ecuName: string, additions: FunctionIo[], general: string[] = []): Promise<UpdatedDocument[]> {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    fd.append("ecuName", ecuName);
    fd.append("additions", JSON.stringify(additions));
    fd.append("general", JSON.stringify(general));
    return fetch(`${BASE}/ecu-catalog/updated-documents`, { method: "POST", body: fd }).then((r) => json<UpdatedDocument[]>(r));
  },
  /** Read requirement documents and return the I/O and network counts they state. */
  scanRequirements(files: File[], ecuName = "", fast = false,
                   onSent?: (fraction: number) => void): Promise<RequirementScan> {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    fd.append("ecuName", ecuName);
    // fast: the counts written out in the text, at once, without the AI
    if (fast) fd.append("fast", "true");
    const url = `${BASE}/ecu-catalog/scan-requirements`;
    if (!onSent || typeof XMLHttpRequest === "undefined")
      return fetch(url, { method: "POST", body: fd }).then((r) => json<RequirementScan>(r));
    // with a progress callback: XMLHttpRequest reports how much of the files has been sent
    return new Promise<RequirementScan>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", url);
      x.upload.onprogress = (e) => { if (e.lengthComputable) onSent(e.loaded / e.total); };
      x.upload.onload = () => onSent(1);
      x.onerror = () => reject(new Error("The server could not be reached."));
      x.onload = () => {
        let body: unknown = null;
        try { body = JSON.parse(x.responseText); } catch { /* not JSON */ }
        if (x.status >= 200 && x.status < 300 && body) resolve(body as RequirementScan);
        else reject(new Error((body as { detail?: string } | null)?.detail ?? `The documents could not be read (${x.status}).`));
      };
      x.send(fd);
    });
  },
  /** Deep analysis: the AI studies every document in full. Answers with a job id at once. */
  deepStart(files: File[], ecuName = ""): Promise<{ id: string }> {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    fd.append("ecuName", ecuName);
    return fetch(`${BASE}/ecu-catalog/deep-analysis`, { method: "POST", body: fd }).then((r) => json<{ id: string }>(r));
  },
  deepGet(id: string): Promise<DeepJob> {
    return fetch(`${BASE}/ecu-catalog/deep-analysis/${id}`).then((r) => json<DeepJob>(r));
  },
  match(ecuNo: number, requirement?: IoRequirement, custom?: CustomEcu | null): Promise<MatchResult> {
    return post(`${BASE}/ecu-catalog/match`, { ecuNo, requirement, custom: custom ?? undefined }).then((r) =>
      json<MatchResult>(r),
    );
  },
  get(projectId: string): Promise<EcuSelection | null> {
    return fetch(`${BASE}/projects/${projectId}/ecu-select`).then((r) =>
      json<EcuSelection | null>(r),
    );
  },
  confirm(
    projectId: string,
    ecuNo: number,
    requirement?: IoRequirement,
    variantId?: string,
    hardware?: HardwareSetup,
    custom?: CustomEcu | null,
  ): Promise<EcuSelection> {
    return post(`${BASE}/projects/${projectId}/ecu-select`, {
      ecuNo,
      requirement,
      variantId,
      hardware,
      custom: custom ?? undefined,
    }).then((r) => json<EcuSelection>(r));
  },
};
