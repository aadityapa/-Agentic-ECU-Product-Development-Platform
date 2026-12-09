import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ArchitecturePage } from "../Tabs/ArchitecturePage";
import type { EcuArchitecture } from "../../types/ecuArch";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "VCU" } as unknown as Project;

const arch = (extra: Partial<EcuArchitecture> = {}): EcuArchitecture => ({
  projectId: "p1", ecuType: "VCU", controller: "S32K344", toolchain: ["TASKING VX 6.3"], ide: "AURIX Development Studio 1.10",
  provider: "stages", createdAt: "", queries: [], queriesResolved: true, layerNotes: {}, artifacts: [], confirmed: false,
  swcs: [{ id: "swc.0", name: "Power_Mode_Management_SWC", feature: "Power Mode Management", kind: "application", selected: true, note: "",
    description: "From feature Power Mode Management; software requirements SWR_PWR_003.",
    runnables: [{ name: "Power_Mode_Management_Main_10ms", event: "TimingEvent", periodMs: 10 }],
    ports: [{ name: "BMS_ContactorSts", kind: "sender-receiver", direction: "required", elements: ["BMS_ContactorSts"] }], pim: [] }],
  rte: [{ fromRef: "Com.BMS_ContactorSts", toRef: "Power_Mode_Management_SWC.BMS_ContactorSts", kind: "network (CAN)" }],
  bsw: [{ id: "bsw.Com", name: "Com", category: "services", static: true, config: [], selected: true, note: "", description: "Network signals of the features." }],
  mcal: [{ id: "mcal.Can", name: "Can", controller: "S32K344", config: [], selected: true, note: "" }],
  source: "stages", builtAt: "2026-12-09T02:30:00",
  inputs: { baseline: "SYS-BL v2.0", ecu: "VCU", board: "KARNEX VCU", mcu: "S32K344", signals: 46, can: ["PT-CAN 500 kbit/s"], lin: [],
    features: ["Power Mode Management"], swRequirements: { total: 3, approved: 1, used: 1 }, ide: "", compiler: "", kstack: "" },
  findings: [{ level: "warning", swc: "", port: "TurnLamp", text: "TurnLamp: Not mapped to a pad on the Pins step." }],
  ...extra,
} as EcuArchitecture);

let urls: string[] = [];
function serve(get: EcuArchitecture | null) {
  urls = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    urls.push(`${init?.method ?? "GET"} ${url}`);
    const body = url.endsWith("/from-stages") ? arch() : get;
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  }));
}
beforeEach(() => vi.unstubAllGlobals());

