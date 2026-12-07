import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SpecAnalysisArea, SpecQuestionsPanel } from "../SpecAnalysis/SpecAnalysisArea";
import type { SpecQuestion, SpecRequirement, SpecView } from "../../api/specAnalysisClient";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "VCU", workflow: [], tabAvailability: {} } as unknown as Project;

const sig = (name: string, via: string, out: boolean, extra = {}) => ({
  name, via, out, bus: via === "can" ? "PT-CAN" : "", msg: "", msgId: "", node: "", cycle: null, timeout: null, init: "",
  pin: via === "hw" ? "X1.02" : "", pinName: "", unit: "", kind: "", desc: "", enum: {}, lo: null, hi: null, debounce: null, ...extra,
});

const req = (id: string, text: string, signals: string[], extra: Partial<SpecRequirement> = {}): SpecRequirement => ({
  key: `PWR:${id}`, id, text, asil: "", type: "Functional", verification: "Test", where: "6 Requirements", derived: false,
  signals, notes: [], hash: id, status: "", by: "", at: "", changed: false, suspect: false, question: null, links: null, ...extra,
});

const viewOf = (reqs: SpecRequirement[], stage: "vv" | "swdesign" = "vv"): SpecView => ({
  stage, stageLabel: stage === "vv" ? "Validation & Verification" : "Software Design", baselineId: "BL-001", baselineLabel: "SYS-BL v1.2",
  features: [{
    code: "PWR", short: "FS_01", name: "Power Mode Management", document: "VCU2W_FS_01_PWR.docx", asil: "ASIL B", purpose: "", derived: false,
    states: ["STANDBY", "READY"], transitions: [],
    signals: [sig("BMS_ContactorSts", "can", false, { msgId: "0x2A0", msg: "BMS_Sts1", cycle: 20 }), sig("HW_KL15_In", "hw", false), sig("VCU_MCU_EnaReq", "can", true)],
    requirements: reqs,
  }],
  summary: { total: reqs.length, reviewed: 0, done: 0, questions: 0, linked: 0 }, questions: [],
});

const R1 = () => req("PWR-REQ-001", "On HW_KL15_In = 1 the VCU shall enter STANDBY.", ["HW_KL15_In"]);
const R3 = (extra: Partial<SpecRequirement> = {}) =>
  req("PWR-REQ-003", "When BMS_ContactorSts = Closed the VCU shall set VCU_MCU_EnaReq = Enable.", ["BMS_ContactorSts", "VCU_MCU_EnaReq"],
    { notes: ["PWR_tX has no value in the document: a test or an implementation needs one."], ...extra });

const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
let calls: { url: string; body: unknown }[] = [];
const last = () => calls[calls.length - 1];
const rows = (list: HTMLElement) => list.querySelectorAll(":scope > li");

function serve(handler: (url: string, body: any) => unknown) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    return ok(handler(url, body));
  }));
}

beforeEach(() => vi.unstubAllGlobals());

