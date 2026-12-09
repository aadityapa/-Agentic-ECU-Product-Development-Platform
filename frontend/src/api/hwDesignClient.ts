// Hardware Design phase: the hardware designed from the System Engineering outputs. Server: app/api/hw_design.py.

export type HwStage = "arch" | "circuit" | "schematic" | "pcb" | "layout" | "bom";
export type BoardMode = "board" | "new";

export interface HwRequirement { id: string; text: string; source: string; verification: string; asil: string; element: string; assumed: boolean }
export interface HwElement { id: string; name: string; responsibility: string; count: number; asil: string; requirements: string[]; group: string }
export interface HwInterface { id: string; kind: "external" | "internal"; between: string; characteristics: string; inHsis: boolean }
export interface PowerMode { mode: string; supplies: string; current: string; entry: string }
export interface StudyCandidate { part: string; vendor: string; scores: Record<string, number>; total: number; notes: string; chosen: boolean }
export interface McuStudy { criteria: { name: string; weight: number }[]; candidates: StudyCandidate[]; chosen: string; rationale: string }
export interface Budget { resource: string; used: number; available: number; reservePct: number; ok: boolean; note: string }
export interface SafetyMeasure { topic: string; measure: string; standard: string }
export interface TraceCheck { check: string; ok: boolean; detail: string }
export interface Circuit {
  signal: string; kind: string; block: string; values: string; protection: string; diagnosis: string;
  mcuResource: string; element: string; parts: Record<string, number>; verify: boolean;
}
export interface Sheet { no: number; name: string; content: string; elements: string[] }
export interface Net { net: string; connector: string; circuit: string; mcu: string }
export interface RuleRow { item: string; value: string; reason: string }
export interface LayoutZone { zone: string; contents: string; rule: string }
export interface BomLine { qty: number; function: string; part: string; supplier: string; status: string; note: string }
export interface StageState { status: "draft" | "approved"; version: string; approvedAt: string; approvedBy: string; comment: string }
export interface ReviewFinding { stage: HwStage; severity: string; finding: string; suggestion: string }

export interface HwDesign {
  projectId: string; docId: string; generatedAt: string; basedOn: string; ecu: string; boardMode: BoardMode;
  /** the System Engineering baseline it was made from; "" = the live draft */
  baselineId?: string; baselineLabel?: string;
  board: string; mcu: string; asilTarget: string; asilStated: boolean;
  requirements: HwRequirement[]; elements: HwElement[]; interfaces: HwInterface[]; modes: PowerMode[];
  mcuStudy: McuStudy; decisions: string[]; budgets: Budget[]; safety: SafetyMeasure[]; trace: TraceCheck[];
  circuits: Circuit[]; sheets: Sheet[]; nets: Net[]; erc: TraceCheck[]; pcb: RuleRow[];
  layout: LayoutZone[]; layoutRules: string[]; bom: BomLine[]; assumptions: string[];
  stages: Record<HwStage, StageState>; review: ReviewFinding[]; reviewProvider: string; reviewedAt: string;
}

export interface HwDesignState {
  design: HwDesign | null; ready: boolean; boardFixed: boolean; board: string; reason: string;
  /** the baseline Hardware Design works on now; "" = the live draft */
  stageBaselineId?: string; stageBaselineLabel?: string;
  /** the hardware specification's latest frozen version (System specification analysis), or null */
  spec?: HwSpecFrozen | null;
  /** Hardware architecture opens once the specification is frozen (or it was approved before this flow) */
  archOpen?: boolean; archWhy?: string;
  /** every point of the architecture with the engineer's decision */
  archPoints?: ArchPoints;
  /** section 1: the hardware specification's items still to decide */
  specOpen?: { undecided?: number; openIds?: string[]; total?: number; requirements?: number };
}

export interface HwSpecFrozenItem { id: string; kind: string; topic: string; standard: string; text: string; source: string; asil: string; state: string;
  allocation: { element: string; interface: string; pin: string; what: string }[] }
export interface HwSpecFrozen { version: string; at: string; by: string; current: boolean; requirements: HwSpecFrozenItem[]; standards: HwSpecFrozenItem[] }
export type ArchDecision = "accept" | "include" | "exclude";
export interface ArchPoint {
  id: string; section: string; text: string; kind: "item" | "option"; changed?: boolean;
  decision: { decision: ArchDecision; reason: string; by: string; at: string } | null;
}
export interface ArchPoints {
  points: ArchPoint[]; undecided: number; decided: number;
  sections?: Record<string, { total: number; decided: number; open: string[] }>; open?: string[];
}

/** The design was made from another System Engineering baseline than the one Hardware Design now uses. */
export function staleBaseline(st: HwDesignState | null): boolean {
  const d = st?.design;
  return !!d && !!st?.stageBaselineId && (d.baselineId ?? "") !== st.stageBaselineId;
}

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = "";
    try {
      const b = await r.json();
      detail = typeof b.detail === "string" ? b.detail : "";
    } catch { /* no JSON */ }
    throw new Error(detail || `Request failed (${r.status}).`);
  }
  return r.json() as Promise<T>;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/hw-design`;
const post = (url: string, body?: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });

export const hwDesignClient = {
  get: (id: string) => fetch(base(id)).then((r) => json<HwDesignState>(r)),
  generate: (id: string, mode: BoardMode | "" = "") => post(`${base(id)}/generate`, { mode }).then((r) => json<HwDesign>(r)),
  review: (id: string) => post(`${base(id)}/review`).then((r) => json<HwDesign>(r)),
  /** The Hardware Architecture Specification as PDF or Word. */
  exportUrl: (id: string, format: "pdf" | "docx") => `${base(id)}/export?format=${format}`,
  decide: (id: string, ids: string[], decision: ArchDecision | "", reason = "") =>
    post(`${base(id)}/decide`, { ids, decision, reason }).then((r) => json<ArchPoints>(r)),
  approve: (id: string, stage: HwStage, by = "", comment = "") =>
    post(`${base(id)}/approve/${stage}`, { by, comment }).then((r) => json<HwDesign>(r)),
};

/** The design as CSV (BOM, net list) for the PCB tool or a spreadsheet. */
export function toCsv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}
