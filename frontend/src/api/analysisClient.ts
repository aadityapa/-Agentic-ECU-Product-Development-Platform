// Phase 4 analysis client. Analysis runs server-side (OpenAI or mock); the
// browser only receives sanitized structured results.

import type { AnalysisSummary } from "../types/analysis";

const BASE = "/api/projects";

export interface AiStatus {
  provider: "openai" | "mock";
  keyConfigured: boolean;
  sdkInstalled: boolean;
}

export interface AiInteraction {
  at: string;
  provider: string;
  operation: string;
  inputChars: number;
  outputItems: number;
  injectionAttempts: number;
  request: string;
  response: string;
}

export interface ClarificationAnswer {
  index: number;
  answer: string;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

const AI_TIMEOUT_MS = 130000;
async function postAI<T>(url: string, timeoutMs = AI_TIMEOUT_MS): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "POST", signal: ctrl.signal });
    return await json<T>(res);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error(
        `Timed out after ${Math.round(timeoutMs / 1000)}s — the AI took too long. Try again, or lower OPENAI_REASONING_EFFORT.`,
      );
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export const analysisClient = {
  status(): Promise<AiStatus> {
    return fetch(`/api/ai/status`).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      return (await r.json()) as AiStatus;
    });
  },

  aiLog(projectId: string): Promise<AiInteraction[]> {
    return fetch(`/api/projects/${projectId}/ai-log`).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      return (await r.json()) as AiInteraction[];
    });
  },

  analyze(projectId: string): Promise<AnalysisSummary> {
    return postAI<AnalysisSummary>(`${BASE}/${projectId}/analyze`);
  },

  get(projectId: string): Promise<AnalysisSummary | null> {
    return fetch(`${BASE}/${projectId}/analysis`).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      const text = await r.text();
      return text && text !== "null" ? (JSON.parse(text) as AnalysisSummary) : null;
    });
  },

  saveClarifications(
    projectId: string,
    answers: ClarificationAnswer[],
  ): Promise<AnalysisSummary> {
    return fetch(`${BASE}/${projectId}/analysis/clarifications`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers }),
    }).then((r) => json<AnalysisSummary>(r));
  },

  confirmEcu(projectId: string, ecuType: string): Promise<AnalysisSummary> {
    return fetch(`${BASE}/${projectId}/analysis/confirm-ecu`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ecuType }),
    }).then((r) => json<AnalysisSummary>(r));
  },
};
