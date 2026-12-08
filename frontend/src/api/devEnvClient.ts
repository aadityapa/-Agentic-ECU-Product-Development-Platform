// Development Environment Setup (Software Design): the server side is backend/app/api/dev_env.py.
import type { Installations, ToolRow } from "./ideClient";

export interface EnvSettings {
  ide: string; toolchain: string; configuration: "Debug" | "Release"; ideVersion: string; compilerVersion: string;
  sipPath: string; workspaceFolder: string;
}
export interface EnvChange { field: string; label: string; old: string; new: string }
export interface EnvEntry { id: string; at: string; by: string; changes: EnvChange[]; fingerprint: string }
export interface EnvCheck { level: "ok" | "warn" | "error"; text: string }
/** Set up once for the project: confirmed in this area ("here") or stated when the project folder was made ("project"). */
export interface EnvConfigured { configured: boolean; at: string; by: string; how: "here" | "project" | "" }
export interface EnvStatus extends EnvConfigured { id: string; text: string }
export interface DevEnvView {
  projectName: string; created: boolean; hosted: boolean; configured: EnvConfigured;
  project: { root: string; folders: { key: string; name: string; purpose: string; path: string; exists: boolean; elsewhere: boolean }[] };
  kstack: { exe: string; version: string; targetDevice: string; devicePackage: string; kpaPath: string; folder: string; installFolder: string };
  mcu: string;
  settings: EnvSettings;
  installed: { ide: ToolRow | null; compiler: ToolRow | null };
  ides: { id: string; label: string; rangeText: string; toolchains: { id: string; label: string; rangeText: string }[] }[];
  installations: Installations;
  workspaceAt: string;
  checks: EnvCheck[];
  record: { id: string; fingerprint: string; short: string; text: string; history: EnvEntry[] };
  steps?: string[];
}
export interface EnvDraft {
  kstackExe?: string; kstackVersion?: string; targetDevice?: string; ide?: string; ideVersion?: string;
  toolchain?: string; compilerVersion?: string; configuration?: string; sipPath?: string;
}

async function call<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const headers: Record<string, string> = {};
  let body = init?.body;
  if (init?.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(init.json); }
  const r = await fetch(url, { ...init, headers, body });
  const text = await r.text();
  const data = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error((data && (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail))) || r.statusText);
  return data as T;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/dev-env`;

export const devEnvClient = {
  view: (id: string) => call<DevEnvView>(base(id)),
  save: (id: string, changes: EnvDraft) => call<DevEnvView>(base(id), { method: "PUT", json: changes }),
  createFolder: (id: string, location: string, workspaceLocation = "") =>
    call<DevEnvView>(`${base(id)}/folder`, { method: "POST", json: { location, workspaceLocation } }),
  apply: (id: string) => call<DevEnvView>(`${base(id)}/apply`, { method: "POST" }),
  confirm: (id: string) => call<DevEnvView>(`${base(id)}/confirm`, { method: "POST" }),
  status: (id: string) => call<EnvStatus>(`${base(id)}/status`),
};
