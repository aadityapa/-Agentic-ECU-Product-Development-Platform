import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SwRequirementsArea, forgetSeenSwRequirements } from "../SwRequirements/SwRequirementsArea";
import type { SwrRow, SwrValues, SwrView } from "../../api/swRequirementsClient";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "VCU", workflow: [], tabAvailability: {} } as unknown as Project;

const TEXT = "When BMS_ContactorSts = Closed, SWC_Pwr shall set VCU_MCU_EnaReq = Enable.";
const GEN: SwrValues = {
  text: TEXT, type: "Functional", asil: "ASIL B", verification: "Test", criterion: "", priority: "", swc: "SWC_Pwr", runnable: "Run_Pwr_20ms",
  periodMs: 20, ports: [{ port: "R_BMS_ContactorSts", direction: "require", signal: "BMS_ContactorSts", route: "Com Rx" }], dem: [],
};
const row = (id: string, extra: Partial<SwrRow> = {}): SwrRow => ({
  id, source: "generated", feature: "Power Mode Management", featureCode: "PWR", featureShort: "FS_01",
  ...GEN, ports: GEN.ports.map((p) => ({ ...p })), generated: GEN, generatedText: TEXT, edited: false, overridden: [],
  parentKey: "PWR:PWR-REQ-003", parentId: "PWR-REQ-003", sysRef: "SYS-REQ-012", parentStatus: "accepted", parentQuestion: "", rationale: "",
  code: "SWC_Pwr.c", suspect: false, conflict: [], versions: [], hash: "h",
  status: "draft", statusLabel: "Draft", changed: false, orphan: false,
  reviewedBy: "", reviewedAt: "", approvedBy: "", approvedAt: "", approvedMethod: "", ...extra,
});
const viewOf = (rows: SwrRow[]): SwrView => ({
  baselineId: "BL-001", baselineLabel: "SYS-BL v1.1", empty: "", history: [],
  options: { types: ["Functional", "Diagnostic", "Timing"], asils: ["", "QM", "ASIL B", "ASIL C"], verifications: ["Test", "Analysis"], priorities: ["", "High", "Low"] },
  features: [{ code: "PWR", short: "FS_01", name: "Power Mode Management", asil: "ASIL B", accepted: 2, notGenerated: 0, requirements: rows,
    signals: [{ port: "R_BMS_ContactorSts", direction: "require", signal: "BMS_ContactorSts", route: "Com Rx" },
      { port: "P_VCU_MCU_EnaReq", direction: "provide", signal: "VCU_MCU_EnaReq", route: "Com Tx · 0x101" }] }],
  summary: { total: rows.length, draft: rows.filter((r) => r.status === "draft").length, reviewed: rows.filter((r) => r.status === "reviewed").length,
    approved: rows.filter((r) => r.status === "approved").length, suspect: 0, derived: rows.filter((r) => r.source === "derived").length, orphan: 0 },
});

let calls: { url: string; method: string; body: unknown }[] = [];
const last = () => calls[calls.length - 1];
function serve(handler: (url: string, method: string, body: any) => unknown) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const method = init?.method ?? "GET";
    calls.push({ url, method, body });
    if (url.includes("/auth/")) return Promise.resolve(new Response(JSON.stringify({ enabled: false }), { status: 200 }));
    return Promise.resolve(new Response(JSON.stringify(handler(url, method, body)), { status: 200 }));
  }));
}
beforeEach(() => { vi.unstubAllGlobals(); forgetSeenSwRequirements(); });

