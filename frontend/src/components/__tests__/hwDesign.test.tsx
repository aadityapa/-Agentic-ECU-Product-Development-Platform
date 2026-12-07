import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HwDesignArea } from "../HwDesign/HwDesignArea";
import { toCsv, type HwDesign } from "../../api/hwDesignClient";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "VCU", workflow: [], tabAvailability: {} } as unknown as Project;
const stage = (status: "draft" | "approved", version = "0.1") => ({ status, version, approvedAt: "", approvedBy: "", comment: "" });

const design = (): HwDesign => ({
  projectId: "p1", docId: "HW-AS-VCU", generatedAt: "", basedOn: "23 finalized H/W signals, 3 CAN, 1 LIN, board High (fixed)",
  ecu: "VCU", boardMode: "board", board: "Karnex Open ECU — High variant", mcu: "Infineon AURIX TC4D7XP", asilTarget: "QM", asilStated: false,
  requirements: [{ id: "HWR-001", text: "Operate at 9–28 V", source: "Board", verification: "ISO 16750-2", asil: "QM", element: "HWE-01", assumed: false }],
  elements: [
    { id: "HWE-01", name: "Power supply", responsibility: "Rails and watchdog", count: 1, asil: "QM", requirements: ["HWR-001"], group: "power" },
    { id: "HWE-03", name: "MCU", responsibility: "Processing", count: 1, asil: "QM", requirements: [], group: "mcu" },
  ],
  interfaces: [{ id: "IF-SPI-SBC", kind: "internal", between: "HWE-03 ↔ HWE-01", characteristics: "SPI", inHsis: false }],
  modes: [{ mode: "Sleep", supplies: "SBC", current: "< 100 µA", entry: "Exit on KL15" }, { mode: "Power-hold", supplies: "All", current: "Logic", entry: "KL15 off" }],
  mcuStudy: {
    criteria: [{ name: "I/O and bus fit", weight: 30 }],
    candidates: [{ part: "AURIX TC4D7XP", vendor: "Infineon", scores: { "I/O and bus fit": 30 }, total: 93, notes: "on the chosen board", chosen: true },
      { part: "S32K344", vendor: "NXP", scores: { "I/O and bus fit": 30 }, total: 86, notes: "needs a new board design", chosen: false }],
    chosen: "Infineon AURIX TC4D7XP", rationale: "Fixed by the board picked in System Engineering.",
  },
  decisions: ["System basis chip instead of discrete regulators."],
  budgets: [{ resource: "PWM outputs", used: 5, available: 4, reservePct: -25, ok: false, note: "" }],
  safety: [{ topic: "MCU faults", measure: "Lockstep", standard: "ISO 26262-5" }],
  trace: [{ check: "Every H/W signal has a hardware requirement", ok: true, detail: "" },
    { check: "Board resources cover every signal", ok: false, detail: "PWM outputs: 5 needed, 4 on the board" }],
  circuits: [{ signal: "HW_LoBeam", kind: "pwmOut", block: "Smart high-side 7 A, PWM 200 Hz", values: "Sense 1 kΩ", protection: "Integrated",
    diagnosis: "Open load", mcuResource: "GTM PWM", element: "HWE-08", parts: {}, verify: true }],
  sheets: [{ no: 1, name: "Power supply", content: "KL30 entry", elements: ["HWE-01"] }],
  nets: [{ net: "N_HW_LoBeam", connector: "J3.B3", circuit: "Smart high-side", mcu: "GTM PWM" }],
  erc: [{ check: "Every signal net has a connector pin", ok: true, detail: "" }],
  pcb: [{ item: "Trace width 7 A", value: "1.44 mm outer", reason: "IPC-2221" }],
  layout: [{ zone: "Power entry", contents: "TVS, SBC", rule: "At the KL30 pins" }], layoutRules: ["No traces under the crystal"],
  bom: [{ qty: 3, function: "CAN FD transceiver", part: "TJA1043 / TLE9251V", supplier: "NXP / Infineon", status: "suggested", note: "" }],
  assumptions: ["No ASIL is stated."],
  stages: { arch: stage("draft"), circuit: stage("draft"), schematic: stage("draft"), pcb: stage("draft"), layout: stage("draft"), bom: stage("draft") },
  review: [{ stage: "arch", severity: "must", finding: "No ASIL is stated, so no HW metric targets.", suggestion: "Enter the ASIL." }],
  reviewProvider: "built-in", reviewedAt: "",
});

function serve(routes: Record<string, (init?: RequestInit) => unknown>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.endsWith(k));
    if (!key) return new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
    return new Response(JSON.stringify(routes[key](init)), { status: 200 });
  });
}

beforeEach(() => { vi.restoreAllMocks(); });

