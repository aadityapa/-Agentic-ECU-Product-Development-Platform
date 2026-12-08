// Software validation (V&V): test cases approved per System Engineering baseline, and test suites run on a released
// software with verdicts, evidence and attachments. Server: app/api/test_suites.py (app/services/test_catalogue.py,
// app/services/test_suites.py).

/** draft -> reviewed -> approved; changed = its content differs from the reviewed copy; retired = its requirement was removed */
export type TestState = "draft" | "changed" | "reviewed" | "approved" | "retired";

export interface CatalogueTest {
  id: string; featureCode: string; feature: string; document: string; type: string; title: string; requirement: string;
  manual: boolean; pre: string[]; steps: string[]; expected: string[]; pass: string[]; hash: string; written: boolean;
  status: TestState; reviewedBy: string; reviewedAt: string; reviewComment: string; approvedBy: string; approvedAt: string;
  approvedMethod: string; returnedBy: string; returnedAt: string; returnComment: string; carriedFrom: string;
  retiredReason?: string;
  /** the tester's edit (title, preconditions, actions, expected results, pass criteria), kept per baseline */
  edited?: boolean; editedBy?: string; editedAt?: string; editCarriedFrom?: string;
  /** the generated test changed since the edit was made (a newer baseline): keep the edit or take the generated test */
  generatedChanged?: boolean;
  generated?: TestText;
  editHistory?: (TestText & { edited: boolean; by: string; at: string; replacedBy: string; replacedAt: string })[];
}

export interface TestText { title: string; pre: string[]; steps: string[]; expected: string[]; pass: string[] }

export interface Catalogue {
  baselineId: string; baselineLabel: string; tests: CatalogueTest[];
  summary: Record<"total" | TestState, number> & { edited?: number }; reason: string;
}

export type Verdict = "pass" | "fail" | "blocked" | "not_run";
export type SuiteStatus = "draft" | "approved" | "in_execution" | "completed";

export interface Attachment { name: string; size: number; sha256: string; by: string; at: string }
export interface SuiteCase extends Omit<CatalogueTest, "status" | "reviewedBy" | "reviewedAt" | "reviewComment" | "approvedMethod" |
  "returnedBy" | "returnedAt" | "returnComment" | "carriedFrom" | "written" | "edited" | "editedBy" | "editedAt" |
  "editCarriedFrom" | "generatedChanged" | "generated" | "editHistory"> {
  verdict: Verdict; evidence: string; attachments: Attachment[]; by: string; at: string;
  history: { from?: string; to?: string; removed?: string; by: string; at: string }[];
}

export interface SuiteSummary { total: number; executed: number; pass: number; fail: number; blocked: number; not_run: number; open: number }

export interface TestSuite {
  id: string; name: string; baselineId: string; baselineLabel: string; milestone: string; releaseId: string; version: string;
  binary: { name: string; sha256: string } | null; status: SuiteStatus; createdBy: string; createdAt: string;
  approval: { by: string; at: string; method: string; comment: string } | null;
  completedAt: string; completedBy: string; manualComplete: boolean; cases: SuiteCase[]; summary: SuiteSummary;
}

export interface BaselineOption { id: string; label: string; version: string; milestone: string; approvedTests: number }
export interface ReleaseOption {
  id: string; version: string; baselineId: string; baselineLabel: string; milestone: string; createdAt: string;
  binary: { name: string; sha256: string } | null;
}

