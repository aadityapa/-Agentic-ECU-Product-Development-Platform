// Build-phase environment: detect installed IDE/toolchain/K-Stack and open them.

export interface DetectedTool {
  id: string;
  label: string;
  category: "ide" | "toolchain" | "kstack";
  installed: boolean;
  path: string | null;
  selected: boolean;
  note: string;
}

export interface BuildEnv {
  projectId: string;
  os: string;
  controller: string | null;
  toolchain: string[];
  hasArtifacts: boolean;
  projectPath: string | null;
  arxmlPath: string | null;
  kstackBswPath: string | null;
  tools: DetectedTool[];
  missing: string[];
  // True when no IDE/toolchain was chosen — the engineer must set them on the
  // Architecture page (no generic Eclipse fallback is selected).
  needsIde?: boolean;
  // engineer's K-Stack workspace (Config XMLs, Input dir) + its .kpa project
  kstackWorkspace?: string | null;
  kstackProject?: string | null;
}

export interface OpenResult {
  projectId: string;
  opened: string[];
  errors: string[];
  projectPath: string | null;
  arxmlPath: string | null;
}

export interface IdeSyncResult {
  projectId: string;
  updated: boolean;
  files: number;
  // the CHOSEN IDE (whatever toolchain was picked) is running -> reload needed
  ideRunning: boolean;
  message: string;
}

const BASE = "/api/projects";

export const buildEnvClient = {
  detect(projectId: string): Promise<BuildEnv> {
    return fetch(`${BASE}/${projectId}/build/env`).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      return (await r.json()) as BuildEnv;
    });
  },
  open(projectId: string): Promise<OpenResult> {
    return fetch(`${BASE}/${projectId}/build/open`, { method: "POST" }).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      return (await r.json()) as OpenResult;
    });
  },
  syncIde(projectId: string): Promise<IdeSyncResult> {
    return fetch(`${BASE}/${projectId}/build/sync-ide`, { method: "POST" }).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      return (await r.json()) as IdeSyncResult;
    });
  },
};