describe("Hardware Design screens", () => {
  it("asks for the finalized signals before it can design", async () => {
    serve({ "/hw-design": () => ({ design: null, ready: false, boardFixed: false, board: "", reason: "Finalize the H/W signals in System Engineering first." }) });
    render(<HwDesignArea project={project} areaId="hwarch" />);
    expect(await screen.findByText(/Finalize the H\/W signals/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Design with AI" })).toBeDisabled();
  });

  it("designs with AI for the board mode chosen", async () => {
    const fetch = serve({
      "/hw-design": () => ({ design: null, ready: true, boardFixed: false, board: "", reason: "" }),
      "/hw-design/generate": () => ({ ...design(), boardMode: "new" }),
    });
    render(<HwDesignArea project={project} areaId="hwarch" />);
    await userEvent.click(await screen.findByRole("button", { name: "Design with AI" }));
    expect(await screen.findByText("HW-AS-VCU")).toBeInTheDocument();
    const call = fetch.mock.calls.find(([u]) => String(u).endsWith("/generate"))!;
    expect(JSON.parse(String(call[1]!.body))).toEqual({ mode: "new" });
    expect(screen.getByRole("option", { name: /Fixed: none picked/ })).toBeDisabled();
  });

  it("shows the ASPICE architecture sections, the trade study and the failed checks", async () => {
    serve({ "/hw-design": () => ({ design: design(), ready: true, boardFixed: true, board: "High", reason: "" }) });
    render(<HwDesignArea project={project} areaId="hwarch" />);
    expect(await screen.findByRole("table", { name: "Hardware requirements" })).toHaveTextContent("HWR-001");
    expect(screen.getByText(/No ASIL is stated, so no HW metric targets/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Static architecture/ }));
    expect(screen.getByRole("img", { name: "Hardware block diagram" })).toHaveTextContent("HWE-03 MCU");
    await userEvent.click(screen.getByRole("button", { name: /Dynamic behaviour/ }));
    expect(screen.getByRole("table", { name: "Power modes" })).toHaveTextContent("Power-hold");
    await userEvent.click(screen.getByRole("button", { name: /Design decisions/ }));
    expect(screen.getByRole("table", { name: "MCU trade study" })).toHaveTextContent("AURIX TC4D7XP · chosen");
    await userEvent.click(screen.getByRole("button", { name: /Budgets/ }));
    expect(screen.getByRole("table", { name: "Budgets" })).toHaveTextContent("Short: 1");
    await userEvent.click(screen.getByRole("button", { name: /Traceability and review/ }));
    expect(screen.getByText(/PWM outputs: 5 needed, 4 on the board/)).toBeInTheDocument();
  });

  it("approves its own sub-stage", async () => {
    const fetch = serve({
      "/hw-design": () => ({ design: design(), ready: true, boardFixed: true, board: "High", reason: "" }),
      "/hw-design/approve/bom": () => ({ ...design(), stages: { ...design().stages, bom: stage("approved", "1.0") } }),
    });
    render(<HwDesignArea project={project} areaId="bom" />);
    const table = await screen.findByRole("table", { name: "Bill of materials" });
    expect(within(table).getByText("TJA1043 / TLE9251V")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("button", { name: "Approved" })).toBeDisabled();
    expect(fetch.mock.calls.some(([u]) => String(u).endsWith("/approve/bom"))).toBe(true);
    expect(screen.getByText(/v1\.0/)).toBeInTheDocument();
  });

  it("shows circuits, net list, PCB rules and the floorplan on their sub-stages", async () => {
    serve({ "/hw-design": () => ({ design: design(), ready: true, boardFixed: true, board: "High", reason: "" }) });
    const { unmount } = render(<HwDesignArea project={project} areaId="circuit" />);
    expect(await screen.findByRole("table", { name: "Circuit blocks" })).toHaveTextContent("Smart high-side 7 A, PWM 200 Hz");
    unmount();
    const s = render(<HwDesignArea project={project} areaId="schematic" />);
    expect(await screen.findByRole("table", { name: "Net list" })).toHaveTextContent("J3.B3");
    s.unmount();
    const p = render(<HwDesignArea project={project} areaId="pcb" />);
    expect(await screen.findByRole("table", { name: "PCB design rules" })).toHaveTextContent("1.44 mm");
    p.unmount();
    render(<HwDesignArea project={project} areaId="pcblayout" />);
    expect(await screen.findByRole("img", { name: "Placement floorplan" })).toHaveTextContent("Power entry");
  });

  it("offers to regenerate when Hardware Design moved to a newer baseline", async () => {
    const fetch = serve({
      "/hw-design": () => ({ design: { ...design(), baselineId: "b1", baselineLabel: "SYS-BL v1.1" }, ready: true, boardFixed: true,
        board: "High", reason: "", stageBaselineId: "b2", stageBaselineLabel: "SYS-BL v1.2" }),
      "/hw-design/generate": () => ({ ...design(), baselineId: "b2", baselineLabel: "SYS-BL v1.2" }),
    });
    render(<HwDesignArea project={project} areaId="hwarch" />);
    expect(await screen.findByRole("status")).toHaveTextContent("Made from SYS-BL v1.1. Hardware Design now uses SYS-BL v1.2");
    await userEvent.click(screen.getByRole("button", { name: "Regenerate from SYS-BL v1.2" }));
    expect(fetch.mock.calls.some(([u]) => String(u).endsWith("/generate"))).toBe(true);
    await vi.waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });

  it("asks nothing when the design is from the baseline in use, or there are no baselines", async () => {
    serve({ "/hw-design": () => ({ design: { ...design(), baselineId: "b2" }, ready: true, boardFixed: true, board: "", reason: "",
      stageBaselineId: "b2", stageBaselineLabel: "SYS-BL v1.2" }) });
    const r = render(<HwDesignArea project={project} areaId="hwarch" />);
    await screen.findByText("HW-AS-VCU");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    r.unmount();
    serve({ "/hw-design": () => ({ design: design(), ready: true, boardFixed: true, board: "", reason: "" }) });
    render(<HwDesignArea project={project} areaId="hwarch" />);
    await screen.findByText("HW-AS-VCU");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("writes CSV with quoted cells", () => {
    expect(toCsv([["a", 1], ['x,"y"', "z"]])).toBe('a,1\r\n"x,""y""",z');
  });
});
