// P9 — per-field AI suggestion client.
const BASE = "/api/projects";

export interface FieldSuggestion {
  field: string;
  value: string;
  rationale: string;
  confidence: number;
  alternatives: string[];
  provider: string;
  createdAt: string;
}

export const suggestionClient = {
  suggest(
    projectId: string,
    field: string,
    label = "",
    currentValue = "",
    context?: Record<string, unknown>,
  ): Promise<FieldSuggestion> {
    return fetch(`${BASE}/${projectId}/suggest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ field, label, currentValue, context }),
    }).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      return (await r.json()) as FieldSuggestion;
    });
  },
};
