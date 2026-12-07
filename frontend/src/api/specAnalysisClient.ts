// System specification analysis in Software Design and V&V, and System Engineering's answers to the questions they
// raise. Server: app/api/spec_analysis.py (app/services/spec_analysis.py).

export type SpecStage = "swdesign" | "vv";
export type ReviewStatus = "" | "accepted" | "question" | "na" | "answered";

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

export interface SpecLinks { tests?: SpecTest[]; swr?: SwRequirement; hash: string; by: string; at: string; baselineId: string }

export interface SpecQuestion {
  id: string; stage: SpecStage; key: string; reqId: string; feature: string; featureCode: string; document: string;
  where: string; requirement: string; baselineId: string; baselineLabel: string; text: string; by: string; at: string;
  status: "open" | "answered" | "withdrawn"; answer: string; outcome: "" | "no_change" | "changed";
  answeredBy: string; answeredAt: string;
}

export interface SpecRequirement {
  key: string; id: string; text: string; asil: string; type: string; verification: string; where: string; derived: boolean;
  signals: string[]; notes: string[]; hash: string;
  status: ReviewStatus; by: string; at: string; changed: boolean; suspect: boolean;
  question: SpecQuestion | null; links: SpecLinks | null;
}

export interface SpecFeature {
  code: string; short: string; name: string; document: string; asil: string; purpose: string; derived: boolean;
  states: string[]; transitions: { id?: string; source: string; target: string; condition?: string; action?: string }[];
  signals: SpecSignal[]; requirements: SpecRequirement[];
}

export interface SpecSummary { total: number; reviewed: number; done: number; questions: number; linked: number }

export interface SpecView {
  stage: SpecStage; stageLabel: string; baselineId: string; baselineLabel: string;
  features: SpecFeature[]; summary: SpecSummary; questions: SpecQuestion[];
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
  withdraw: (id: string, qid: string) => post(`${base(id)}/questions/${encodeURIComponent(qid)}/withdraw`).then((r) => json<SpecView>(r)),
  questions: (id: string) => fetch(`${base(id)}/questions`).then((r) => json<{ questions: SpecQuestion[]; open: number }>(r)),
  answer: (id: string, qid: string, text: string, outcome: "no_change" | "changed") =>
    post(`${base(id)}/questions/${encodeURIComponent(qid)}/answer`, { text, outcome })
      .then((r) => json<{ questions: SpecQuestion[]; open: number }>(r)),
};
