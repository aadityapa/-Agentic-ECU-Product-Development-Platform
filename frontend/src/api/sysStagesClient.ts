// The System Engineering stages of a project (Collect, Analysis, Sync, HW Signals, System architecture): which input
// each stage last finished for, and the state worked out from it, kept on the server (`syseng_stages.json`) so the
// progress, the Baseline gate and every browser show the same. Backend: app/api/syseng_stages.py.

import type { RequirementIssue } from "./ecuSelectClient";
import type { StageInfo, StageKeys, SysStageId } from "../components/Tabs/sysStages";

export interface SysStagesRecord {
  keys: StageKeys;
  stages: Partial<Record<SysStageId, StageInfo>>;
  /** a created project's sync issues, as answered or skipped since it was saved */
  issues?: RequirementIssue[];
  updatedAt?: string;
}

const url = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/syseng-stages`;

export const sysStagesClient = {
  async get(projectId: string): Promise<SysStagesRecord | null> {
    const r = await fetch(url(projectId));
    if (!r.ok) return null;
    const v = (await r.json()) as SysStagesRecord | null;
    return v && typeof v === "object" ? v : null;
  },
  async save(projectId: string, rec: SysStagesRecord): Promise<void> {
    await fetch(url(projectId), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(rec) });
  },
};
