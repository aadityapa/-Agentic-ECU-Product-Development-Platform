// Auxiliary requirement inputs (DBC / DID / DTC / datasheet).

export interface AuxInput {
  kind: string;
  filename: string;
  bytes: number;
  textChars: number;
  uploadedAt: string;
}

const BASE = "/api/projects";

export const inputsClient = {
  list(projectId: string): Promise<AuxInput[]> {
    return fetch(`${BASE}/${projectId}/inputs`).then(async (r) => {
      if (!r.ok) throw new Error(`API ${r.status}`);
      return (await r.json()) as AuxInput[];
    });
  },
  upload(projectId: string, kind: string, file: File): Promise<AuxInput> {
    const fd = new FormData();
    fd.append("file", file);
    return fetch(`${BASE}/${projectId}/inputs/${kind}`, { method: "POST", body: fd }).then(async (r) => {
      if (!r.ok) {
        const d = await r.text().catch(() => r.statusText);
        throw new Error(`API ${r.status}: ${d}`);
      }
      return (await r.json()) as AuxInput;
    });
  },
};