export interface SuitesView { suites: TestSuite[]; baselines: BaselineOption[]; releases: ReleaseOption[] }

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = "";
    try {
      const b = await r.json();
      detail = typeof b?.detail === "string" ? b.detail : "";
    } catch { /* not JSON */ }
    throw new Error(detail || `Request failed (${r.status}).`);
  }
  return r.json() as Promise<T>;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const send = (url: string, method: string, body?: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
const enc = encodeURIComponent;

export const VERDICT_TEXT: Record<Verdict, string> = { pass: "Pass", fail: "Fail", blocked: "Blocked", not_run: "Not run" };
export const SUITE_STATUS_TEXT: Record<SuiteStatus, string> = {
  draft: "Draft", approved: "Approved for execution", in_execution: "In execution", completed: "Completed",
};

export const testSuitesClient = {
  catalogue: (id: string, baseline = "") =>
    fetch(`${base(id)}/test-catalogue${baseline ? `?baseline=${enc(baseline)}` : ""}`).then((r) => json<Catalogue>(r)),
  reviewTests: (id: string, baselineId: string, testIds: string[] | null, comment: string) =>
    send(`${base(id)}/test-catalogue/review`, "POST", { baselineId, testIds, comment }).then((r) => json<Catalogue>(r)),
  sendBack: (id: string, baselineId: string, testIds: string[], comment: string) =>
    send(`${base(id)}/test-catalogue/send-back`, "POST", { baselineId, testIds, comment }).then((r) => json<Catalogue>(r)),
  editTest: (id: string, baselineId: string, testId: string, text: Partial<TestText>) =>
    send(`${base(id)}/test-catalogue/tests/${enc(testId)}`, "PUT", { baselineId, ...text }).then((r) => json<Catalogue>(r)),
  revertTest: (id: string, baselineId: string, testId: string) =>
    fetch(`${base(id)}/test-catalogue/tests/${enc(testId)}/edit?baseline=${enc(baselineId)}`, { method: "DELETE" }).then((r) => json<Catalogue>(r)),
  keepEdit: (id: string, baselineId: string, testId: string) =>
    send(`${base(id)}/test-catalogue/tests/${enc(testId)}/keep-edit?baseline=${enc(baselineId)}`, "POST").then((r) => json<Catalogue>(r)),
  approveTests: (id: string, baselineId: string, testIds: string[] | null, who: { password?: string; name?: string }) =>
    send(`${base(id)}/test-catalogue/approve`, "POST", { baselineId, testIds, password: who.password ?? "", name: who.name ?? "" })
      .then((r) => json<Catalogue>(r)),

  list: (id: string) => fetch(`${base(id)}/test-suites`).then((r) => json<SuitesView>(r)),
  create: (id: string, body: { name: string; baselineId: string; releaseId: string }) =>
    send(`${base(id)}/test-suites`, "POST", body).then((r) => json<TestSuite>(r)),
  remove: (id: string, sid: string) => fetch(`${base(id)}/test-suites/${enc(sid)}`, { method: "DELETE" }).then((r) => json<SuitesView>(r)),
  approve: (id: string, sid: string, body: { password: string; name: string; comment: string }) =>
    send(`${base(id)}/test-suites/${enc(sid)}/approve`, "POST", body).then((r) => json<TestSuite>(r)),
  complete: (id: string, sid: string) => send(`${base(id)}/test-suites/${enc(sid)}/complete`, "POST").then((r) => json<TestSuite>(r)),
  reopen: (id: string, sid: string) => send(`${base(id)}/test-suites/${enc(sid)}/reopen`, "POST").then((r) => json<TestSuite>(r)),
  record: (id: string, sid: string, tid: string, body: { verdict?: Verdict; evidence?: string }) =>
    send(`${base(id)}/test-suites/${enc(sid)}/cases/${enc(tid)}`, "PUT", body).then((r) => json<TestSuite>(r)),
  attach: (id: string, sid: string, tid: string, files: File[]) => {
    const fd = new FormData();
    for (const f of files) fd.append("files", f, f.name);
    return fetch(`${base(id)}/test-suites/${enc(sid)}/cases/${enc(tid)}/attachments`, { method: "POST", body: fd })
      .then((r) => json<TestSuite>(r));
  },
  attachmentUrl: (id: string, sid: string, tid: string, name: string) =>
    `${base(id)}/test-suites/${enc(sid)}/cases/${enc(tid)}/attachments/${enc(name)}`,
  removeAttachment: (id: string, sid: string, tid: string, name: string) =>
    fetch(`${base(id)}/test-suites/${enc(sid)}/cases/${enc(tid)}/attachments/${enc(name)}`, { method: "DELETE" })
      .then((r) => json<TestSuite>(r)),
};
