// Phase 12 artifact client.

export interface ArtifactValidation {
  valid: boolean;
  issues: string[];
}
export interface Artifact {
  name: string;
  kind: string;
  description: string;
  path: string;
  sizeBytes: number;
  validation: ArtifactValidation;
}
export interface ArtifactSet {
  projectId: string;
  createdAt: string;
  artifacts: Artifact[];
}

const BASE = "/api/projects";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`API ${res.status}`);
  const t = await res.text();
  return (t && t !== "null" ? JSON.parse(t) : null) as T;
}

export const artifactClient = {
  get(projectId: string): Promise<ArtifactSet | null> {
    return fetch(`${BASE}/${projectId}/artifacts`).then((r) => json<ArtifactSet | null>(r));
  },
  generate(projectId: string): Promise<ArtifactSet> {
    return fetch(`${BASE}/${projectId}/artifacts/generate`, { method: "POST" }).then(
      (r) => json<ArtifactSet>(r),
    );
  },
  async download(projectId: string, name: string): Promise<void> {
    const res = await fetch(`${BASE}/${projectId}/artifacts/download/${name}`);
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
