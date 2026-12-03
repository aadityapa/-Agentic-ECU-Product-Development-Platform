// Phase 6 validation client.

import type { ResolutionAction, ValidationIssue } from "../types/validation";

const BASE = "/api/projects";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const validationClient = {
  validate(projectId: string): Promise<ValidationIssue[]> {
    return fetch(`${BASE}/${projectId}/validate`, { method: "POST" }).then((r) =>
      json<ValidationIssue[]>(r),
    );
  },

  issues(projectId: string): Promise<ValidationIssue[]> {
    return fetch(`${BASE}/${projectId}/issues`).then((r) =>
      json<ValidationIssue[]>(r),
    );
  },

  resolve(
    projectId: string,
    issueId: string,
    action: ResolutionAction,
    justification?: string,
    response?: string,
  ): Promise<ValidationIssue> {
    return fetch(`${BASE}/${projectId}/issues/${issueId}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, justification, response }),
    }).then((r) => json<ValidationIssue>(r));
  },
};
