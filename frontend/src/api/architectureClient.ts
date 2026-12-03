// Phase 9 architecture client.

import type { Architecture } from "../types/architecture";

const BASE = "/api/projects";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const architectureClient = {
  get(projectId: string): Promise<Architecture | null> {
    return fetch(`${BASE}/${projectId}/architecture`).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      const t = await r.text();
      return t && t !== "null" ? (JSON.parse(t) as Architecture) : null;
    });
  },

  generate(projectId: string): Promise<Architecture> {
    return fetch(`${BASE}/${projectId}/architecture/generate`, {
      method: "POST",
    }).then((r) => json<Architecture>(r));
  },

  approve(projectId: string): Promise<Architecture> {
    return fetch(`${BASE}/${projectId}/architecture/approve`, {
      method: "POST",
    }).then((r) => json<Architecture>(r));
  },
};
