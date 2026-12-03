// Phase 7 requirement client.

import type { Requirement, RequirementPatch } from "../types/requirement";

const BASE = "/api/projects";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const requirementClient = {
  list(projectId: string): Promise<Requirement[]> {
    return fetch(`${BASE}/${projectId}/requirements`).then((r) =>
      json<Requirement[]>(r),
    );
  },

  generate(projectId: string): Promise<Requirement[]> {
    return fetch(`${BASE}/${projectId}/requirements/generate`, {
      method: "POST",
    }).then((r) => json<Requirement[]>(r));
  },

  patch(projectId: string, reqId: string, patch: RequirementPatch): Promise<Requirement> {
    return fetch(`${BASE}/${projectId}/requirements/${reqId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<Requirement>(r));
  },

  approve(projectId: string, ids: string[] = []): Promise<Requirement[]> {
    return fetch(`${BASE}/${projectId}/requirements/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }).then((r) => json<Requirement[]>(r));
  },
};
