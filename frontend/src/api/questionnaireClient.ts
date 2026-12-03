// Phase 5 questionnaire client.

import type { FieldUpdate, Questionnaire } from "../types/questionnaire";

const BASE = "/api/projects";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const questionnaireClient = {
  get(projectId: string): Promise<Questionnaire> {
    return fetch(`${BASE}/${projectId}/questionnaire`).then((r) =>
      json<Questionnaire>(r),
    );
  },

  update(projectId: string, updates: FieldUpdate[]): Promise<Questionnaire> {
    return fetch(`${BASE}/${projectId}/questionnaire`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates }),
    }).then((r) => json<Questionnaire>(r));
  },
};
