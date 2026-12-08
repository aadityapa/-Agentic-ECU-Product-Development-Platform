import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SwRequirementsArea } from "../SwRequirements/SwRequirementsArea";
import type { SwrRow, SwrView } from "../../api/swRequirementsClient";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "VCU", workflow: [], tabAvailability: {} } as unknown as Project;

const row = (id: string, extra: Partial<SwrRow> = {}): SwrRow => ({
  id, source: "generated", feature: "Power Mode Management", featureCode: "PWR", featureShort: "FS_01",
  text: "When BMS_ContactorSts = Closed, SWC_Pwr shall set VCU_MCU_EnaReq = Enable.", generatedText: "", edited: false,
  parentKey: "PWR:PWR-REQ-003", parentId: "PWR-REQ-003", sysRef: "SYS-REQ-012", parentStatus: "accepted", rationale: "", type: "Functional",
  asil: "ASIL B", swc: "SWC_Pwr", runnable: "Run_Pwr_20ms", periodMs: 20,
  ports: [{ port: "R_BMS_ContactorSts", direction: "require", signal: "BMS_ContactorSts", route: "Com Rx" }], dem: [], code: "SWC_Pwr.c",
  suspect: false, status: "draft", statusLabel: "Draft", changed: false, orphan: false,
  reviewedBy: "", reviewedAt: "", approvedBy: "", approvedAt: "", approvedMethod: "", ...extra,
});
const viewOf = (rows: SwrRow[]): SwrView => ({
  baselineId: "BL-001", baselineLabel: "SYS-BL v1.1", empty: "", history: [],
  features: [{ code: "PWR", short: "FS_01", name: "Power Mode Management", asil: "ASIL B", accepted: 2, notGenerated: 0, requirements: rows }],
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
beforeEach(() => vi.unstubAllGlobals());

describe("Software requirements", () => {
  it("lists each software requirement under its feature with its parent, system requirement and allocation", async () => {
    serve(() => viewOf([row("SWR_PWR_003"), row("SWR_PWR_D01", { source: "derived", parentId: "", sysRef: "", rationale: "Plausibility of the inputs.", status: "approved", approvedBy: "Ravi" })]));
    render(<SwRequirementsArea project={project} />);
    const group = await screen.findByRole("region", { name: "Software requirements of Power Mode Management" });
    expect(screen.getByLabelText("Software requirement status")).toHaveTextContent("2 software requirements from SYS-BL v1.1 · 1 draft · 0 reviewed · 1 approved · 1 derived");
    const r3 = within(group).getByRole("listitem", { name: "SWR_PWR_003" });
    expect(r3).toHaveTextContent("↑ PWR-REQ-003 · ↑ SYS-REQ-012");
    expect(within(r3).getByLabelText("Allocation of SWR_PWR_003")).toHaveTextContent("SWC_Pwr · Run_Pwr_20ms · ports R_BMS_ContactorSts");
    const d1 = within(group).getByRole("listitem", { name: "SWR_PWR_D01" });
    expect(d1).toHaveTextContent("Derived");
    expect(d1).toHaveTextContent("Rationale: Plausibility of the inputs.");
    expect(d1).toHaveTextContent("Approved · Ravi");
  });

  it("reviews, approves with the approver's name, edits and adds a derived requirement", async () => {
    let v = viewOf([row("SWR_PWR_003")]);
    serve((url, method) => {
      if (url.endsWith("/review")) v = viewOf([row("SWR_PWR_003", { status: "reviewed", reviewedBy: "Asha" })]);
      if (url.endsWith("/approve")) v = viewOf([row("SWR_PWR_003", { status: "approved", approvedBy: "Ravi" })]);
      if (method === "PUT") v = viewOf([row("SWR_PWR_003", { text: "New text.", edited: true })]);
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
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(last()).toMatchObject({ url: "/api/projects/p1/sw-requirements/SWR_PWR_003", method: "PUT", body: { text: "New text." } });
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
