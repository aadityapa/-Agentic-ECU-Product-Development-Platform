// Project information (Project setup) and the project's own documents. Server: app/api/project_info.py.

export const STATUSES = ["RFI", "RFQ", "Nominated", "Development", "SOP", "EOL"] as const;
export type ProjectPhase = (typeof STATUSES)[number] | "";
export const NETWORKS = ["CAN", "CAN FD", "LIN", "FlexRay", "Ethernet"] as const;
export const DOC_SLOTS = ["customer_specs", "sor", "nda", "change_requests"] as const;
export type DocSlot = (typeof DOC_SLOTS)[number];

export interface ProjectInfo {
  projectCode: string;
  status: ProjectPhase;
  customer: { oem: string; plant: string; partNumber: string; projectCode: string };
  contacts: {
    customerTechLead: string; customerPurchasing: string; ourProjectManager: string;
    ourSystemLead: string; ourQualityLead: string; ourSales: string;
  };
  commercial: {
    rfiNumber: string; rfiDate: string; rfqNumber: string; rfqDate: string;
    quoteRef: string; targetPrice: string; annualVolumes: string; poRef: string;
  };
  milestones: { kickoff: string; aSample: string; bSample: string; cSample: string; dv: string; pv: string; ppap: string; sop: string };
  technical: { mcu: string; autosar: string; networks: string[]; supplyVoltage: "" | "12 V" | "24 V" | "48 V"; temperatureRange: string };
  compliance: {
    asil: "" | "QM" | "A" | "B" | "C" | "D"; cybersecurity: "" | "Required" | "Not required";
    aspice: "" | "Level 1" | "Level 2" | "Level 3"; customerStandards: string;
  };
  updatedAt: string;
}

export interface ProjectDocument { name: string; size: number; addedAt: string }
export type ProjectDocuments = Record<DocSlot, ProjectDocument[]>;

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = "";
    try {
      const b = await r.json();
      detail = typeof b.detail === "string" ? b.detail : Array.isArray(b.detail) ? b.detail.map((d: { msg?: string }) => d.msg).join("; ") : "";
    } catch { /* no JSON */ }
    throw new Error(detail || `Request failed (${r.status}).`);
  }
  return r.json() as Promise<T>;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}`;

export const projectInfoClient = {
  get: (id: string) => fetch(`${base(id)}/info`).then((r) => json<ProjectInfo>(r)),
  save: (id: string, info: ProjectInfo) =>
    fetch(`${base(id)}/info`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(info) })
      .then((r) => json<ProjectInfo>(r)),
  documents: (id: string) => fetch(`${base(id)}/project-docs`).then((r) => json<ProjectDocuments>(r)),
  addDocuments: (id: string, slot: DocSlot, files: File[]) => {
    const fd = new FormData();
    for (const f of files) fd.append("files", f, f.name);
    return fetch(`${base(id)}/project-docs/${slot}`, { method: "POST", body: fd }).then((r) => json<ProjectDocument[]>(r));
  },
  removeDocument: async (id: string, slot: DocSlot, name: string) => {
    const r = await fetch(`${base(id)}/project-docs/${slot}/${encodeURIComponent(name)}`, { method: "DELETE" });
    if (!r.ok && r.status !== 404) await json(r);
  },
};