describe("Software requirements", () => {
  it("lists each software requirement under its feature with its parent, system requirement and allocation", async () => {
    serve(() => viewOf([row("SWR_PWR_003"), row("SWR_PWR_D01", { source: "derived", parentId: "", sysRef: "", rationale: "Plausibility of the inputs.", status: "approved", approvedBy: "Ravi" })]));
    render(<SwRequirementsArea project={project} />);
    const group = await screen.findByRole("region", { name: "Software requirements of Power Mode Management" });
    expect(screen.getByLabelText("Software requirement status")).toHaveTextContent("2 software requirements from SYS-BL v1.1 · 1 draft · 0 reviewed · 1 approved · 1 derived");
    const r3 = within(group).getByRole("listitem", { name: "SWR_PWR_003" });
    expect(r3).toHaveTextContent("↑ PWR-REQ-003 · ↑ SYS-REQ-012");
    expect(within(r3).getByLabelText("Allocation of SWR_PWR_003")).toHaveTextContent("SWC_Pwr · Run_Pwr_20ms · 20 ms · ports R_BMS_ContactorSts");
    const d1 = within(group).getByRole("listitem", { name: "SWR_PWR_D01" });
    expect(d1).toHaveTextContent("Derived");
    expect(d1).toHaveTextContent("Rationale: Plausibility of the inputs.");
    expect(d1).toHaveTextContent("Approved · Ravi");
  });

  it("links each software requirement back to its system requirement in System specification analysis", async () => {
    serve(() => viewOf([row("SWR_PWR_003")]));
    const opened: string[] = [];
    render(<SwRequirementsArea project={project} onOpenTab={(t) => opened.push(t)} />);
    const r3 = await screen.findByRole("listitem", { name: "SWR_PWR_003" });
    await userEvent.click(within(r3).getByRole("button", { name: "↑ PWR-REQ-003 · ↑ SYS-REQ-012" }));
    expect(opened).toEqual(["swspec"]);
  });

  it("reviews, approves with the approver's name, edits and adds a derived requirement", async () => {
    let v = viewOf([row("SWR_PWR_003")]);
    serve((url, method) => {
      if (url.endsWith("/review")) v = viewOf([row("SWR_PWR_003", { status: "reviewed", reviewedBy: "Asha" })]);
      if (url.endsWith("/approve")) v = viewOf([row("SWR_PWR_003", { status: "approved", approvedBy: "Ravi" })]);
      if (method === "PUT") v = viewOf([row("SWR_PWR_003", { text: "New text.", edited: true, overridden: ["text"] })]);
      if (url.endsWith("/derived")) v = viewOf([row("SWR_PWR_003"), row("SWR_PWR_D01", { source: "derived", rationale: "Timing." })]);
      return v;
    });
    render(<SwRequirementsArea project={project} />);
    const item = await screen.findByRole("listitem", { name: "SWR_PWR_003" });
    await userEvent.click(within(item).getByRole("button", { name: "Mark reviewed" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/sw-requirements/review", body: { ids: ["SWR_PWR_003"] } });
    await userEvent.click(within(await screen.findByRole("listitem", { name: "SWR_PWR_003" })).getByRole("button", { name: "Approve" }));
    const form = await screen.findByRole("group", { name: "Approve software requirements" });
    await userEvent.type(within(form).getByLabelText("Your name"), "Ravi");
    await userEvent.click(within(form).getByRole("button", { name: "Approve" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/sw-requirements/approve", body: { ids: ["SWR_PWR_003"], name: "Ravi" } });
    expect(await screen.findByText("Approved · Ravi")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("listitem", { name: "SWR_PWR_003" })).getByRole("button", { name: "Edit" }));
    const text = screen.getByLabelText("Text of SWR_PWR_003");
    await userEvent.clear(text); await userEvent.type(text, "New text.");
    expect(screen.getByRole("button", { name: "Save as draft" })).toBeDisabled();       // a reason is required
    await userEvent.type(screen.getByLabelText("Reason for the change"), "Shorter.");
    await userEvent.click(screen.getByRole("button", { name: "Save as draft" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/sw-requirements/SWR_PWR_003", method: "PUT", body: { changes: { text: "New text." }, reason: "Shorter." } });
    expect(await screen.findByText("(edited)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add derived requirement" }));
    const add = screen.getByRole("group", { name: "New derived requirement of Power Mode Management" });
    await userEvent.type(within(add).getByLabelText("Requirement"), "The software shall time out.");
    expect(within(add).getByRole("button", { name: "Add" })).toBeDisabled();            // a rationale is required
    await userEvent.type(within(add).getByLabelText("Rationale"), "Timing.");
    await userEvent.click(within(add).getByRole("button", { name: "Add" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/sw-requirements/derived", body: { feature: "PWR", text: "The software shall time out.", rationale: "Timing." } });
    expect(await screen.findByRole("listitem", { name: "SWR_PWR_D01" })).toBeInTheDocument();
  });

  it("edits every field: allocation, a port from a feature signal and a Dem event, with the difference from the generated text", async () => {
    let v = viewOf([row("SWR_PWR_003")]);
    serve((url, method) => {
      if (method === "PUT") v = viewOf([row("SWR_PWR_003", { swc: "PowerMode_SWC", edited: true, overridden: ["swc"],
        versions: [{ n: 1, at: "2026-12-08T10:00:00Z", by: "", what: "Generated", reason: "", values: GEN },
          { n: 2, at: "2026-12-08T11:00:00Z", by: "Asha", what: "Edited", reason: "Architecture", values: { ...GEN, swc: "PowerMode_SWC" } }] })]);
      if (url.endsWith("/reset")) v = viewOf([row("SWR_PWR_003")]);
      return v;
    });
    render(<SwRequirementsArea project={project} />);
    await userEvent.click(within(await screen.findByRole("listitem", { name: "SWR_PWR_003" })).getByRole("button", { name: "Edit" }));
    const ed = screen.getByRole("group", { name: "Edit SWR_PWR_003" });
    const text = within(ed).getByLabelText("Text of SWR_PWR_003");
    await userEvent.clear(text); await userEvent.type(text, "When BMS_ContactorSts = Closed for 20 ms, SWC_Pwr shall set VCU_MCU_EnaReq = Enable.");
    const diff = within(ed).getByLabelText("Changes from the generated text");
    expect(diff.querySelector("ins")).toHaveTextContent("for 20 ms");
    await userEvent.selectOptions(within(ed).getByLabelText("ASIL"), "ASIL C");
    await userEvent.selectOptions(within(ed).getByLabelText("Verification"), "Analysis");
    const swc = within(ed).getByLabelText("SWC"); await userEvent.clear(swc); await userEvent.type(swc, "PowerMode_SWC");
    const per = within(ed).getByLabelText("Period (ms)"); await userEvent.clear(per); await userEvent.type(per, "10");
    expect(ed).toHaveTextContent("was 20 ms");
    await userEvent.selectOptions(within(ed).getByLabelText("Port from a feature signal"), "P_VCU_MCU_EnaReq");
    expect(within(within(ed).getByRole("table", { name: "Ports of SWR_PWR_003" })).getByText("added")).toBeInTheDocument();
    await userEvent.type(within(ed).getByLabelText("DTC"), "p0a1f00");
    await userEvent.click(within(ed).getByRole("button", { name: "+ Dem event (DTC)" }));
    await userEvent.type(within(ed).getByLabelText("Reason for the change"), "Architecture review");
    await userEvent.click(within(ed).getByRole("button", { name: "Save as draft" }));
    expect(last().body).toMatchObject({ reason: "Architecture review", changes: {
      asil: "ASIL C", verification: "Analysis", swc: "PowerMode_SWC", periodMs: 10, dem: ["Dem event for DTC P0A1F00"],
      ports: [{ port: "R_BMS_ContactorSts" }, { port: "P_VCU_MCU_EnaReq", direction: "provide", route: "Com Tx · 0x101" }] } });
    const item = await screen.findByRole("listitem", { name: "SWR_PWR_003" });
    expect(within(item).getByText("Generated · edited")).toBeInTheDocument();
    await userEvent.click(within(item).getByRole("button", { name: "History (2)" }));
    const hist = within(item).getByRole("group", { name: "History of SWR_PWR_003" });
    expect(hist).toHaveTextContent("v2 · Edited · Asha");
    expect(within(hist).getByRole("table", { name: "Differences" })).toHaveTextContent("SWCSWC_PwrPowerMode_SWC");
    await userEvent.click(within(item).getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Reset to the generated version" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/sw-requirements/SWR_PWR_003/reset", method: "POST" });
  });

  it("compares three ways when Generate changed an edited requirement, and asks System Engineering instead", async () => {
    const conflict = row("SWR_PWR_003", { edited: true, overridden: ["runnable"], runnable: "Run_Mine", suspect: true,
      conflict: [{ field: "runnable", label: "Runnable", base: "Run_Old", mine: "Run_Mine", new: "Run_Pwr_20ms" }] });
    let v = viewOf([conflict]);
    serve((url) => {
      if (url.endsWith("/resolve")) v = viewOf([row("SWR_PWR_003")]);
      if (url.endsWith("/ask")) v = viewOf([row("SWR_PWR_003", { parentQuestion: "Q-004", orphan: true, parentStatus: "question" })]);
      return v;
    });
    render(<SwRequirementsArea project={project} />);
    const cmp = await screen.findByRole("group", { name: "Compare SWR_PWR_003" });
    expect(cmp).toHaveTextContent("Run_Old Run_Mine Run_Pwr_20ms");
    await userEvent.click(within(cmp).getAllByRole("radio")[1]);
    await userEvent.click(within(cmp).getByRole("button", { name: "Merge as chosen" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/sw-requirements/SWR_PWR_003/resolve", body: { choice: "merge", values: { runnable: "Run_Pwr_20ms" } } });
    await userEvent.click(within(await screen.findByRole("listitem", { name: "SWR_PWR_003" })).getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Ask System Engineering instead" }));
    const q = screen.getByRole("group", { name: "Question to System Engineering" });
    await userEvent.type(within(q).getByLabelText("Question"), "Is 10 ms enough?");
    await userEvent.click(within(q).getByRole("button", { name: "Send the question" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/sw-requirements/SWR_PWR_003/ask", body: { text: "Is 10 ms enough?" } });
    expect(await screen.findByText("Waiting for System Engineering · Q-004")).toBeInTheDocument();
  });

  it("says what to do when there is nothing yet, and links the export", async () => {
    const open = vi.fn();
    serve(() => ({ ...viewOf([]), features: [], empty: "No software requirement yet: accept requirements for development …" }));
    render(<SwRequirementsArea project={project} onOpenTab={open} />);
    expect(await screen.findByRole("status")).toHaveTextContent("No software requirement yet");
    await userEvent.click(screen.getByRole("button", { name: "Open System specification analysis" }));
    expect(open).toHaveBeenCalledWith("swspec");
    expect(screen.getByRole("link", { name: "Export Word" })).toHaveAttribute("href", "/api/projects/p1/sw-requirements/export?format=docx");
  });
});
