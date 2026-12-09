// System specification analysis in Software Design and V&V, and System Engineering's answers to the questions they
// raise. Server: app/api/spec_analysis.py (app/services/spec_analysis.py).

export type SpecStage = "swdesign" | "vv" | "hwdesign";
export type ReviewStatus = "" | "accepted" | "question" | "na" | "answered" | "deferred";

export interface SpecSignal {
  name: string; via: "can" | "lin" | "hw" | "internal" | "net" | string; out: boolean; bus: string; msg: string; msgId: string;
  node: string; cycle: number | null; timeout: number | null; init: string; pin: string; pinName: string; unit: string;
  kind: string; desc: string; enum: Record<string, string>; lo: number | null; hi: number | null; debounce: number | null;
}

export interface SpecTest {
  id: string; title: string; type: string; manual: boolean; pre: string[]; steps: string[]; expected: string[];
  pass: string[]; fromSpec: boolean;
}

export interface SwPort { port: string; direction: "provide" | "require"; signal: string; route: string }
export interface SwRequirement {
  id: string; text: string; swc: string; runnable: string; periodMs: number; ports: SwPort[]; dem: string[]; asil: string; code: string;
}

/** Hardware Design: the hardware requirement made from a system requirement and the architecture it is allocated to. */
export interface HwAllocation { signal: string; element: string; elementName: string; interface: string; pin: string; circuit: string; what: string }
export interface HwRequirement { id: string; text: string; type: string; asil: string; sysRef: string; allocation: HwAllocation[]; designDoc: string; note: string }

export interface SpecLinks {
  tests?: SpecTest[]; swr?: SwRequirement; hwr?: HwRequirement; hash: string; by: string; at: string; baselineId: string;
  // Software Design: a generated design is a draft until confirmed, then it is in Software requirements (missing: sent)
  confirmed?: boolean; confirmedBy?: string; confirmedAt?: string;
}
/** A software design is in Software requirements once confirmed; one generated before confirming existed is. */
export const designSent = (l: SpecLinks | null | undefined) => !!l?.swr && l.confirmed !== false;

export interface SpecQuestion {
  id: string; stage: SpecStage; key: string; reqId: string; feature: string; featureCode: string; document: string;
  where: string; requirement: string; baselineId: string; baselineLabel: string; text: string; by: string; at: string;
  status: "open" | "answered" | "withdrawn"; answer: string; outcome: "" | "no_change" | "changed";
  answeredBy: string; answeredAt: string;
}

export interface SpecRequirement {
  key: string; id: string; text: string; asil: string; type: string; verification: string; where: string; derived: boolean;
  /** the system requirement it traces to, when the specification names one (a "System Req" column, or SYS-REQ-nnn in the text) */
  sysRef?: string;
  signals: string[]; notes: string[]; hash: string;
  status: ReviewStatus; by: string; at: string; changed: boolean; suspect: boolean;
  question: SpecQuestion | null; links: SpecLinks | null;
  /** what the last sync to a newer baseline changed in it (null: unchanged); reviewing it accepts the change */
  change?: { kind: "added" | "changed"; fromLabel: string; toLabel: string; diff: { t: "same" | "del" | "add"; s: string }[]; status: "open" | "accepted"; by: string } | null;
  /** V&V: the state of each linked test case in the baseline's test catalogue */
  testStates?: Record<string, string>;
  /** V&V: covered = an approved test case; no_tests / draft / in_review = pending test specification; na = not testable */
  coverage?: "" | "covered" | "no_tests" | "draft" | "in_review" | "na" | "deferred";
}

export interface SpecFeature {
  code: string; short: string; name: string; document: string; asil: string; purpose: string; derived: boolean;
  states: string[]; transitions: { id?: string; source: string; target: string; condition?: string; action?: string }[];
  signals: SpecSignal[]; requirements: SpecRequirement[];
  /** Hardware Design: requirements of the feature that are not hardware-related (not shown) */
  otherRequirements?: number;
}

