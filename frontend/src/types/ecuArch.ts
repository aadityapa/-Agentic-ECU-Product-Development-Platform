// AI-generated ECU architecture — mirrors backend app/models/ecu_arch.py.

export interface Runnable {
  name: string;
  event: string;
  periodMs?: number | null;
  description?: string | null;
  logic?: string | null;
  code?: string | null;
}
export interface PortInterface {
  name: string;
  kind: string; // sender-receiver | client-server
  direction: string; // provided | required
  elements: string[];
  description?: string | null;
}
export interface PimVariable {
  name: string;
  type: string;
  init?: string | null;
  description?: string | null;
}
export interface Swc {
  id: string;
  name: string;
  feature?: string | null;
  kind: string;
  runnables: Runnable[];
  ports: PortInterface[];
  pim: PimVariable[];
  description?: string | null;
  selected: boolean;
  note: string;
}
export interface RteConnection {
  fromRef: string;
  toRef: string;
  kind: string;
  description?: string | null;
}
export interface ConfigParam {
  name: string;
  value: unknown;
  description?: string | null;
}
export interface BswModule {
  id: string;
  name: string;
  category: string;
  static: boolean;
  config: ConfigParam[];
  description?: string | null;
  selected: boolean;
  note: string;
}
export interface McalModule {
  id: string;
  name: string;
  controller?: string | null;
  config: ConfigParam[];
  description?: string | null;
  selected: boolean;
  note: string;
}
export interface ArchQuery {
  question: string;
  suggestedAnswer: string;
  rationale?: string | null;
  userAnswer?: string | null;
}
export interface WorkspaceFile {
  path: string;
  kind: string;
  purpose?: string | null;
}
export interface Workspace {
  toolchain: string[];
  controller?: string | null;
  projectPath?: string | null;
  kstackBswPath?: string | null;
  files: WorkspaceFile[];
  notes: string;
}
export interface GeneratedArtifact {
  path: string;
  kind: string;
  module?: string | null;
  bytes: number;
}
export interface EcuArchitecture {
  projectId: string;
  ecuType?: string | null;
  controller?: string | null;
  toolchain: string[];
  // Explicit IDE chosen on the Architecture page — required before the IDE
  // project can be generated (no generic fallback).
  ide?: string | null;
  provider: string;
  model?: string | null;
  createdAt: string;
  queries: ArchQuery[];
  queriesResolved: boolean;
  swcs: Swc[];
  rte: RteConnection[];
  bsw: BswModule[];
  mcal: McalModule[];
  layerNotes: Record<string, string>;
  workspace?: Workspace | null;
  artifacts: GeneratedArtifact[];
  confirmed: boolean;
  // "stages": built from the baseline, the software requirements and Development Environment Setup (no AI)
  source?: string;
  inputs?: ArchInputs;
  findings?: { level: string; swc: string; port: string; text: string }[];
  builtAt?: string;
  // every SWC port and the signal it carries, with what to correct (backend app/generate/port_map.py)
  portMap?: PortMapRow[];
  portSummary?: PortSummary;
}

/** One SWC port and what it is mapped to: a network database signal (DBC / LDF), a finalized hardware signal and its
 *  IoHwAb entry, Dcm / CanNm, or the SWC that writes it. */
export interface PortMapRow {
  swc: string;
  port: string;
  direction: "in" | "out";
  kind: "network" | "hardware" | "feature" | "diagnostic" | "nm";
  status: "ok" | "chosen" | "check" | "ambiguous" | "direction" | "missing" | "info";
  level: "ok" | "info" | "warning" | "error";
  target: string;
  candidates: { key: string; label: string }[];
  note: string;
}
export interface PortSummary {
  ports: number; ok: number; info: number; warnings: number; errors: number; network: number; hardware: number;
  sources: { document: string; kind: string; bus: string; channel: string; node: string; signals: number; importable: boolean }[];
}
/** What a port can be mapped to (GET /ecu-arch/port-signals). */
export interface PortSignals {
  network: { key: string; label: string; dir: string }[];
  hardware: { name: string; kind: string; iohwab: boolean }[];
}
export type PortChoice = { kind: "network"; key: string } | { kind: "hardware"; signal: string } | { kind: "feature" } | null;

export interface ArchInputs {
  baseline?: string; ecu?: string; board?: string; mcu?: string; crystal?: string; signals?: number;
  can?: string[]; lin?: string[]; features?: string[];
  swRequirements?: { total: number; approved: number; used: number };
  ide?: string; compiler?: string; kstack?: string;
}
