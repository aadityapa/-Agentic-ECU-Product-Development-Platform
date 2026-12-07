// Assistant chat and the knowledge base it answers from.
const BASE = "/api";

export interface ChatSource { n: number; title: string; path: string; kind: string; cited: boolean }
export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  at: string;
  sources: ChatSource[];
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
  fileUpdated?: boolean;
}
export interface ProjectFile { path: string; name: string; content: string }
export interface ChatReply { message: ChatMessage; passages: number; usedProject: boolean; error: string; fileUpdated?: boolean; filePath?: string }
export interface KnowledgeStatus {
  ready: boolean;
  running: boolean;
  files: number;
  chunks: number;
  root: string;
  builtAt: string;
  complete: boolean;
  pdfSkipped: number;
  progressFiles: number;
  progressChunks: number;
  aiProvider: string;
  aiModel?: string | null;
  aiEffort?: string | null;
  appChunks?: number;
  ideFound: boolean;
}

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = r.statusText;
    try {
      const body = await r.text();
      try { detail = (JSON.parse(body) as { detail?: string }).detail ?? body; } catch { detail = body; }
    } catch { /* keep the status text */ }
    throw new Error(detail || `API ${r.status}`);
  }
  return (await r.json()) as T;
}

const q = (projectId?: string | null) => (projectId ? `?projectId=${encodeURIComponent(projectId)}` : "");

export const chatClient = {
  status(): Promise<KnowledgeStatus> {
    return fetch(`${BASE}/knowledge/status`).then((r) => json<KnowledgeStatus>(r));
  },
  rebuild(): Promise<KnowledgeStatus> {
    return fetch(`${BASE}/knowledge/rebuild`, { method: "POST" }).then((r) => json<KnowledgeStatus>(r));
  },
  history(projectId?: string | null): Promise<ChatMessage[]> {
    return fetch(`${BASE}/chat${q(projectId)}`).then((r) => json<ChatMessage[]>(r));
  },
  /** ``area``: the project area open now (its stage's System Engineering baseline is used for the answer) */
  ask(projectId: string | null | undefined, question: string, area?: string | null): Promise<ChatReply> {
    return fetch(`${BASE}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: projectId ?? null, question, area: area ?? null }),
    }).then((r) => json<ChatReply>(r));
  },
  projectFile(projectId: string): Promise<ProjectFile> {
    return fetch(`${BASE}/projects/${encodeURIComponent(projectId)}/assistant-file`).then((r) => json<ProjectFile>(r));
  },
  saveProjectFile(projectId: string, content: string): Promise<ProjectFile> {
    return fetch(`${BASE}/projects/${encodeURIComponent(projectId)}/assistant-file`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }).then((r) => json<ProjectFile>(r));
  },
  async clear(projectId?: string | null): Promise<void> {
    const r = await fetch(`${BASE}/chat${q(projectId)}`, { method: "DELETE" });
    if (!r.ok) throw new Error("The conversation could not be cleared.");
  },
};