export interface SpecSummary {
  total: number; reviewed: number; done: number; questions: number; linked: number; deferred?: number;
  /** where each requirement stands in its review: pending (not reviewed, or answered and to review again), accepted,
   *  question (sent to System Engineering), na (not for software / not testable), deferred */
  review?: { pending: number; accepted: number; question: number; na: number; deferred: number };
  /** V&V: accepted requirements, those with an approved test case, those still pending, covered / accepted in % */
  testable?: number; covered?: number; pending?: number; coverage?: number;
}

export interface DeltaItem {
  key: string; id: string; feature: string; featureCode: string; kind: "added" | "changed" | "removed";
  oldText: string; newText: string; diff: { t: "same" | "del" | "add"; s: string }[]; tests: string[];
  status: "open" | "accepted"; by: string; at: string;
}

export interface SpecDelta {
  fromId: string; fromLabel: string; toId: string; toLabel: string; at: string; by: string;
  items: DeltaItem[]; unchanged: number; carried: number; open: number;
  /** the earlier baseline held no requirement: a first analysis, nothing to compare */
  first?: boolean;
}

/** A requirement a newer baseline removed: kept in the register, marked removed. */
export interface RetiredRequirement {
  key: string; id: string; text: string; feature: string; featureCode: string; sysRef: string; lastStatus: string;
  removedIn: string; removedInId: string; lastIn: string; at: string; accepted: boolean;
}

export interface SpecView {
  stage: SpecStage; stageLabel: string; baselineId: string; baselineLabel: string;
  features: SpecFeature[]; summary: SpecSummary; questions: SpecQuestion[];
  /** why nothing (or only requirements derived from the state machine) can be listed; empty when the baseline gave requirements */
  empty?: string;
  /** the baseline the stage's work is on, and whether the stage moved to a newer one since */
  sync?: { basisId: string; basisLabel: string; behind: boolean };
  /** the changes found at the last sync */
  delta?: SpecDelta | null;
  /** requirements newer baselines removed, kept in the register */
  retired?: RetiredRequirement[];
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

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/spec-analysis`;
const post = (url: string, body?: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });

export const specAnalysisClient = {
  get: (id: string, stage: SpecStage) => fetch(`${base(id)}/${stage}`).then((r) => json<SpecView>(r)),
  review: (id: string, stage: SpecStage, keys: string[], status: "" | "accepted" | "na") =>
    post(`${base(id)}/${stage}/review`, { keys, status }).then((r) => json<SpecView>(r)),
  ask: (id: string, stage: SpecStage, key: string, text: string) =>
    post(`${base(id)}/${stage}/question`, { key, text }).then((r) => json<SpecView>(r)),
  generate: (id: string, stage: SpecStage, keys: string[]) =>
    post(`${base(id)}/${stage}/generate`, { keys }).then((r) => json<SpecView>(r)),
  confirmDesign: (id: string, stage: SpecStage, keys: string[]) =>
    post(`${base(id)}/${stage}/confirm-design`, { keys }).then((r) => json<SpecView>(r)),
  sync: (id: string, stage: SpecStage) => post(`${base(id)}/${stage}/sync`).then((r) => json<SpecView>(r)),
  acceptChanges: (id: string, stage: SpecStage, keys: string[] | null) =>
    post(`${base(id)}/${stage}/accept-changes`, { keys }).then((r) => json<SpecView>(r)),
  withdraw: (id: string, qid: string) => post(`${base(id)}/questions/${encodeURIComponent(qid)}/withdraw`).then((r) => json<SpecView>(r)),
  questions: (id: string) => fetch(`${base(id)}/questions`).then((r) => json<{ questions: SpecQuestion[]; open: number }>(r)),
  answer: (id: string, qid: string, text: string, outcome: "no_change" | "changed") =>
    post(`${base(id)}/questions/${encodeURIComponent(qid)}/answer`, { text, outcome })
      .then((r) => json<{ questions: SpecQuestion[]; open: number }>(r)),
};
