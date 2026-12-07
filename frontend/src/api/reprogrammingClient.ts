// The ECU's reprogramming (bootloader flashing) procedure, from the customer's specification: read in System
// Engineering → Analysis, customer approval, frozen in the baseline, and the sequence K-Flash takes per baseline.
// Server: app/api/reprogramming.py (app/services/reprogramming.py).

import type { KFlashDiagnostic, KFlashSequence, KFlashStep } from "./kflashAgent";

export type ReprogStatus = "none" | "not_required" | "draft" | "sent" | "approved" | "change_requested";

export interface ReprogSource {
  kind: "spec" | "template" | "engineer";
  /** spec: the document, where in it (file §section / page / paragraph) and the sentence */
  doc?: string; where?: string; text?: string;
  was?: ReprogSource | null;
}

export interface ReprogStep extends KFlashStep {
  concept?: string;
  source?: ReprogSource;
}

export interface ReprogParams {
  protocol: string; bus: "CAN" | "CANFD" | "LIN"; interface: string; txId: string; rxId: string; functionalId: string;
  securityLevel: string; p2Ms: number; p2StarMs: number; s3Ms: number; checksum: "CRC32" | "CRC16" | "Signature";
  paddingByte: string; eraseRoutine: string; checkRoutine: string; dependencyRoutine: string; reset: string;
}

export interface OpenPoint { id: string; text: string; status: "open" | "accepted" | "asked" | "answered"; answer: string; by: string; at: string }

export interface ReprogApproval {
  sentAt: string; sentBy: string; to: string; decision: "" | "approved" | "change_requested"; approver: string;
  reference: string; comment: string; at: string; recordedBy: string;
}

export interface KFlashPayload { sequence: KFlashSequence; diagnostic: KFlashDiagnostic; bus: string; securityLevel: string; checksum: string }

export interface Procedure {
  status: ReprogStatus; statusLabel: string; label: string; approved: boolean;
  /** the engineer's answer to "does this ECU need reprogramming?" (null: not asked) */
  required: boolean | null;
  source: "" | "spec" | "template" | "engineer"; version: number; bootloader: string;
  params: ReprogParams; steps: ReprogStep[]; openPoints: OpenPoint[];
  scan: { at: string; documents: string[]; found: boolean; method: "built-in" | "openai"; relevant: number; hits: number; inContext: string[] } | null;
  approval: ReprogApproval | null;
  history: { at: string; by: string; event: string }[];
  updatedAt: string; updatedBy: string;
  kflash: KFlashPayload | null;
  /** steps K-Flash would refuse */
  problems: string[];
}

export interface FlashOption {
  /** a baseline id, or "draft" (the live procedure, not traced to a baseline) */
  ref: string; label: string; baselineStatus: "" | "review" | "approved"; stageBaseline: boolean;
  procedureStatus: ReprogStatus; procedureLabel: string; approved: boolean; version: number;
  approval: ReprogApproval | null; traced: boolean; usable: boolean; kflash: KFlashPayload | null;
}

export interface ForFlash { stage: string; stageBaselineId: string | null; options: FlashOption[]; default: string | null }

export const BOOTLOADERS = ["Karnex standard UDS bootloader", "Customer-supplied bootloader", "OEM standard bootloader", "As in the customer specification"];
export const ACTION_TYPES = ["DIAGNOSTIC_REQUEST", "SECURITY_ACCESS", "ERASE_MEMORY", "REQUEST_DOWNLOAD", "TRANSFER_DATA", "TRANSFER_EXIT", "DELAY", "None"];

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

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/reprogramming`;
const send = (url: string, method: string, body?: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => json<Procedure>(r));

export const reprogrammingClient = {
  get: (id: string) => fetch(base(id)).then((r) => json<Procedure>(r)),
  /** read the customer's specification; replace: put what it says in place of the current procedure */
  scan: (id: string, replace = false) => send(`${base(id)}/scan`, "POST", { replace }),
  setRequired: (id: string, required: boolean, note = "") => send(`${base(id)}/required`, "POST", { required, note }),
  useTemplate: (id: string, bootloader?: string) => send(`${base(id)}/template`, "POST", bootloader ? { bootloader } : {}),
  update: (id: string, body: { params?: Partial<ReprogParams>; steps?: ReprogStep[]; bootloader?: string; rebuild?: boolean }) =>
    send(base(id), "PUT", body),
  openPoint: (id: string, pointId: string, body: { status?: OpenPoint["status"]; answer?: string; text?: string }) =>
    send(`${base(id)}/open-points/${encodeURIComponent(pointId)}`, "POST", body),
  sendForApproval: (id: string, to = "") => send(`${base(id)}/send`, "POST", { to }),
  record: (id: string, body: { decision: "approved" | "change_requested"; approver: string; reference?: string; comment?: string }) =>
    send(`${base(id)}/approval`, "POST", body),
  exportUrl: (id: string, format: "pdf" | "docx") => `${base(id)}/export?format=${format}`,
  forFlash: (id: string, stage: "swdesign" | "vv") =>
    fetch(`${base(id)}/for-flash?stage=${stage}`).then((r) => json<ForFlash>(r)),
};

const hex = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toUpperCase();
const STEP_FIELDS: [keyof KFlashStep, string][] = [
  ["name", "name"], ["actionType", "action"], ["actionCommand", "request"], ["expectedResult", "expected"],
  ["forEachSegment", "per segment"], ["isMandatory", "mandatory"], ["enabled", "enabled"],
];
const stepVal = (s: KFlashStep, k: keyof KFlashStep): unknown => {
  const v = s[k];
  if (k === "isMandatory" || k === "enabled") return v !== false;
  if (k === "forEachSegment") return !!v;
  if (k === "actionCommand" || k === "expectedResult") return hex(v);
  return v ?? "";
};
const show = (v: unknown) => (typeof v === "boolean" ? (v ? "yes" : "no") : String(v || "—"));

/** What differs between the procedure's sequence and diagnostic settings and those of the K-Flash project. */
export function flashDifferences(want: KFlashPayload, seq: KFlashSequence | undefined, diag: KFlashDiagnostic | undefined): string[] {
  const out: string[] = [];
  const have = seq?.steps ?? [];
  const n = Math.max(want.sequence.steps.length, have.length);
  for (let i = 0; i < n; i++) {
    const a = want.sequence.steps[i], b = have[i];
    if (a && !b) { out.push(`+ step ${i + 1} ${a.name} (${a.actionCommand})`); continue; }
    if (!a && b) { out.push(`− step ${i + 1} ${b.name} (not in the procedure)`); continue; }
    const diffs = STEP_FIELDS.filter(([k]) => stepVal(a!, k) !== stepVal(b!, k))
      .map(([k, label]) => `${label} ${show(b![k] ?? (k === "isMandatory" || k === "enabled" ? true : ""))} → ${show(a![k])}`);
    if (diffs.length) out.push(`step ${i + 1} ${a!.name}: ${diffs.join(", ")}`);
  }
  const d = diag ?? {};
  for (const [k, label] of [["txId", "request ID"], ["rxId", "response ID"], ["functionalId", "functional ID"], ["interface", "addressing"],
    ["p2Ms", "P2"], ["p2StarMs", "P2*"], ["paddingByte", "padding byte"]] as const) {
    const w = want.diagnostic[k];
    if (w === undefined || w === null || w === "") continue;
    if (hex(w) !== hex(d[k])) out.push(`${label} ${show(d[k])} → ${show(w)}`);
  }
  return out;
}
