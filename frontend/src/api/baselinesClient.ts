// Milestones and System Engineering baselines. Server: app/api/baselines.py, app/services/baseline_service.py.

export type StageId = "hwdesign" | "swdesign" | "vv";
export type MilestoneStatus = "planned" | "active" | "closed";

export interface Milestone {
  id: string; name: string; date: string; status: MilestoneStatus; order: number;
  /** baselines in this milestone */
  baselines: number;
  /** may take a new baseline (milestones only move forward) */
  open: boolean;
  /** holds baselines: cannot be deleted or moved */
  locked: boolean;
  why: string;
}

/** A requirement document or network / diagnostic file a baseline froze (a read-only copy). */
export interface FrozenFile {
  kind: "document" | "network"; name: string; sha256: string; size: number; detail?: string;
  version?: number; fileKind?: string; channel?: string; available: boolean;
}

export interface Gate { area: string; label: string; percent: number; ok: boolean; text: string }

export type Meaning = "reviewed" | "approved" | "rejected";

/** An electronic signature: a password-confirmed record (not a certificate-based digital signature). */
export interface Signature {
  id: string; baselineId: string; label: string; signerId: string; signerName: string; role: string;
  meaning: Meaning; comment: string; at: string; method: string; fingerprint: string; hash: string;
}

export interface Verification {
  baselineId: string; fingerprint: string; status: "unsigned" | "valid" | "changed" | "invalid"; text: string;
  signatures: { id: string; signerName: string; meaning: Meaning; at: string; hashOk: boolean; sealOk: boolean; contentOk: boolean; valid: boolean }[];
}

export interface Baseline {
  id: string; version: string; label: string; milestoneId: string; milestone: string;
  status: "review" | "approved" | "rejected"; kind: "minor" | "major"; reason: string; reviewer: string;
  signatures?: Signature[]; rejectedBy?: string; rejectedAt?: string; rejectReason?: string;
  createdBy: string; createdAt: string; approvedBy: string; approvedAt: string; comment: string;
  waiver: string; gates: Gate[]; files: Record<string, string>;
  latest: boolean; superseded: boolean; usedBy: StageId[]; itemCount: number;
  /** the reprogramming procedure it froze (baselines taken before 2026-12-08 have none) */
  reprogramming?: ReprogrammingSummary;
}

/** The reprogramming procedure as a baseline froze it, or as the live draft has it (app/services/reprogramming.py). */
export interface ReprogrammingSummary {
  status: "none" | "not_required" | "draft" | "sent" | "approved" | "change_requested"; statusLabel: string; label: string;
  approved: boolean; steps: number; text: string;
  /** set when it is not customer-approved (or not defined): the baseline can still be taken, with this warning */
  warning: string;
}

export interface StageState {
  label: string; baselineId: string | null; baselineLabel: string; milestone: string; at: string;
  /** a newer approved baseline exists */
  newer: string | null; newerLabel: string;
}

export interface ChangeRequest { id: string; stage: StageId; from: string; fromLabel: string; to: string; toLabel: string; reason: string; by: string; at: string }

export interface DraftChange { since: string; label: string; added: number; changed: number; removed: number; any: boolean }

export interface BaselineState {
  milestones: Milestone[];
  baselines: Baseline[];
  stages: Record<StageId, StageState>;
  crs: ChangeRequest[];
  draftChangedSinceLatest: DraftChange | null;
  gates: Gate[];
  gatesOk: boolean;
  inReview: string | null;
  nextVersion: { minor: string; major: string };
  latestMilestoneId: string | null;
  /** separation of duties: the approver must not be the baseline's creator */
  settings?: { approverDiffers: boolean };
  /** the live draft's reprogramming procedure */
  reprogramming?: ReprogrammingSummary;
}

export interface DiffRow {
  key: string; kind: string; kindLabel: string; label: string; change: "added" | "changed" | "removed";
  before: string; after: string; stages: StageId[];
}

export interface Diff {
  fromId: string; toId: string; fromLabel: string; toLabel: string;
  added: number; changed: number; removed: number; items: DiffRow[];
  impact: Record<StageId, { count: number; kinds: Record<string, number> }>;
}

