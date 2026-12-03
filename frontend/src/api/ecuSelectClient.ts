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
}

export interface RequirementScan {
  documents: { name: string; ok: boolean; chars: number; error: string }[];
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
}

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
  importHsis(file: File, opts: { save: boolean; name?: string; mcu?: string }): Promise<HsisImport> {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("save", opts.save ? "true" : "false");
    if (opts.name) fd.append("name", opts.name);
    if (opts.mcu) fd.append("mcu", opts.mcu);
    return fetch(`${BASE}/karnex-variants/import-hsis`, { method: "POST", body: fd }).then((r) => json<HsisImport>(r));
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
