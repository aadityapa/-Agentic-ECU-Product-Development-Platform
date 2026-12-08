import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SoftwareValidationArea } from "../SoftwareValidation/SoftwareValidationArea";
import { TestSpecView } from "../Wizard/TestSpecView";
import type { Catalogue, CatalogueTest, SuiteCase, SuitesView, TestSuite } from "../../api/testSuitesClient";
import type { Project } from "../../types/project";
import fixture from "./testSpec.fixture.json";

const project = { id: "p1", name: "VCU", workflow: [], tabAvailability: {} } as unknown as Project;

const tc = (id: string, extra: Partial<SuiteCase> = {}): SuiteCase => ({
  id, featureCode: "PWR", feature: "Power Mode", document: "FS_01.docx", type: "Functional", title: `${id} title`,
  requirement: "FS_01 · State transition T03", manual: false, pre: ["VCU_VehState == 2"], steps: ["Set BMS_ContactorSts = 2"],
  expected: ["VCU_MCU_EnaReq == 1 within 100 ms"], pass: [], hash: "h", approvedBy: "Asha", approvedAt: "",
  verdict: "not_run", evidence: "", attachments: [], by: "", at: "", history: [], ...extra,
});

const summary = (cases: SuiteCase[]) => {
  const n = (v: string) => cases.filter((c) => c.verdict === v).length;
  const executed = n("pass") + n("fail") + n("blocked");
  return { total: cases.length, executed, pass: n("pass"), fail: n("fail"), blocked: n("blocked"), not_run: n("not_run"), open: cases.length - executed };
};

const suite = (status: TestSuite["status"], cases = [tc("TS_PWR_001"), tc("TS_PWR_002")]): TestSuite => ({
  id: "SUITE-001", name: "Validation of 1.2.0 on SYS-BL v1.0", baselineId: "BL-001", baselineLabel: "SYS-BL v1.0", milestone: "B-sample",
  releaseId: "REL-001", version: "1.2.0", binary: { name: "VCU_1.2.0.hex", sha256: "ab".repeat(32) }, status, createdBy: "Asha",
  createdAt: "2026-12-08T10:00:00+00:00", approval: status === "draft" ? null : { by: "Ravi", at: "2026-12-08T10:05:00+00:00", method: "name typed (sign-in off)", comment: "" },
  completedAt: "", completedBy: "", manualComplete: false, cases, summary: summary(cases),
});

const options = {
  baselines: [{ id: "BL-001", label: "SYS-BL v1.0", version: "1.0", milestone: "B-sample", approvedTests: 2 },
              { id: "BL-002", label: "SYS-BL v1.1", version: "1.1", milestone: "B-sample", approvedTests: 0 }],
  releases: [{ id: "REL-001", version: "1.2.0", baselineId: "BL-001", baselineLabel: "SYS-BL v1.0", milestone: "B-sample", createdAt: "", binary: null },
             { id: "REL-002", version: "1.3.0", baselineId: "BL-002", baselineLabel: "SYS-BL v1.1", milestone: "B-sample", createdAt: "", binary: null }],
};

let calls: { url: string; method: string; body: unknown }[] = [];
const ok = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

function serve(handler: (url: string, method: string, body: any) => unknown) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url === "/api/auth/status") return ok({ enabled: false, setupNeeded: false, user: null });
    const out = handler(url, method, body);
    if (out && typeof out === "object" && "error" in (out as object)) return ok({ detail: (out as { error: string }).error }, 400);
    return ok(out);
  }));
}

beforeEach(() => vi.unstubAllGlobals());

