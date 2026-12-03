// Guided ECU flow client — build-out (2), refinement (3), platform + L1 (4).
// AI-generating calls use an explicit client-side timeout so the UI surfaces a
// timeout predictably, and accept an optional AbortSignal so a component can
// cancel the request when the user navigates away (loading then stops).

import type {
  EcuExpansion,
  EcuRefinement,
  PlatformRecommendation,
} from "../types/ecuBuild";

const BASE = "/api/projects";
const AI_TIMEOUT_MS = 130000;

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

async function maybe<T>(res: Response): Promise<T | null> {
  if (!res.ok) throw new Error(`API ${res.status}`);
  const text = await res.text();
  return text && text !== "null" ? (JSON.parse(text) as T) : null;
}

async function postAI<T>(
  url: string,
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs = AI_TIMEOUT_MS,
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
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
      // External abort (navigation) is intentional — bubble it up untouched so
      // callers can ignore it. A timeout abort becomes a friendly message.
      if (signal?.aborted) throw e;
      throw new Error(
        `Timed out after ${Math.round(timeoutMs / 1000)}s — the AI took too long. Try again, or lower OPENAI_REASONING_EFFORT.`,
      );
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onExt);
  }
}

export interface ItemSelection {
  id: string;
  selected?: boolean;
  quantity?: number | null;
  detail?: string | null;
}
export interface CategorySelection {
  id: string;
  manualNote?: string;
  items: ItemSelection[];
}
export interface SegmentSave {
  id: string;
  manualNote?: string;
  fields: Record<string, unknown>;
}
export interface OptionSelection {
  id: string;
  selected: boolean;
}
export interface L1Edit {
  id?: string;
  text: string;
  category?: string | null;
}

export const ecuBuildClient = {
  // Stage 2
  get(projectId: string): Promise<EcuExpansion | null> {
    return fetch(`${BASE}/${projectId}/ecu`).then((r) => maybe<EcuExpansion>(r));
  },
  expand(projectId: string, details?: string, signal?: AbortSignal): Promise<EcuExpansion> {
    return postAI<EcuExpansion>(`${BASE}/${projectId}/ecu/expand`, { details: details ?? null }, signal);
  },
  select(projectId: string, categories: CategorySelection[], confirm: boolean): Promise<EcuExpansion> {
    return fetch(`${BASE}/${projectId}/ecu/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categories, confirm }),
    }).then((r) => json<EcuExpansion>(r));
  },

  // Stage 3
  getRefinement(projectId: string): Promise<EcuRefinement | null> {
    return fetch(`${BASE}/${projectId}/ecu/refinement`).then((r) => maybe<EcuRefinement>(r));
  },
  refine(projectId: string, signal?: AbortSignal): Promise<EcuRefinement> {
    return postAI<EcuRefinement>(`${BASE}/${projectId}/ecu/refine`, undefined, signal);
  },
  saveRefinement(projectId: string, segments: SegmentSave[], confirm: boolean): Promise<EcuRefinement> {
    return fetch(`${BASE}/${projectId}/ecu/refine/save`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ segments, confirm }),
    }).then((r) => json<EcuRefinement>(r));
  },

  // Stage 4
  getPlatform(projectId: string): Promise<PlatformRecommendation | null> {
    return fetch(`${BASE}/${projectId}/ecu/platform`).then((r) => maybe<PlatformRecommendation>(r));
  },
  platform(projectId: string, signal?: AbortSignal): Promise<PlatformRecommendation> {
    return postAI<PlatformRecommendation>(`${BASE}/${projectId}/ecu/platform`, undefined, signal);
  },
  savePlatform(
    projectId: string,
    options: OptionSelection[],
    manualNote: string,
    confirm: boolean,
    l1?: L1Edit[],
  ): Promise<PlatformRecommendation> {
    return fetch(`${BASE}/${projectId}/ecu/platform/save`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ options, manualNote, confirm, l1: l1 ?? null }),
    }).then((r) => json<PlatformRecommendation>(r));
  },
};