export const STAGE_LABEL: Record<StageId, string> = {
  hwdesign: "Hardware Design", swdesign: "Software Design", vv: "Validation & Verification",
};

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

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/baselines`;
const send = (url: string, method: string, body?: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export const baselinesClient = {
  get: (id: string) => fetch(base(id)).then((r) => json<BaselineState>(r)),
  addMilestone: (id: string, m: { name: string; date?: string; status?: MilestoneStatus; after?: string | null }) =>
    send(`${base(id)}/milestones`, "POST", m).then((r) => json<BaselineState>(r)),
  defaultMilestones: (id: string) => send(`${base(id)}/milestones/defaults`, "POST", {}).then((r) => json<BaselineState>(r)),
  updateMilestone: (id: string, mid: string, patch: { name?: string; date?: string; status?: MilestoneStatus; order?: number }) =>
    send(`${base(id)}/milestones/${encodeURIComponent(mid)}`, "PUT", patch).then((r) => json<BaselineState>(r)),
  deleteMilestone: (id: string, mid: string) =>
    send(`${base(id)}/milestones/${encodeURIComponent(mid)}`, "DELETE").then((r) => json<BaselineState>(r)),
  create: (id: string, b: { milestoneId: string; reason: string; kind: "minor" | "major"; reviewer: string; waiver?: string }) =>
    send(base(id), "POST", b).then((r) => json<{ baseline: Baseline; state: BaselineState }>(r)),
  approve: (id: string, bid: string, comment = "", password = "", name = "") =>
    send(`${base(id)}/${encodeURIComponent(bid)}/approve`, "POST", { comment, password, name }).then((r) => json<{ baseline: Baseline; state: BaselineState }>(r)),
  /** an electronic signature: the signer's password again (with sign-in off: their name) */
  sign: (id: string, bid: string, s: { meaning: Meaning; comment?: string; password?: string; name?: string }) =>
    send(`${base(id)}/${encodeURIComponent(bid)}/sign`, "POST", s).then((r) => json<{ signature: Signature; state: BaselineState }>(r)),
  verify: (id: string, bid: string) =>
    fetch(`${base(id)}/${encodeURIComponent(bid)}/signatures/verify`).then((r) => json<Verification>(r)),
  setSettings: (id: string, s: { approverDiffers?: boolean }) =>
    send(`${base(id)}/settings`, "PUT", s).then((r) => json<BaselineState>(r)),
  exportUrl: (id: string, bid: string, format: "pdf" | "docx") =>
    `${base(id)}/${encodeURIComponent(bid)}/export?format=${format}`,
  milestonesExportUrl: (id: string, format: "pdf" | "docx") => `${base(id)}/milestones/export?format=${format}`,
  compare: (id: string, from: string, to = "draft") =>
    fetch(`${base(id)}/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`).then((r) => json<Diff>(r)),
  files: (id: string, bid: string) => fetch(`${base(id)}/${encodeURIComponent(bid)}/files`).then((r) => json<FrozenFile[]>(r)),
  /** the read-only copy of one frozen file: a download, or shown in the browser (inline) */
  fileUrl: (id: string, bid: string, sha: string, inline = false) =>
    `${base(id)}/${encodeURIComponent(bid)}/files/${sha}${inline ? "?inline=1" : ""}`,
  selectStage: (id: string, stage: StageId, baselineId: string, reason: string) =>
    send(`${base(id)}/stages/${stage}`, "PUT", { baselineId, reason }).then((r) => json<{ cr: ChangeRequest; state: BaselineState }>(r)),
};

/** "1.10" > "1.9": versions compared as numbers. */
export function versionKey(v: string): number {
  const [a, b] = v.split(".").map((x) => parseInt(x, 10) || 0);
  return a * 100000 + b;
}

/** A state the page can draw (an older server, or a test without this route, sends something else). */
export function isState(s: unknown): s is BaselineState {
  const v = s as BaselineState | null;
  return !!v && Array.isArray(v.milestones) && Array.isArray(v.baselines) && !!v.stages && Array.isArray(v.gates);
}