describe("System specification analysis", () => {
  it("shows the features, the block diagram and the requirements; a signal filters them", async () => {
    serve(() => viewOf([R1(), R3()]));
    render(<SpecAnalysisArea project={project} stage="vv" />);
    expect(await screen.findByText(/works on/)).toHaveTextContent("Validation & Verification works on SYS-BL v1.2");
    expect(screen.getByRole("img", { name: "Block diagram of Power Mode Management" })).toBeInTheDocument();
    const reqs = screen.getByRole("list", { name: "Requirements" });
    expect(rows(reqs)).toHaveLength(2);
    expect(screen.getByRole("list", { name: "Review notes" })).toHaveTextContent("PWR_tX has no value");
    await userEvent.click(screen.getByRole("button", { name: /^BMS_ContactorSts: PT-CAN · 0x2A0 BMS_Sts1 · 20 ms/ }));
    expect(screen.getByText(/Showing 1 of 2 requirements/)).toBeInTheDocument();
    expect(rows(reqs)).toHaveLength(1);
    // generate stays off until the requirement is accepted
    expect(within(reqs).getByRole("button", { name: "Generate test cases" })).toBeDisabled();
  });

  it("accepts, generates test cases and opens one", async () => {
    const tests = [{ id: "TS_PWR_001", title: "T03 PRE_READY to READY", type: "Functional", manual: false, pre: ["VCU_VehState == 2"],
      steps: ["Set BMS_ContactorSts = 2 (Closed)"], expected: ["VCU_MCU_EnaReq == 1 (Enable) within 100 ms"], pass: ["ok"], fromSpec: true }];
    serve((url) => {
      if (url.endsWith("/review")) return viewOf([R1(), R3({ status: "accepted" })]);
      if (url.endsWith("/generate")) return viewOf([R1(), R3({ status: "accepted", links: { tests, hash: "h", by: "", at: "", baselineId: "BL-001" } })]);
      return viewOf([R1(), R3()]);
    });
    render(<SpecAnalysisArea project={project} stage="vv" />);
    const row = (await screen.findByText(/When BMS_ContactorSts/)).closest("li")!;
    await userEvent.click(within(row as HTMLElement).getByRole("button", { name: "Accept" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/vv/review", body: { keys: ["PWR:PWR-REQ-003"], status: "accepted" } });
    const row2 = screen.getByText(/When BMS_ContactorSts/).closest("li") as HTMLElement;
    await userEvent.click(within(row2).getByRole("button", { name: "Generate test cases" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/vv/generate", body: { keys: ["PWR:PWR-REQ-003"] } });
    await userEvent.click(await screen.findByRole("button", { name: "TS_PWR_001" }));
    const drawer = screen.getByRole("complementary", { name: "Test case" });
    expect(drawer).toHaveTextContent("Verifies PWR-REQ-003");
    expect(drawer).toHaveTextContent("VCU_MCU_EnaReq == 1 (Enable) within 100 ms");
  });

  it("sends a question with the review note as its first draft", async () => {
    const q: SpecQuestion = { id: "Q-001", stage: "vv", key: "PWR:PWR-REQ-003", reqId: "PWR-REQ-003", feature: "Power Mode Management", featureCode: "PWR",
      document: "", where: "", requirement: "", baselineId: "BL-001", baselineLabel: "SYS-BL v1.2", text: "PWR_tX?", by: "Asha", at: "",
      status: "open", answer: "", outcome: "", answeredBy: "", answeredAt: "" };
    serve((url) => (url.endsWith("/question") ? viewOf([R1(), R3({ status: "question", question: q })]) : viewOf([R1(), R3()])));
    render(<SpecAnalysisArea project={project} stage="vv" />);
    const row = (await screen.findByText(/When BMS_ContactorSts/)).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Question" }));
    expect(within(row).getByRole("textbox", { name: "Question on PWR-REQ-003" })).toHaveValue(
      "PWR_tX has no value in the document: a test or an implementation needs one.");
    await userEvent.click(within(row).getByRole("button", { name: "Send to System Engineering" }));
    expect(last()?.url).toBe("/api/projects/p1/spec-analysis/vv/question");
    const row2 = screen.getByText(/When BMS_ContactorSts/).closest("li") as HTMLElement;
    expect(within(row2).getByText("Question open")).toBeInTheDocument();
    expect(within(row2).getByRole("button", { name: "Accept" })).toBeDisabled();
    expect(within(row2).getByRole("button", { name: "Withdraw" })).toBeInTheDocument();
  });

  it("Software Design shows the software requirement with its SWC, runnable and ports", async () => {
    const swr = { id: "SWR_PWR_003", text: "x", swc: "SWC_Pwr", runnable: "Run_Pwr_10ms", periodMs: 10, asil: "ASIL B", code: "SWC_Pwr.c", dem: [],
      ports: [{ port: "R_BMS_ContactorSts", direction: "require" as const, signal: "BMS_ContactorSts", route: "Com Rx · 0x2A0 BMS_Sts1 (PT-CAN)" }] };
    serve(() => viewOf([R3({ status: "accepted", links: { swr, hash: "h", by: "", at: "", baselineId: "BL-001" } })], "swdesign"));
    render(<SpecAnalysisArea project={project} stage="swdesign" />);
    expect(await screen.findByRole("button", { name: "Not for software" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "SWC_Pwr.Run_Pwr_10ms" }));
    const drawer = screen.getByRole("complementary", { name: "Software requirement" });
    expect(drawer).toHaveTextContent("SWR_PWR_003");
    expect(drawer).toHaveTextContent("Com Rx · 0x2A0 BMS_Sts1 (PT-CAN)");
    await userEvent.click(screen.getByRole("button", { name: "Traceability" }));
    expect(screen.getByRole("table", { name: "Traceability" })).toHaveTextContent("SWC_Pwr.Run_Pwr_10ms");
  });

  it("System Engineering answers a question: no change", async () => {
    const q = { id: "Q-001", stage: "vv", key: "PWR:PWR-REQ-004", reqId: "PWR-REQ-004", feature: "Power Mode Management", featureCode: "PWR",
      document: "", where: "", requirement: "On timeout ...", baselineId: "BL-001", baselineLabel: "SYS-BL v1.2", text: "Which timeout?", by: "Asha",
      at: "", status: "open", answer: "", outcome: "", answeredBy: "", answeredAt: "" };
    serve((url) => (url.endsWith("/answer") ? { questions: [{ ...q, status: "answered", answer: "300 ms", outcome: "no_change", answeredBy: "Ravi" }], open: 0 }
      : { questions: [q], open: 1 }));
    render(<SpecQuestionsPanel projectId="p1" />);
    const panel = await screen.findByRole("region", { name: "Questions from Software Design and V&V" });
    expect(within(panel).getByText("1 open")).toBeInTheDocument();
    await userEvent.type(within(panel).getByRole("textbox", { name: "Answer to Q-001" }), "300 ms");
    await userEvent.click(within(panel).getByRole("button", { name: "Answer · no change" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/questions/Q-001/answer", body: { text: "300 ms", outcome: "no_change" } });
    expect(await within(panel).findByText("Answered · no change")).toBeInTheDocument();
  });
});
