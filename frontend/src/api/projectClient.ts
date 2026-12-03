// Typed wrapper over the backend project API. This is the ONLY module that
// knows the backend exists. No secrets, no direct KStack/OpenAI calls — ever.

import type {
  Project,
  ProjectSummary,
  ProjectStatus,
  ProjectSetup,
  ProjectSnapshot,
} from "../types/project";

const BASE = "/api/projects";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const projectClient = {
  list(): Promise<ProjectSummary[]> {
    return fetch(BASE).then((r) => json<ProjectSummary[]>(r));
  },

  create(name: string): Promise<Project> {
    return fetch(BASE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }).then((r) => json<Project>(r));
  },

  get(id: string): Promise<Project> {
    return fetch(`${BASE}/${id}`).then((r) => json<Project>(r));
  },

  open(id: string): Promise<Project> {
    return fetch(`${BASE}/${id}/open`, { method: "POST" }).then((r) =>
      json<Project>(r),
    );
  },

  save(project: Project): Promise<Project> {
    return fetch(`${BASE}/${project.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(project),
    }).then((r) => json<Project>(r));
  },

  updateSetup(id: string, setup: ProjectSetup): Promise<Project> {
    return fetch(`${BASE}/${id}/setup`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(setup),
    }).then((r) => json<Project>(r));
  },

  snapshot(id: string): Promise<ProjectSnapshot> {
    return fetch(`${BASE}/${id}/snapshot`).then((r) => json<ProjectSnapshot>(r));
  },

  rename(id: string, name: string): Promise<Project> {
    return fetch(`${BASE}/${id}/name`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }).then((r) => json<Project>(r));
  },

  setStatus(id: string, status: ProjectStatus): Promise<Project> {
    return fetch(`${BASE}/${id}/status?status=${status}`, {
      method: "PATCH",
    }).then((r) => json<Project>(r));
  },

  close(id: string): Promise<Project> {
    return fetch(`${BASE}/${id}/close`, { method: "POST" }).then((r) =>
      json<Project>(r),
    );
  },

  delete(id: string): Promise<void> {
    return fetch(`${BASE}/${id}`, { method: "DELETE" }).then((r) => {
      if (!r.ok && r.status !== 204) {
        throw new Error(`API ${r.status}`);
      }
    });
  },
};
