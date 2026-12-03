// Phase 10 controller client.

import type { ControllerResult } from "../types/controller";

const BASE = "/api/projects";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const controllerClient = {
  get(projectId: string): Promise<ControllerResult | null> {
    return fetch(`${BASE}/${projectId}/controller`).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      const t = await r.text();
      return t && t !== "null" ? (JSON.parse(t) as ControllerResult) : null;
    });
  },

  recommend(projectId: string): Promise<ControllerResult> {
    return fetch(`${BASE}/${projectId}/controller/recommend`, {
      method: "POST",
    }).then((r) => json<ControllerResult>(r));
  },

  approve(projectId: string, part: string): Promise<ControllerResult> {
    return fetch(`${BASE}/${projectId}/controller/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ part }),
    }).then((r) => json<ControllerResult>(r));
  },
};
