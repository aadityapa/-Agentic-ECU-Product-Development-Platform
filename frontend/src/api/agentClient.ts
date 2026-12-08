// The project AI agent (per project) and its studio-wide settings (administrator).
// An API key never reaches the browser: only its source and last four characters.

export type ProviderId = "openai" | "anthropic" | "google" | "xai" | "deepseek" | "mistral";
export interface ModelInfo {
  id: string; provider: ProviderId; providerLabel?: string; label: string; use: string; inPerM: number; outPerM: number; custom?: boolean;
}

export interface Access {
  username: string;
  role: "admin" | "engineer";
  agent: boolean;
  models: ModelInfo[];
  notAllowed: ModelInfo[];
  defaultModel: string;
  monthlyLimitUsd: number | null;
  usedUsd: number;
  keyConfigured: boolean;
  globalInstructions: string;
  memoryMode: "suggest" | "manual";
  maxSteps: number;
  tools: Record<string, boolean>;
}

export interface ProjectAgentSettings { model: string; instructions: string; memoryEnabled: boolean; maxSteps: number | null }

export interface MemoryItem { id: string; kind: "decision" | "naming" | "learned" | "note"; text: string; at: string; source: string }

export type RunStatus = "running" | "awaiting_approval" | "answered" | "applied" | "rejected" | "undone" | "failed" | "replaced";

export interface ProposedEdit { id: number; kind: "edit" | "new"; root: string; path: string; old: string; new: string; reason: string }

export interface Run {
  id: string;
  task: string;
  note?: string;
  followUpOf?: string | null;
  status: RunStatus;
  model: string;
  user: string;
  createdAt: string;
  finishedAt: string | null;
  transcript: { role: "user" | "agent"; text: string }[];
  steps: { tool: string; args: Record<string, unknown>; ok: boolean; summary: string }[];
  proposal: { edits: ProposedEdit[]; memory: { kind: string; text: string }[] };
  usage: { input: number; output: number; usd: number };
  answer: string;
  error: string;
  check: string;
  applied: { at: string; by: string; files: { root: string; path: string; new: boolean }[]; undoable: boolean } | null;
}

export interface RunSummary { id: string; task: string; status: RunStatus; model: string; user: string; createdAt: string; finishedAt: string | null; usage: Run["usage"]; edits: number }

export interface AgentState { settings: ProjectAgentSettings; model: string; memory: MemoryItem[]; runs: RunSummary[]; access: Access }

export interface AdminConfig {
  models: Record<string, boolean>;
  customModels: ModelInfo[];
  defaultModel: string;
  maxOutputTokens: number;
  maxSteps: number;
  spendCapPerRunUsd: number;
  tools: Record<string, boolean>;
  snapshot: boolean;
  checkAfterApply: boolean;
  memoryMode: "suggest" | "manual";
  globalInstructions: string;
  newUser: UserAccess;
  users: Record<string, UserAccess>;
}
export interface UserAccess { agent: boolean; models: string[]; monthlyLimitUsd: number | null }
export interface KeyStatus { provider: ProviderId; configured: boolean; source: "" | "env" | "stored"; sourceText: string; last4: string }
/** An AI provider: its key status and how many models it has (shown once the key is set). */
export interface ProviderInfo { id: ProviderId; label: string; env: string; placeholder: string; keyUrl: string; models: number; key: KeyStatus }
export interface UserRow extends UserAccess { username: string; name: string; role: "admin" | "engineer"; custom: boolean; usedUsd: number }
export interface AdminState { config: AdminConfig; providers: ProviderInfo[]; models: ModelInfo[]; tools: Record<string, string>; lockedTools: string[]; users: UserRow[] }

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = "";
    try { detail = (await r.json()).detail ?? ""; } catch { /* no JSON */ }
    throw new Error(typeof detail === "string" && detail ? detail : `Request failed (${r.status}).`);
  }
  return (r.status === 204 ? undefined : await r.json()) as T;
}
const send = (method: string, url: string, body?: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const P = (id: string) => `/api/projects/${encodeURIComponent(id)}/agent`;

export const agentClient = {
  access: (): Promise<Access> => fetch("/api/ai/access").then((r) => json<Access>(r)),
  state: (projectId: string): Promise<AgentState> => fetch(P(projectId)).then((r) => json<AgentState>(r)),
  saveSettings: (projectId: string, s: Partial<ProjectAgentSettings>): Promise<ProjectAgentSettings> =>
    send("PUT", `${P(projectId)}/settings`, s).then((r) => json<ProjectAgentSettings>(r)),
  start: (projectId: string, task: string, followUpOf?: string): Promise<Run> =>
    send("POST", `${P(projectId)}/runs`, followUpOf ? { task, followUpOf } : { task }).then((r) => json<Run>(r)),
  run: (projectId: string, runId: string): Promise<Run> => fetch(`${P(projectId)}/runs/${runId}`).then((r) => json<Run>(r)),
  approve: (projectId: string, runId: string, edits?: number[]): Promise<Run> =>
    send("POST", `${P(projectId)}/runs/${runId}/approve`, edits ? { edits } : {}).then((r) => json<Run>(r)),
  reject: (projectId: string, runId: string): Promise<Run> => send("POST", `${P(projectId)}/runs/${runId}/reject`).then((r) => json<Run>(r)),
  undo: (projectId: string, runId: string): Promise<Run> => send("POST", `${P(projectId)}/runs/${runId}/undo`).then((r) => json<Run>(r)),
  addMemory: (projectId: string, kind: string, text: string): Promise<MemoryItem> =>
    send("POST", `${P(projectId)}/memory`, { kind, text }).then((r) => json<MemoryItem>(r)),
  editMemory: (projectId: string, id: string, text: string): Promise<MemoryItem> =>
    send("PATCH", `${P(projectId)}/memory/${id}`, { text }).then((r) => json<MemoryItem>(r)),
  deleteMemory: (projectId: string, id: string): Promise<void> => send("DELETE", `${P(projectId)}/memory/${id}`).then((r) => json<void>(r)),
  clearMemory: (projectId: string): Promise<void> => send("DELETE", `${P(projectId)}/memory`).then((r) => json<void>(r)),
  admin: (): Promise<AdminState> => fetch("/api/admin/ai").then((r) => json<AdminState>(r)),
  saveAdmin: (c: Partial<AdminConfig>): Promise<AdminState> => send("PUT", "/api/admin/ai", c).then((r) => json<AdminState>(r)),
  setKey: (provider: ProviderId, key: string): Promise<KeyStatus> =>
    send("PUT", "/api/admin/ai/key", { provider, key }).then((r) => json<KeyStatus>(r)),
  testKey: (provider: ProviderId): Promise<{ ok: boolean; message: string }> =>
    send("POST", "/api/admin/ai/test", { provider }).then((r) => json<{ ok: boolean; message: string }>(r)),
};

export const usd = (x: number) => `$${x < 0.01 && x > 0 ? x.toFixed(3) : x.toFixed(2)}`;
