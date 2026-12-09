import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SpecAnalysisArea, SpecQuestionsPanel, forgetSeenAnalysis } from "../SpecAnalysis/SpecAnalysisArea";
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

beforeEach(() => { vi.unstubAllGlobals(); forgetSeenAnalysis(); });

describe("System specification analysis", () => {
  it("opened again, shows the last analysis at once while it is read again", async () => {
    serve(() => viewOf([R1(), R3()]));
    const first = render(<SpecAnalysisArea project={project} stage="vv" />);
    expect(await screen.findByText(/works on/)).toBeInTheDocument();
    first.unmount();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));          // the server has not answered yet
    render(<SpecAnalysisArea project={project} stage="vv" />);
    expect(screen.queryByText("Reading the requirements…")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Requirements of Power Mode Management" })).toHaveTextContent("PWR-REQ-003");
    expect(fetch).toHaveBeenCalled();
  });

  it("shows the features, the block diagram and the requirements; a signal filters them", async () => {
    serve(() => viewOf([R1(), R3()]));
    render(<SpecAnalysisArea project={project} stage="vv" />);
    expect(await screen.findByText(/works on/)).toHaveTextContent("Validation & Verification works on SYS-BL v1.2");
    // the first view lists every requirement grouped by feature; the block diagram is in Feature analysis
    expect(screen.getByRole("region", { name: "Requirements of Power Mode Management" })).toHaveTextContent("PWR-REQ-003");
    await userEvent.click(screen.getByRole("button", { name: "Feature analysis" }));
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
    await userEvent.click(within(row as HTMLElement).getByRole("button", { name: "Accept for test" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/vv/review", body: { keys: ["PWR:PWR-REQ-003"], status: "accepted" } });
    const row2 = screen.getByText(/When BMS_ContactorSts/).closest("li") as HTMLElement;
    await userEvent.click(within(row2).getByRole("button", { name: "Generate test cases" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/vv/generate", body: { keys: ["PWR:PWR-REQ-003"] } });
    await userEvent.click(await screen.findByRole("button", { name: "TS_PWR_001" }));
    const drawer = screen.getByRole("complementary", { name: "Test case" });
    expect(drawer).toHaveTextContent("Verifies PWR-REQ-003");
    expect(drawer).toHaveTextContent("VCU_MCU_EnaReq == 1 (Enable) within 100 ms");
  });

  it("each requirement's buttons work on their own: accepted stays accepted, Withdraw takes it back", async () => {
    // KARNEX 2026-12-09: a click froze every requirement's buttons, and Accept clicked again made it Not reviewed
    let answer: (v: SpecView) => void = () => {};
    calls = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/review")) return new Promise((res) => { answer = (v) => res(new Response(JSON.stringify(v), { status: 200 })); });
      return ok(viewOf([R1(), R3()], "swdesign"));
    }));
    render(<SpecAnalysisArea project={project} stage="swdesign" />);
    const row3 = () => screen.getByText(/When BMS_ContactorSts/).closest("li") as HTMLElement;
    const row1 = () => screen.getByText(/On HW_KL15_In/).closest("li") as HTMLElement;
    await screen.findByText(/When BMS_ContactorSts/);
    await userEvent.click(within(row3()).getByRole("button", { name: "Accept for development" }));
    // at once: this requirement is accepted, its button is off and it is writing its software requirement …
    expect(within(row3()).getByRole("button", { name: "PWR-REQ-003: Accepted" })).toBeDisabled();
    expect(within(row3()).getByText("Saving…")).toBeInTheDocument();
    // … while the other requirement's buttons still work
    expect(within(row1()).getByRole("button", { name: "Accept for development" })).toBeEnabled();
    expect(within(row1()).getByRole("button", { name: "Not for software" })).toBeEnabled();
    answer(viewOf([R1(), R3({ status: "accepted" })], "swdesign"));
    await waitFor(() => expect(within(row3()).queryByText("Saving…")).not.toBeInTheDocument());
    expect(within(row3()).getByRole("button", { name: "PWR-REQ-003: Accepted" })).toBeDisabled();
    expect(within(row3()).getByRole("button", { name: "Generate software design" })).toBeEnabled();   // accepting only accepts
    // a wrong decision is taken back with Withdraw
    await userEvent.click(within(row3()).getByRole("button", { name: "Withdraw" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/swdesign/review", body: { keys: ["PWR:PWR-REQ-003"], status: "" } });
    expect(within(row3()).getByRole("button", { name: "Accept for development" })).toBeDisabled();   // until the server answers
    answer(viewOf([R1(), R3()], "swdesign"));
    expect(await within(row3()).findByRole("button", { name: "Accept for development" })).toBeEnabled();
  });

  it.each([
    ["vv", "Accept for test", "Not testable"],
    ["hwdesign", "Accept for hardware", "Not for hardware"],
  ] as const)("%s works the same: each requirement on its own, Accepted stays, Withdraw, Question", async (stage, accept, na) => {
    // KARNEX 2026-12-09: "Same issue with System Specification Analysis Stage under the Hardware Design and Validation &
    // Verification Tab too … for this Accept Button, Question"
    const v = (reqs: SpecRequirement[]) => ({ ...viewOf(reqs), stage, stageLabel: stage === "vv" ? "Validation & Verification" : "Hardware Design" });
    let answer: (x: SpecView) => void = () => {};
    calls = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/review") || url.endsWith("/question")) return new Promise((res) => { answer = (x) => res(new Response(JSON.stringify(x), { status: 200 })); });
      return ok(v([R1(), R3()]));
    }));
    render(<SpecAnalysisArea project={project} stage={stage} />);
    const row3 = () => screen.getByText(/When BMS_ContactorSts/).closest("li") as HTMLElement;
    const row1 = () => screen.getByText(/On HW_KL15_In/).closest("li") as HTMLElement;
    await screen.findByText(/When BMS_ContactorSts/);
    await userEvent.click(within(row3()).getByRole("button", { name: accept }));
    expect(within(row3()).getByRole("button", { name: "PWR-REQ-003: Accepted" })).toBeDisabled();
    expect(within(row1()).getByRole("button", { name: accept })).toBeEnabled();         // the other requirement is not held
    expect(within(row1()).getByRole("button", { name: "Question" })).toBeEnabled();
    expect(within(row1()).getByRole("button", { name: na })).toBeEnabled();
    answer(v([R1(), R3({ status: "accepted" })]));
    await waitFor(() => expect(within(row3()).queryByText("Saving…")).not.toBeInTheDocument());
    expect(within(row3()).getByRole("button", { name: "PWR-REQ-003: Accepted" })).toBeDisabled();
    await userEvent.click(within(row3()).getByRole("button", { name: "Withdraw" }));
    expect(last()).toMatchObject({ url: `/api/projects/p1/spec-analysis/${stage}/review`, body: { keys: ["PWR:PWR-REQ-003"], status: "" } });
    answer(v([R1(), R3()]));
    expect(await within(row3()).findByRole("button", { name: accept })).toBeEnabled();
    // a question on one requirement leaves the other free
    await userEvent.click(within(row1()).getByRole("button", { name: "Question" }));
    await userEvent.type(within(row1()).getByRole("textbox", { name: "Question on PWR-REQ-001" }), "Which wake sources?");
    await userEvent.click(within(row1()).getByRole("button", { name: "Send to System Engineering" }));
    expect(last()?.url).toBe(`/api/projects/p1/spec-analysis/${stage}/question`);
    expect(within(row3()).getByRole("button", { name: accept })).toBeEnabled();
  });

  it("Software Design: Generate shows the software design as a draft; confirmed, it goes to Software requirements", async () => {
    // KARNEX 2026-12-09: "software requirement should be design by clicking on the button Generate Software Design. Here it
    // should show the software design requirement once user confirm then it should pushed to the Software Requirement section"
    const swr = { id: "SWR_PWR_003", text: "When BMS_ContactorSts = Closed the VCU shall set VCU_MCU_EnaReq = Enable.", swc: "Power_Mode_SWC",
      runnable: "Power_Mode_Main_10ms", periodMs: 10, asil: "ASIL B", code: "", dem: [],
      ports: [{ port: "R_BMS_ContactorSts", direction: "require" as const, signal: "BMS_ContactorSts", route: "" }] };
    const link = (confirmed: boolean) => ({ swr, hash: "PWR-REQ-003", by: "", at: "", baselineId: "BL-001", confirmed, confirmedBy: confirmed ? "Asha" : "" });
    serve((url) => {
      if (url.endsWith("/generate")) return viewOf([R3({ status: "accepted", sysRef: "SYS-PWR-12", links: link(false) })], "swdesign");
      if (url.endsWith("/confirm-design")) return viewOf([R3({ status: "accepted", sysRef: "SYS-PWR-12", links: link(true) })], "swdesign");
      return viewOf([R3({ status: "accepted", sysRef: "SYS-PWR-12" })], "swdesign");
    });
    const opened: string[] = [];
    render(<SpecAnalysisArea project={project} stage="swdesign" onOpenTab={(t) => opened.push(t)} />);
    await userEvent.click(await screen.findByRole("button", { name: "Generate software design" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/swdesign/generate", body: { keys: ["PWR:PWR-REQ-003"] } });
    const draft = await screen.findByRole("group", { name: "Software design of PWR-REQ-003" });
    expect(draft).toHaveTextContent("SWR_PWR_003 · traces to PWR-REQ-003 · ↑ SYS-PWR-12");
    expect(draft).toHaveTextContent("SWC Power_Mode_SWC · runnable Power_Mode_Main_10ms (10 ms) · ASIL B");
    expect(draft).toHaveTextContent("Ports: R_BMS_ContactorSts (in)");
    expect(screen.getByText("Draft · not in Software requirements yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "PWR-REQ-003: Accepted" })).toBeDisabled();          // still accepted
    await userEvent.click(within(draft).getByRole("button", { name: "Confirm and send to Software requirements" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/swdesign/confirm-design", body: { keys: ["PWR:PWR-REQ-003"] } });
    expect(await screen.findByText("In Software requirements")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Software design of PWR-REQ-003" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open in Software requirements" }));
    expect(opened).toEqual(["swreq"]);
  });

  it("sends a question with the review note as its first draft", async () => {
    const q: SpecQuestion = { id: "Q-001", stage: "vv", key: "PWR:PWR-REQ-003", reqId: "PWR-REQ-003", feature: "Power Mode Management", featureCode: "PWR",
      document: "", where: "", requirement: "", baselineId: "BL-001", baselineLabel: "SYS-BL v1.2", text: "PWR_tX?", by: "Asha", at: "",
      status: "open", answer: "", outcome: "", answeredBy: "", answeredAt: "" };
    serve((url) => (url.endsWith("/question") ? viewOf([R1(), R3({ status: "question", question: q })]) : viewOf([R1(), R3()])));
    render(<SpecAnalysisArea project={project} stage="vv" />);
    await screen.findByText(/When BMS_ContactorSts/);
    await userEvent.click(screen.getByRole("button", { name: "Feature analysis" }));
    const row = screen.getByText(/When BMS_ContactorSts/).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Question" }));
    expect(within(row).getByRole("textbox", { name: "Question on PWR-REQ-003" })).toHaveValue(
      "PWR_tX has no value in the document: a test or an implementation needs one.");
    await userEvent.click(within(row).getByRole("button", { name: "Send to System Engineering" }));
    expect(last()?.url).toBe("/api/projects/p1/spec-analysis/vv/question");
    const row2 = screen.getByText(/When BMS_ContactorSts/).closest("li") as HTMLElement;
    expect(within(row2).getByText("Question open")).toBeInTheDocument();
    expect(within(row2).getByRole("button", { name: "Accept for test" })).toBeDisabled();
    expect(within(row2).getByRole("button", { name: "Withdraw question" })).toBeInTheDocument();
  });

  it("Software Design shows the software requirement with its SWC, runnable and ports", async () => {
    const swr = { id: "SWR_PWR_003", text: "x", swc: "SWC_Pwr", runnable: "Run_Pwr_10ms", periodMs: 10, asil: "ASIL B", code: "SWC_Pwr.c", dem: [],
      ports: [{ port: "R_BMS_ContactorSts", direction: "require" as const, signal: "BMS_ContactorSts", route: "Com Rx · 0x2A0 BMS_Sts1 (PT-CAN)" }] };
    serve(() => viewOf([R3({ status: "accepted", links: { swr, hash: "h", by: "", at: "", baselineId: "BL-001" } })], "swdesign"));
    render(<SpecAnalysisArea project={project} stage="swdesign" />);
    expect(await screen.findByRole("button", { name: "PWR-REQ-003: Accepted" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeEnabled();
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
    await userEvent.click(within(panel).getByRole("button", { name: "Clarified · no change" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/questions/Q-001/answer", body: { text: "300 ms", outcome: "no_change" } });
    expect(await within(panel).findByText("Answered · no change")).toBeInTheDocument();
  });
});

describe("baseline sync and changes (V&V)", () => {
  const delta = (status: "open" | "accepted") => ({
    fromId: "BL-001", fromLabel: "SYS-BL v1.1", toId: "BL-002", toLabel: "SYS-BL v1.2", at: "", by: "Asha", unchanged: 4, carried: 7,
    open: status === "open" ? 2 : 0,
    items: [
      { key: "PWR:PWR-REQ-003", id: "PWR-REQ-003", feature: "Power Mode Management", featureCode: "PWR", kind: "changed" as const,
        oldText: "When Closed the VCU shall enable.", newText: "When Closed for 50 ms the VCU shall enable.",
        diff: [{ t: "same" as const, s: "When Closed" }, { t: "add" as const, s: "for 50 ms" }, { t: "same" as const, s: "the VCU shall enable." }],
        tests: ["TS_PWR_001"], status, by: status === "accepted" ? "Asha" : "", at: "" },
      { key: "PWR:PWR-REQ-009", id: "PWR-REQ-009", feature: "Power Mode Management", featureCode: "PWR", kind: "removed" as const,
        oldText: "Old requirement.", newText: "", diff: [{ t: "del" as const, s: "Old requirement." }], tests: ["TS_PWR_R009"],
        status, by: "", at: "" },
    ],
  });

  const change = (status: "open" | "accepted") => ({ kind: "changed" as const, fromLabel: "SYS-BL v1.1", toLabel: "SYS-BL v1.2", status, by: status === "accepted" ? "Asha" : "",
    diff: [{ t: "same" as const, s: "When Closed" }, { t: "add" as const, s: "for 50 ms" }, { t: "same" as const, s: "the VCU shall enable." }] });
  const gone = (accepted: boolean) => [{ key: "PWR:PWR-REQ-009", id: "PWR-REQ-009", text: "Old requirement.", feature: "Power Mode Management", featureCode: "PWR",
    sysRef: "", lastStatus: "accepted", removedIn: "SYS-BL v1.2", removedInId: "BL-002", lastIn: "SYS-BL v1.1", at: "", accepted }];

  it("syncs on its own when V&V moved to a newer baseline and marks each change on its requirement in the register", async () => {
    const behind = { ...viewOf([R1(), R3()]), baselineLabel: "SYS-BL v1.2", sync: { basisId: "BL-001", basisLabel: "SYS-BL v1.1", behind: true }, delta: null };
    const synced = { ...behind, sync: { basisId: "BL-002", basisLabel: "SYS-BL v1.2", behind: false }, delta: delta("open"), retired: gone(false),
      features: [{ ...behind.features[0], requirements: [R1(), R3({ change: change("open") })] }],
      summary: { total: 2, reviewed: 1, done: 1, questions: 0, linked: 1, testable: 2, covered: 1, pending: 1, coverage: 50 } };
    const accepted = { ...synced, delta: delta("accepted"), retired: gone(true),
      features: [{ ...synced.features[0], requirements: [R1(), R3({ status: "accepted", coverage: "no_tests", change: change("accepted") })] }],
      summary: { ...synced.summary, testable: 3, pending: 2, coverage: 33 } };
    serve((url) => (url.endsWith("/sync") ? synced : url.endsWith("/accept-changes") || url.endsWith("/review") ? accepted : behind));
    render(<SpecAnalysisArea project={project} stage="vv" />);
    const p2 = await screen.findByRole("region", { name: "Baseline changes" });
    expect(await within(p2).findByLabelText("Change counts")).toBeInTheDocument();
    // the sync ran by itself, once; nothing was accepted without the engineer
    expect(calls.filter((c) => c.url.endsWith("/sync"))).toHaveLength(1);
    expect(calls.some((c) => c.url.endsWith("/accept-changes"))).toBe(false);
    expect(within(p2).getByLabelText("Change counts")).toHaveTextContent("0 new · 1 changed · 1 removed · 4 unchanged · 7 reviewed or approved test cases carried over · 2 to accept");
    // the change is on the requirement, in the register, with its own ID
    const group = screen.getByRole("region", { name: "Requirements of Power Mode Management" });
    const mark = within(group).getByLabelText("Change of PWR-REQ-003");
    expect(mark).toHaveTextContent("Changed in SYS-BL v1.2");
    expect(within(mark).getByLabelText("Difference of PWR-REQ-003").querySelector("ins")).toHaveTextContent("for 50 ms");
    // the removed requirement stays listed
    const removed = within(group).getByRole("list", { name: "Removed requirements" });
    expect(removed).toHaveTextContent("PWR-REQ-009Removed in SYS-BL v1.2");
    expect(removed.querySelector("del")).toHaveTextContent("Old requirement.");
    expect(screen.getByLabelText("Test coverage")).toHaveTextContent("Test coverage 1 / 2 accepted requirements (50 %) have an approved test case · 1 pending");
    await userEvent.click(within(removed).getByRole("button", { name: "Accept removal" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/vv/accept-changes", body: { keys: ["PWR:PWR-REQ-009"] } });
    expect(await within(screen.getByRole("list", { name: "Removed requirements" })).findByText("Removal accepted")).toBeInTheDocument();
    expect(screen.getByLabelText("Change of PWR-REQ-003")).toHaveTextContent("change accepted by Asha");
    expect(screen.getByLabelText("Test coverage")).toHaveTextContent("(33 %)");
    // only the changed requirements
    await userEvent.click(screen.getByLabelText("Show only changed requirements"));
    expect(screen.queryByText(/PWR-REQ-001/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Change of PWR-REQ-003")).toBeInTheDocument();
  });

  it("an earlier baseline without requirements is a first analysis, not a list of additions", async () => {
    serve(() => ({ ...viewOf([R1(), R3()]), baselineLabel: "SYS-BL v2.0", sync: { basisId: "BL-002", basisLabel: "SYS-BL v2.0", behind: false },
      delta: { ...delta("open"), fromLabel: "SYS-BL v1.0", toLabel: "SYS-BL v2.0", items: [], open: 0, unchanged: 0, first: true } }));
    render(<SpecAnalysisArea project={project} stage="vv" />);
    const p2 = await screen.findByRole("region", { name: "Baseline changes" });
    expect(p2).toHaveTextContent("First analysis on SYS-BL v2.0: SYS-BL v1.0 held no requirement, so there is nothing to compare.");
    expect(within(p2).queryByRole("button", { name: /Accept all changes/ })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Requirements of Power Mode Management" })).toHaveTextContent("PWR-REQ-003");
  });
});

describe("the whole stage at once", () => {
  const question = (status: SpecQuestion["status"], outcome: SpecQuestion["outcome"]): SpecQuestion => ({
    id: "Q-001", stage: "swdesign", key: "", reqId: "", feature: "", featureCode: "", document: "", where: "", requirement: "",
    baselineId: "BL-001", baselineLabel: "SYS-BL v1.2", text: "Which delay?", by: "Asha", at: "", status, answer: status === "answered" ? "As written." : "",
    outcome, answeredBy: "", answeredAt: "" });
  const lgt = (id: string, extra: Partial<SpecRequirement> = {}) => req(id, `The VCU shall switch the low beam (${id}).`, [], { key: `LGT:${id}`, ...extra });
  const swr = (id: string) => ({ id: `SWR_${id}`, text: "", swc: "Lighting_SWC", runnable: "Lighting_Main_10ms", periodMs: 10, asil: "", code: "", dem: [], ports: [] });
  const link = (id: string, confirmed: boolean) => ({ swr: swr(id), hash: id, by: "", at: "", baselineId: "BL-001", confirmed, confirmedBy: "" });
  // two features: one not reviewed, one with an open question, one answered with no change (review again), one deferred,
  // one not for software and one already in Software requirements
  const stageView = (stage: "vv" | "swdesign" | "hwdesign", step: "" | "accepted" | "drafts" | "sent" = ""): SpecView => {
    const acc = (id: string, key: string): Partial<SpecRequirement> =>
      !step ? {} : { status: "accepted", question: null, links: step === "accepted" ? null : link(id, step === "sent"), key };
    const v = viewOf([{ ...R1(), ...acc("PWR-REQ-001", "PWR:PWR-REQ-001") }, R3({ status: "question", question: question("open", "") })], stage as "vv");
    return { ...v, stage, features: [...v.features, { ...v.features[0], code: "LGT", short: "FS_13", name: "Lighting", signals: [], requirements: [
      lgt("LGT-REQ-001", { status: "answered", question: question("answered", "no_change"), ...acc("LGT-REQ-001", "LGT:LGT-REQ-001") }),
      lgt("LGT-REQ-002", { status: "deferred" }), lgt("LGT-REQ-003", { status: "na" }),
      lgt("LGT-REQ-004", { status: "accepted", links: link("LGT-REQ-004", true) })] }] };
  };

  it("Software Design: Accept all, Generate software design for all accepted, Confirm all into Software requirements", async () => {
    // KARNEX 2026-12-09: "one button "Accept All" for Accept for Development for all requirement under the system specification
    // analysis in software design"; "Then it can show generate software design for all and then move into software requirements"
    serve((url) => stageView("swdesign", url.endsWith("/review") ? "accepted" : url.endsWith("/generate") ? "drafts"
      : url.endsWith("/confirm-design") ? "sent" : ""));
    const opened: string[] = [];
    render(<SpecAnalysisArea project={project} stage="swdesign" onOpenTab={(t) => opened.push(t)} />);
    const bar = await screen.findByRole("group", { name: "All features at once" });
    expect(bar).toHaveTextContent("2 with an open question or deferred are left as they are.");
    expect(within(bar).getByRole("button", { name: "Generate software design for all accepted (0)" })).toBeDisabled();
    await userEvent.click(within(bar).getByRole("button", { name: "Accept all for development (2)" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/swdesign/review",
      body: { keys: ["PWR:PWR-REQ-001", "LGT:LGT-REQ-001"], status: "accepted" } });
    await userEvent.click(await within(bar).findByRole("button", { name: "Generate software design for all accepted (2)" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/swdesign/generate", body: { keys: ["PWR:PWR-REQ-001", "LGT:LGT-REQ-001"] } });
    await userEvent.click(await within(bar).findByRole("button", { name: "Confirm all drafts into Software requirements (2)" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/swdesign/confirm-design", body: { keys: ["PWR:PWR-REQ-001", "LGT:LGT-REQ-001"] } });
    expect(await within(bar).findByRole("button", { name: "Accept all for development (0)" })).toBeDisabled();
    await userEvent.click(within(bar).getByRole("button", { name: "Open Software requirements (3)" }));
    expect(opened).toEqual(["swreq"]);
    // the bar is there in every view
    await userEvent.click(screen.getByRole("button", { name: "Traceability" }));
    expect(screen.getByRole("group", { name: "All features at once" })).toBeInTheDocument();
  });

  it("V&V accepts all for test and generates test cases for all; Hardware Design accepts all only", async () => {
    serve(() => stageView("vv"));
    const vv = render(<SpecAnalysisArea project={project} stage="vv" />);
    const bar = await screen.findByRole("group", { name: "All features at once" });
    expect(within(bar).getByRole("button", { name: "Accept all for test (2)" })).toBeEnabled();
    expect(within(bar).getByRole("button", { name: "Generate test cases for all accepted (0)" })).toBeDisabled();
    expect(within(bar).queryByRole("button", { name: /Software requirements/ })).not.toBeInTheDocument();
    vv.unmount();
    forgetSeenAnalysis();
    serve((url) => stageView("hwdesign", url.endsWith("/review") ? "accepted" : ""));
    render(<SpecAnalysisArea project={project} stage="hwdesign" onOpenTab={() => undefined} />);
    const hw = await screen.findByRole("group", { name: "All features at once" });
    expect(within(hw).queryByRole("button", { name: /^Generate/ })).not.toBeInTheDocument();
    await userEvent.click(within(hw).getByRole("button", { name: "Accept all for hardware (2)" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/spec-analysis/hwdesign/review", body: { status: "accepted" } });
    expect(await within(hw).findByRole("status", { name: "Hardware requirements decided" })).toHaveTextContent("Every hardware requirement is decided (3 accepted).");
  });
});

describe("all requirements of the baseline, by feature", () => {
  it("lists every requirement under its feature with its system reference, and shows a deferred one", async () => {
    const q: SpecQuestion = { id: "Q-002", stage: "swdesign", key: "PWR:PWR-REQ-003", reqId: "PWR-REQ-003", feature: "Power Mode Management", featureCode: "PWR",
      document: "", where: "", requirement: "", baselineId: "BL-001", baselineLabel: "SYS-BL v1.0", text: "Which delay?", by: "Asha", at: "",
      status: "answered", answer: "It changes to 50 ms in the next release.", outcome: "changed", answeredBy: "Ravi", answeredAt: "" };
    serve(() => viewOf([{ ...R1(), sysRef: "SYS-REQ-012" }, R3({ status: "deferred", question: q })], "swdesign"));
    render(<SpecAnalysisArea project={project} stage="swdesign" />);
    const group = await screen.findByRole("region", { name: "Requirements of Power Mode Management" });
    expect(group).toHaveTextContent("2 requirements");
    expect(group).toHaveTextContent("↑ SYS-REQ-012");
    const row = within(group).getByText(/When BMS_ContactorSts/).closest("li") as HTMLElement;
    expect(row).toHaveTextContent("Deferred · not supported in this baseline, decided in a future release");
    expect(row).toHaveTextContent("It changes to 50 ms in the next release.");
    expect(within(row).getByRole("button", { name: "Accept for development" })).toBeDisabled();
    expect(within(row).getByRole("button", { name: "Question" })).toBeDisabled();
  });

  it("shows how many requirements are pending review and accepted", async () => {
    const v = viewOf([R1(), R3({ status: "accepted" })], "swdesign");
    serve(() => ({ ...v, summary: { ...v.summary, review: { pending: 1, accepted: 1, question: 0, na: 0, deferred: 0 } } }));
    render(<SpecAnalysisArea project={project} stage="swdesign" />);
    expect(await screen.findByLabelText("Review status")).toHaveTextContent(
      "1 pending review · 1 accepted for development · 0 with a question");
    expect(screen.getByLabelText("Review status")).toHaveTextContent("of 2 requirements in SYS-BL v1.2");
    expect(calls.some((c) => c.url.endsWith("/sync"))).toBe(false);
  });

  it("says why nothing can be listed", async () => {
    serve(() => ({ ...viewOf([]), features: [], empty: "SYS-BL v1.0 was taken while the project was still being set up: …" }));
    render(<SpecAnalysisArea project={project} stage="vv" />);
    expect(await screen.findByRole("status")).toHaveTextContent("was taken while the project was still being set up");
  });
});