describe("Software architecture from the stages", () => {
  it("builds from the stages on first open, with no AI step, and says what it read", async () => {
    serve(null);
    const opened: string[] = [];
    render(<ArchitecturePage project={project} onOpenTab={(t) => opened.push(t)} />);
    const box = await screen.findByRole("group", { name: "What the architecture is built from" });
    expect(urls).toContain("POST /api/projects/p1/ecu-arch/from-stages");
    expect(urls.some((u) => u.includes("/queries") || u.endsWith("/generate"))).toBe(false);
    expect(box).toHaveTextContent("Hardware (System Engineering, SYS-BL v2.0): VCU · KARNEX VCU · S32K344 · 46 finalized signals · CAN PT-CAN 500 kbit/s");
    expect(box).toHaveTextContent("Software requirements (Software Design), the base of the application layer: 1 in Software requirements (1 approved), 2 left out. Each SWC, runnable and port comes from them.");
    expect(box).toHaveTextContent("IDE and compiler (Development Environment Setup): AURIX Development Studio 1.10 · TASKING VX 6.3");
    expect(box).toHaveTextContent("1 thing(s) to look at");
    expect(screen.getByText("Power_Mode_Management_SWC")).toBeInTheDocument();
    expect(screen.queryByText(/Clarifications|ECU profile|with AI/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(opened).toEqual(["devenv"]);
    expect(screen.getByRole("button", { name: "Generate IDE project / SWC code / ARXML" })).toBeEnabled();
  });

  it("keeps one built from the stages and builds it again on request; an earlier AI one is replaced", async () => {
    serve(arch());
    const { unmount } = render(<ArchitecturePage project={project} />);
    await screen.findByRole("group", { name: "What the architecture is built from" });
    expect(urls).toEqual(["GET /api/projects/p1/ecu-arch"]);
    await userEvent.click(screen.getByRole("button", { name: "Build again from the stages" }));
    expect(urls).toContain("POST /api/projects/p1/ecu-arch/from-stages");
    unmount();
    serve(arch({ source: "ai" }));
    render(<ArchitecturePage project={project} />);
    await screen.findByRole("group", { name: "What the architecture is built from" });
    expect(urls).toContain("POST /api/projects/p1/ecu-arch/from-stages");
  });

  it("shows every port's network or hardware signal, and the engineer corrects an ambiguous one", async () => {
    // KARNEX 2026-12-09: "it should show the mapping of the actual Network signals or H/W Signals to the SWC modules"
    const mapped = arch({
      portSummary: { ports: 4, ok: 2, info: 0, warnings: 1, errors: 1, network: 3, hardware: 1,
        sources: [{ document: "Vehicle.dbc", kind: "dbc", bus: "CAN", channel: "CAN0", node: "VCU", signals: 245, importable: true }] },
      portMap: [
        { swc: "Pwr_SWC", port: "BMS_HVReady", direction: "in", kind: "network", status: "ok", level: "ok",
          target: "CAN CAN0 · BMS_Sts1.BMS_HVReady (Vehicle.dbc, received)", candidates: [], note: "" },
        { swc: "Pwr_SWC", port: "HW_KL30_Volt", direction: "in", kind: "hardware", status: "ok", level: "ok",
          target: "IoHwAb · HW_KL30_Volt (HW_KL30_Volt)", candidates: [], note: "" },
        { swc: "Pwr_SWC", port: "CLU_Speed", direction: "in", kind: "network", status: "ambiguous", level: "warning", target: "",
          candidates: [{ key: "Vehicle.dbc|CLU_Sts|Speed", label: "CAN CAN0 · CLU_Sts.Speed (Vehicle.dbc, received)" },
            { key: "Vehicle.dbc|CLU_Sts2|Speed", label: "CAN CAN0 · CLU_Sts2.Speed (Vehicle.dbc, received)" }],
          note: "2 received signals fit: choose the one this port carries." },
        { swc: "Pwr_SWC", port: "Odometer", direction: "in", kind: "network", status: "missing", level: "error", target: "",
          candidates: [], note: "No signal named like Odometer in Vehicle.dbc." },
      ],
    });
    const bodies: unknown[] = [];
    urls = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      urls.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      const body = url.endsWith("/port-signals")
        ? { network: [{ key: "Vehicle.dbc|IC_Sts|Odo", label: "CAN CAN0 · IC_Sts.Odo (Vehicle.dbc, received)", dir: "rx" }], hardware: [] }
        : mapped;
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }));
    render(<ArchitecturePage project={project} />);
    const box = await screen.findByRole("group", { name: "Port mapping" });
    expect(box).toHaveTextContent("Network database: Vehicle.dbc (CAN0, node VCU, 245 signals)");
    expect(box).toHaveTextContent("4 ports: 2 mapped, 1 to check, 1 error(s).");
    // the problems first; all ports on request
    expect(screen.queryByText("BMS_HVReady")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All ports (4)" }));
    expect(screen.getByText("CAN CAN0 · BMS_Sts1.BMS_HVReady (Vehicle.dbc, received)")).toBeInTheDocument();
    expect(screen.getByText("IoHwAb · HW_KL30_Volt (HW_KL30_Volt)")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Map Pwr_SWC.CLU_Speed" }), "Vehicle.dbc|CLU_Sts2|Speed");
    expect(urls).toContain("POST /api/projects/p1/ecu-arch/port-map");
    expect(bodies[bodies.length - 1]).toEqual({ swc: "Pwr_SWC", port: "CLU_Speed", choice: { kind: "network", key: "Vehicle.dbc|CLU_Sts2|Speed" } });
    // a signal not found: any database signal of its direction, or not on the network
    const odo = screen.getByText("Odometer").closest("tr")!;
    await userEvent.click(within(odo).getByRole("button", { name: "Other signal…" }));
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Other signal for Pwr_SWC.Odometer" }), "Vehicle.dbc|IC_Sts|Odo");
    expect(bodies[bodies.length - 1]).toEqual({ swc: "Pwr_SWC", port: "Odometer", choice: { kind: "network", key: "Vehicle.dbc|IC_Sts|Odo" } });
    await userEvent.click(within(screen.getByText("Odometer").closest("tr")!).getByRole("button", { name: "Not on the network" }));
    expect(bodies[bodies.length - 1]).toEqual({ swc: "Pwr_SWC", port: "Odometer", choice: { kind: "feature" } });
  });
});
