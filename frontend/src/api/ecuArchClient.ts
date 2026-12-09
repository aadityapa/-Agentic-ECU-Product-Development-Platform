// AI-driven architecture stage client. AI-generating calls carry a timeout and
// accept an AbortSignal so navigation cancels them.

import type { EcuArchitecture, PortChoice, PortSignals } from "../types/ecuArch";

const BASE = "/api/projects";
const AI_TIMEOUT_MS = 130000;

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

async function postAI<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
  const onExt = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener("abort", onExt);
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    return await json<T>(res);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      if (signal?.aborted) throw e;
      throw new Error(`Timed out after ${Math.round(AI_TIMEOUT_MS / 1000)}s — the AI took too long. Try again.`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onExt);
  }
}

export interface ArchAnswer {
  index: number;
  answer: string;
}

export const ecuArchClient = {
  get(projectId: string): Promise<EcuArchitecture | null> {
    return fetch(`${BASE}/${projectId}/ecu-arch`).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      const t = await r.text();
      return t && t !== "null" ? (JSON.parse(t) as EcuArchitecture) : null;
    });
  },
  open(projectId: string): Promise<{ ok: boolean }> {
    return fetch(`${BASE}/${projectId}/ecu-arch/open`, { method: "POST" }).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      return (await r.json()) as { ok: boolean };
    });
  },
  /** Built from the earlier stages: baseline hardware and features, software requirements, Development Environment Setup. */
  fromStages(projectId: string): Promise<EcuArchitecture> {
    return fetch(`${BASE}/${projectId}/ecu-arch/from-stages`, { method: "POST" }).then((r) => json<EcuArchitecture>(r));
  },
  /** What a port can be mapped to: the network database signals and the finalized hardware signals. */
  portSignals(projectId: string): Promise<PortSignals> {
    return fetch(`${BASE}/${projectId}/ecu-arch/port-signals`).then((r) => json<PortSignals>(r));
  },
  /** The engineer's mapping of one port (null: matched again); the architecture comes back built again with it. */
  choosePort(projectId: string, swc: string, port: string, choice: PortChoice): Promise<EcuArchitecture> {
    return fetch(`${BASE}/${projectId}/ecu-arch/port-map`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ swc, port, choice }),
    }).then((r) => json<EcuArchitecture>(r));
  },
  raiseQueries(projectId: string, signal?: AbortSignal): Promise<EcuArchitecture> {
    return postAI<EcuArchitecture>(`${BASE}/${projectId}/ecu-arch/queries`, undefined, signal);
  },
  answerQueries(projectId: string, answers: ArchAnswer[]): Promise<EcuArchitecture> {
    return fetch(`${BASE}/${projectId}/ecu-arch/queries/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers }),
    }).then((r) => json<EcuArchitecture>(r));
  },
  generate(projectId: string, signal?: AbortSignal): Promise<EcuArchitecture> {
    return postAI<EcuArchitecture>(`${BASE}/${projectId}/ecu-arch/generate`, undefined, signal);
  },
  save(projectId: string, patch: Record<string, unknown>): Promise<EcuArchitecture> {
    return fetch(`${BASE}/${projectId}/ecu-arch/save`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<EcuArchitecture>(r));
  },
  recheck(
    projectId: string,
    patch: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<EcuArchitecture> {
    // Regenerate the architecture honouring the reviewer's check/uncheck + comments.
    return postAI<EcuArchitecture>(`${BASE}/${projectId}/ecu-arch/recheck`, patch, signal);
  },
  artifacts(projectId: string, signal?: AbortSignal): Promise<EcuArchitecture> {
    return postAI<EcuArchitecture>(`${BASE}/${projectId}/ecu-arch/artifacts`, undefined, signal);
  },
};