describe("Software validation", () => {
  it("creates a suite from a baseline, then a release built on it", async () => {
    let view: SuitesView = { suites: [], ...options };
    serve((url, method) => {
      if (method === "POST" && url === "/api/projects/p1/test-suites") { view = { ...view, suites: [suite("draft")] }; return suite("draft"); }
      return view;
    });
    render(<SoftwareValidationArea project={project} />);
    await userEvent.click(await screen.findByRole("button", { name: "New test suite" }));
    const form = screen.getByRole("region", { name: "New test suite" });
    expect(within(form).getByRole("button", { name: "Create test suite" })).toBeDisabled();
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Baseline" }), "BL-001");
    // only the releases built from that baseline are offered
    const rel = within(form).getByRole("combobox", { name: "Released software" });
    expect(within(rel).queryByRole("option", { name: /1\.3\.0/ })).toBeNull();
    expect(form).toHaveTextContent("2 test cases approved for SYS-BL v1.0 go into the suite.");
    await userEvent.selectOptions(rel, "REL-001");
    await userEvent.click(within(form).getByRole("button", { name: "Create test suite" }));
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ body: { baselineId: "BL-001", releaseId: "REL-001", name: "" } });
    expect(await screen.findByRole("region", { name: "Test suite SUITE-001" })).toHaveTextContent("Draft");
  });

  it("takes the baseline from a release chosen first, and shows the server's refusal", async () => {
    serve((_url, method) => (method === "POST" ? { error: "No test case is approved for SYS-BL v1.1: approve the test cases in Test specification first." }
      : { suites: [], ...options }));
    render(<SoftwareValidationArea project={project} />);
    await userEvent.click(await screen.findByRole("button", { name: "New test suite" }));
    const form = screen.getByRole("region", { name: "New test suite" });
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Released software" }), "REL-002");
    expect(within(form).getByRole("combobox", { name: "Baseline" })).toHaveValue("BL-002");
    expect(form).toHaveTextContent("No test case is approved for SYS-BL v1.1 yet");
    await userEvent.click(within(form).getByRole("button", { name: "Create test suite" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("approve the test cases in Test specification first");
  });

  it("approves a draft for execution; verdicts are locked until then", async () => {
    let cur = suite("draft");
    serve((url) => {
      if (url.endsWith("/approve")) { cur = suite("approved"); return cur; }
      return { suites: [cur], ...options };
    });
    render(<SoftwareValidationArea project={project} />);
    const detail = await screen.findByRole("region", { name: "Test suite SUITE-001" });
    expect(within(detail).getByRole("combobox", { name: "Verdict of TS_PWR_001" })).toBeDisabled();
    await userEvent.click(within(detail).getByRole("button", { name: "Approve for execution" }));
    await userEvent.type(await within(detail).findByRole("textbox", { name: "Your name" }), "Ravi");
    await userEvent.click(within(within(detail).getByRole("group", { name: "Approve for execution" })).getByRole("button", { name: "Approve for execution" }));
    expect(calls.find((c) => c.url.endsWith("/approve"))).toMatchObject({ body: { name: "Ravi", password: "" } });
    expect(await within(detail).findByText("Approved for execution")).toBeInTheDocument();
    expect(within(detail).getByRole("combobox", { name: "Verdict of TS_PWR_001" })).toBeEnabled();
  });

  it("records verdict, evidence and an attachment, with the progress counts", async () => {
    let cur = suite("approved");
    serve((url, method, body) => {
      if (method === "PUT") {
        cur = suite("in_execution", [tc("TS_PWR_001", { verdict: body.verdict ?? "fail", evidence: body.evidence ?? "" }), tc("TS_PWR_002")]);
        return cur;
      }
      if (url.endsWith("/attachments")) {
        cur = suite("in_execution", [tc("TS_PWR_001", { verdict: "fail", attachments: [{ name: "trace.blf", size: 2048, sha256: "x", by: "Ravi", at: "" }] }), tc("TS_PWR_002")]);
        return cur;
      }
      return { suites: [cur], ...options };
    });
    render(<SoftwareValidationArea project={project} />);
    const detail = await screen.findByRole("region", { name: "Test suite SUITE-001" });
    expect(within(detail).getByLabelText("Execution progress")).toHaveTextContent("0 / 2 executed");
    await userEvent.selectOptions(within(detail).getByRole("combobox", { name: "Verdict of TS_PWR_001" }), "fail");
    expect(calls.find((c) => c.method === "PUT")).toMatchObject({ url: "/api/projects/p1/test-suites/SUITE-001/cases/TS_PWR_001", body: { verdict: "fail" } });
    expect(await within(detail).findByText("1 / 2")).toBeInTheDocument();
    expect(within(detail).getByLabelText("Execution progress")).toHaveTextContent("1 fail");
    await userEvent.click(within(detail).getByRole("button", { name: /TS_PWR_001/ }));
    await userEvent.type(within(detail).getByRole("textbox", { name: "Evidence of TS_PWR_001" }), "EnaReq stayed 0");
    await userEvent.click(within(detail).getByRole("button", { name: "Save evidence" }));
    expect(calls.filter((c) => c.method === "PUT").pop()).toMatchObject({ body: { evidence: "EnaReq stayed 0" } });
    const file = new File(["trace"], "trace.blf");
    await userEvent.upload(within(detail).getByLabelText("Attach files to TS_PWR_001"), file);
    const up = calls.find((c) => c.url.endsWith("/attachments"))!;
    expect(up.method).toBe("POST");
    expect((up.body as FormData).get("files")).toBeInstanceOf(File);
    const link = await within(detail).findByRole("link", { name: "trace.blf" });
    expect(link).toHaveAttribute("href", "/api/projects/p1/test-suites/SUITE-001/cases/TS_PWR_001/attachments/trace.blf");
  });
});

describe("a suite's test cases, feature-wise", () => {
  it("groups them per feature with counts, collapses a feature and filters by feature and verdict", async () => {
    const imm = (id: string, extra: Partial<SuiteCase> = {}) => tc(id, { featureCode: "IMM", feature: "Immobilizer", ...extra });
    const cur = suite("in_execution", [tc("TS_PWR_001", { verdict: "pass" }), tc("TS_PWR_002", { verdict: "fail" }), tc("TS_PWR_003"),
      imm("TS_IMM_001", { verdict: "blocked" }), imm("TS_IMM_002")]);
    serve(() => ({ suites: [cur], ...options }));
    render(<SoftwareValidationArea project={project} />);
    const detail = await screen.findByRole("region", { name: "Test suite SUITE-001" });
    const pwr = within(detail).getByRole("region", { name: "Feature Power Mode (PWR)" });
    const immG = within(detail).getByRole("region", { name: "Feature Immobilizer (IMM)" });
    expect(pwr).toHaveTextContent("3 test cases · 2 / 3 executed · 1 pass · 1 fail · 0 blocked");
    expect(immG).toHaveTextContent("2 test cases · 1 / 2 executed · 0 pass · 0 fail · 1 blocked");
    expect(within(pwr).getAllByRole("listitem")).toHaveLength(3);
    // collapse a feature
    await userEvent.click(within(pwr).getByRole("button", { name: /^Power Mode/ }));
    expect(within(pwr).queryByRole("list")).toBeNull();
    await userEvent.click(within(pwr).getByRole("button", { name: /^Power Mode/ }));
    // the verdict filter works inside the groups; a group with nothing left is hidden
    await userEvent.click(within(detail).getByRole("button", { name: "Fail 1" }));
    expect(within(within(detail).getByRole("region", { name: "Feature Power Mode (PWR)" })).getAllByRole("listitem")).toHaveLength(1);
    expect(within(detail).queryByRole("region", { name: "Feature Immobilizer (IMM)" })).toBeNull();
    // the feature filter shows one feature
    await userEvent.click(within(detail).getByRole("button", { name: "All 5" }));
    await userEvent.selectOptions(within(detail).getByRole("combobox", { name: "Feature" }), "IMM");
    expect(within(detail).queryByRole("region", { name: "Feature Power Mode (PWR)" })).toBeNull();
    expect(within(within(detail).getByRole("region", { name: "Feature Immobilizer (IMM)" })).getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("test case review and approval in Test specification", () => {
  const ids = fixture.features.flatMap((f) => f.tests.map((t) => t.id));
  const row = (id: string, status: CatalogueTest["status"]): CatalogueTest => ({
    ...tc(id), status, written: false, reviewedBy: status === "reviewed" || status === "approved" ? "Asha" : "", reviewedAt: "",
    reviewComment: "", approvedBy: status === "approved" ? "Ravi" : "", approvedAt: "", approvedMethod: "", returnedBy: "",
    returnedAt: "", returnComment: "", carriedFrom: "",
  });
  const catalogue = (st: Record<string, CatalogueTest["status"]>): Catalogue => {
    const tests = ids.map((id) => row(id, st[id] ?? "draft"));
    const n = (s: string) => tests.filter((t) => t.status === s).length;
    return { baselineId: "BL-001", baselineLabel: "SYS-BL v1.0", tests, reason: "",
      summary: { total: tests.length, draft: n("draft"), changed: n("changed"), reviewed: n("reviewed"), approved: n("approved"), retired: n("retired") } };
  };
  const specView = {
    stage: "vv", stageLabel: "Validation & Verification", baselineId: "BL-001", baselineLabel: "SYS-BL v1.0", questions: [],
    summary: { total: 3, reviewed: 2, done: 1, questions: 0, linked: 1, testable: 2, covered: 1, pending: 1, coverage: 50 },
    features: [{ code: "PWR", short: "FS_01", name: "Power Mode", document: "", asil: "", purpose: "", derived: false, states: [], transitions: [], signals: [],
      requirements: [{ key: "PWR:PWR-REQ-004", id: "PWR-REQ-004", text: "On timeout the VCU shall open the contactors.", asil: "", type: "Functional",
        verification: "", where: "", derived: false, signals: [], notes: [], hash: "h", status: "accepted", by: "", at: "", changed: false,
        suspect: false, question: null, links: null, testStates: {}, coverage: "no_tests" }] }],
  };

  it("reviews, then approves with the name; shows coverage and generates tests for a pending requirement", async () => {
    let st: Record<string, CatalogueTest["status"]> = {};
    serve((url, _m, body) => {
      if (url.endsWith("/test-catalogue/review")) { for (const i of body.testIds ?? ids) st = { ...st, [i]: "reviewed" }; return catalogue(st); }
      if (url.endsWith("/test-catalogue/approve")) { for (const i of body.testIds ?? ids) st = { ...st, [i]: "approved" }; return catalogue(st); }
      if (url.includes("/test-catalogue")) return catalogue(st);
      if (url.endsWith("/spec-analysis/vv/generate")) return specView;
      if (url.includes("/spec-analysis/vv")) return specView;
      return fixture;
    });
    render(<TestSpecView source={{ kind: "project", projectId: "p1" }} approvalProjectId="p1" />);
    const bar = await screen.findByTestId("test-approval");
    expect(bar).toHaveTextContent("Test cases for SYS-BL v1.0: 20 draft · 0 reviewed · 0 approved");
    expect(await within(bar).findByLabelText("Test coverage")).toHaveTextContent("Test coverage 1 / 2 accepted requirements (50 %) · 1 pending test specification");
    expect(within(bar).getByRole("button", { name: "Approve all reviewed (0)" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /TS_PWR_003/ }));
    let sheet = screen.getByRole("article", { name: "TS_PWR_003" });
    expect(sheet).toHaveTextContent("Draft");
    expect(within(sheet).queryByRole("button", { name: "Approve" })).toBeNull();      // approval only after review
    await userEvent.type(within(sheet).getByRole("textbox", { name: "Comment on TS_PWR_003" }), "steps checked");
    await userEvent.click(within(sheet).getByRole("button", { name: "Mark reviewed" }));
    expect(calls.find((c) => c.url.endsWith("/review"))).toMatchObject({ body: { baselineId: "BL-001", testIds: ["TS_PWR_003"], comment: "steps checked" } });
    sheet = screen.getByRole("article", { name: "TS_PWR_003" });
    await userEvent.click(await within(sheet).findByRole("button", { name: "Approve" }));
    await userEvent.type(await within(sheet).findByRole("textbox", { name: "Your name" }), "Ravi");
    await userEvent.click(within(within(sheet).getByRole("group", { name: "Approve test cases" })).getByRole("button", { name: "Approve" }));
    expect(calls.find((c) => c.url.endsWith("/approve"))).toMatchObject({ body: { testIds: ["TS_PWR_003"], name: "Ravi", password: "" } });
    expect(await within(screen.getByRole("article", { name: "TS_PWR_003" })).findByText(/^Approved/)).toBeInTheDocument();
    // send back needs a reason
    expect(within(screen.getByRole("article", { name: "TS_PWR_003" })).getByRole("button", { name: "Send back to draft" })).toBeDisabled();
    // pending requirement: generate its test cases from here
    await userEvent.click(within(bar).getByRole("button", { name: "Show pending requirements (1)" }));
    const list = within(bar).getByRole("list", { name: "Pending test specification" });
    expect(list).toHaveTextContent("PWR-REQ-004");
    await userEvent.click(within(list).getByRole("button", { name: "Generate test cases" }));
    expect(calls.find((c) => c.url.endsWith("/spec-analysis/vv/generate"))).toMatchObject({ body: { keys: ["PWR:PWR-REQ-004"] } });
  });
});

describe("editing a test case's steps in Test specification", () => {
  const ids = fixture.features.flatMap((f) => f.tests.map((t) => t.id));
  const base = (id: string): CatalogueTest => ({
    ...tc(id, { title: `${id} title`, pre: ["VCU_VehState == 2"], steps: ["Set BMS_ContactorSts = 2"], expected: ["VCU_MCU_EnaReq == 1"], pass: ["Enable within 100 ms"] }),
    status: "approved", written: false, reviewedBy: "Asha", reviewedAt: "", reviewComment: "", approvedBy: "Ravi", approvedAt: "",
    approvedMethod: "", returnedBy: "", returnedAt: "", returnComment: "", carriedFrom: "", edited: false,
  });
  const cat = (rows: CatalogueTest[]): Catalogue => ({
    baselineId: "BL-001", baselineLabel: "SYS-BL v1.0", tests: rows, reason: "",
    summary: { total: rows.length, draft: 0, changed: rows.filter((r) => r.status === "changed").length, reviewed: 0,
      approved: rows.filter((r) => r.status === "approved").length, retired: 0 },
  });

  it("edits, reorders and saves the steps; the edited test goes back to review and shows its edit", async () => {
    let rows = ids.map(base);
    serve((url, method, body) => {
      if (method === "PUT" && url.includes("/test-catalogue/tests/TS_PWR_003")) {
        rows = rows.map((r) => (r.id === "TS_PWR_003" ? { ...r, ...body, status: "changed", edited: true, editedBy: "Asha", editedAt: "2026-12-08T12:40:00",
          generatedChanged: false, generated: { title: r.title, pre: r.pre, steps: r.steps, expected: r.expected, pass: r.pass }, editHistory: [] } : r));
        return cat(rows);
      }
      if (url.includes("/test-catalogue")) return cat(rows);
      if (url.includes("/spec-analysis/vv")) return { features: [], summary: { total: 0, reviewed: 0, done: 0, questions: 0, linked: 0 } };
      return fixture;
    });
    render(<TestSpecView source={{ kind: "project", projectId: "p1" }} approvalProjectId="p1" />);
    await screen.findByTestId("test-approval");
    await userEvent.click(screen.getByRole("button", { name: /TS_PWR_003/ }));
    const sheet = () => screen.getByRole("article", { name: "TS_PWR_003" });
    await userEvent.click(await within(sheet()).findByRole("button", { name: "Edit steps" }));
    const ed = within(sheet()).getByRole("region", { name: "Edit TS_PWR_003" });
    expect(ed).toHaveTextContent("it goes back to review and approval");
    const actions = within(ed).getByRole("group", { name: "Test actions" });
    await userEvent.clear(within(actions).getByRole("textbox", { name: "Test actions line 1" }));
    await userEvent.type(within(actions).getByRole("textbox", { name: "Test actions line 1" }), "Close the contactors");
    await userEvent.click(within(actions).getByRole("button", { name: "+ Add line" }));
    await userEvent.type(within(actions).getByRole("textbox", { name: "Test actions line 2" }), "Wait 50 ms");
    await userEvent.click(within(actions).getByRole("button", { name: "Move Test actions line 2 up" }));
    const pre = within(ed).getByRole("group", { name: "Preconditions" });
    await userEvent.click(within(pre).getByRole("button", { name: "Delete Preconditions line 1" }));
    await userEvent.click(within(ed).getByRole("button", { name: "Save test case" }));
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/api/projects/p1/test-catalogue/tests/TS_PWR_003");
    expect(put.body).toMatchObject({ baselineId: "BL-001", steps: ["Wait 50 ms", "Close the contactors"], pre: [], expected: ["VCU_MCU_EnaReq == 1"] });
    expect(await within(sheet()).findByText("Edited")).toBeInTheDocument();
    expect(sheet()).toHaveTextContent("Wait 50 ms");
    expect(within(sheet()).getByText(/^Changed since review/)).toBeInTheDocument();
  });

  it("asks what to do when the generated test changed under an edit", async () => {
    const rows = ids.map((id) => (id === "TS_PWR_003" ? { ...base(id), status: "changed" as const, edited: true, editedBy: "Asha", generatedChanged: true,
      steps: ["My procedure"], generated: { title: "gen", pre: [], steps: ["Generated step"], expected: ["x"], pass: [] }, editHistory: [] } : base(id)));
    serve((url) => (url.includes("/test-catalogue") ? cat(rows) : url.includes("/spec-analysis/vv")
      ? { features: [], summary: { total: 0, reviewed: 0, done: 0, questions: 0, linked: 0 } } : fixture));
    render(<TestSpecView source={{ kind: "project", projectId: "p1" }} approvalProjectId="p1" />);
    await screen.findByTestId("test-approval");
    await userEvent.click(screen.getByRole("button", { name: /TS_PWR_003/ }));
    const alert = await within(screen.getByRole("article", { name: "TS_PWR_003" })).findByRole("alert", { name: "Generated test changed" });
    expect(alert).toHaveTextContent("My procedure");
    expect(alert).toHaveTextContent("Generated step");
    await userEvent.click(within(alert).getByRole("button", { name: "Keep my edit" }));
    expect(calls.find((c) => c.url.includes("/keep-edit"))).toMatchObject({ url: "/api/projects/p1/test-catalogue/tests/TS_PWR_003/keep-edit?baseline=BL-001" });
    await userEvent.click(within(alert).getByRole("button", { name: "Take generated" }));
    expect(calls.find((c) => c.method === "DELETE")).toMatchObject({ url: "/api/projects/p1/test-catalogue/tests/TS_PWR_003/edit?baseline=BL-001" });
  });
});
