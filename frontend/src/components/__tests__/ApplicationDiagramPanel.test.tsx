import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApplicationDiagramPanel } from "../Tabs/ApplicationDiagramPanel";
import { workspaceClient, type ApplicationSet } from "../../api/workspaceClient";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "Seat ECU" } as Project;
const sig = (name: string, extra = {}) => ({ name, via: "hw" as const, kind: "di", shared: 1, ...extra });
const set: ApplicationSet = {
  source: "matrix", sourceText: "the interface matrix on sheet Interfaces of seat.xlsx", documents: ["seat.xlsx"], edited: false, aiAvailable: false,
  applications: [
    { id: "heat", name: "Seat heating", document: "seat.xlsx", where: "sheet Interfaces, row 4", note: "Confirm the limit.",
      inputs: [sig("Ignition switch", { shared: 2 }), sig("Heater switch", { pin: "J1.A4" }), sig("Temp sensor (NTC)", { kind: "ai" })],
      outputs: [sig("Seat heater", { kind: "hsOut" }), { name: "Heater status", via: "can", kind: "can", shared: 1 }] },
    { id: "mem", name: "Seat memory", document: "seat.xlsx", where: "sheet Interfaces, row 5", note: "",
      inputs: [sig("Ignition switch", { shared: 2 }), sig("Memory button", { notConsidered: true })], outputs: [sig("Slide motor", { kind: "hbridge" })] },
  ],
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(workspaceClient, "applications").mockResolvedValue(set);
});

describe("ApplicationDiagramPanel", () => {
  it("shows all applications combined, the shared signals, and one application with its signals", async () => {
    render(<ApplicationDiagramPanel project={project} />);
    const tiles = await screen.findByRole("list", { name: "Applications" });
    expect(within(tiles).getByRole("button", { name: "Seat heating: 3 inputs, 2 outputs" })).toBeInTheDocument();
    expect(screen.getByText(/2 applications with 4 inputs and 3 outputs/)).toBeInTheDocument();
    // the shared signal highlights the applications that use it
    const chip = within(screen.getByLabelText("Shared signals")).getByRole("button", { name: /Ignition switch/ });
    await userEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    // a block opens its own diagram
    await userEvent.click(within(tiles).getByRole("button", { name: /Seat heating/ }));
    const one = screen.getByLabelText("Port diagram of Seat heating");
    expect(within(one).getByText("Heater switch")).toBeInTheDocument();
    expect(within(one).getByText("pin J1.A4")).toBeInTheDocument();
    expect(within(one).getByText("shared ×2")).toBeInTheDocument();
    // left: require ports, right: provide ports, grouped by bus
    expect(within(within(one).getByRole("region", { name: "Require ports" })).getByRole("list", { name: "Require ports: Hardwired" })).toHaveTextContent("Heater switch");
    expect(within(one).getByRole("list", { name: "Provide ports: CAN" })).toHaveTextContent("Heater status");
    expect(within(one).getByText("NTC")).toBeInTheDocument();
    expect(screen.getByText(/Confirm the limit/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next application" }));
    expect(within(screen.getByLabelText("Port diagram of Seat memory")).getByText("not considered")).toBeInTheDocument();
  });

  it("lets the engineer move a signal to another application and saves it", async () => {
    const save = vi.spyOn(workspaceClient, "saveApplications").mockResolvedValue({ ...set, edited: true });
    render(<ApplicationDiagramPanel project={project} />);
    await userEvent.click(await screen.findByRole("tab", { name: "Individual" }));
    await userEvent.click(screen.getByRole("button", { name: "Correct" }));
    await userEvent.selectOptions(screen.getByLabelText("Move Heater switch"), "mem");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const sent = save.mock.calls[0][1];
    expect(sent[0].inputs.map((s) => s.name)).toEqual(["Ignition switch", "Temp sensor (NTC)"]);
    expect(sent[1].inputs.map((s) => s.name)).toContain("Heater switch");
  });

  it("says what the reader looks for when nothing was found", async () => {
    vi.spyOn(workspaceClient, "applications").mockResolvedValue({ ...set, applications: [], source: "" });
    render(<ApplicationDiagramPanel project={project} />);
    expect(await screen.findByText(/No applications were found in the documents/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read the documents again" })).toBeInTheDocument();
  });

  it("draws the flow diagram of all applications and the flow chart of one", async () => {
    render(<ApplicationDiagramPanel project={project} />);
    await screen.findByRole("list", { name: "Applications" });
    await userEvent.click(screen.getByRole("tab", { name: "Flow diagram" }));
    expect(screen.getByRole("img", { name: /Flow diagram of Seat ECU: 2 input groups, 2 applications, 3 output groups/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Seat memory: show its signal flow" }));
    expect(screen.getByRole("status")).toHaveTextContent(/Seat memory reads .* × 2 and drives .* × 1\./);
    await userEvent.click(screen.getByRole("button", { name: "Show its flow chart" }));
    const chart = screen.getByRole("list", { name: "Flow chart of Seat memory" });
    const steps = within(chart).getAllByRole("listitem").map((li) => li.textContent);
    expect(steps[0]).toMatch(/Start/);
    expect(steps[1]).toMatch(/Read 1 wired input.*Ignition switch/);      // the skipped button is left out
    expect(steps[steps.length - 2]).toMatch(/Drive 1 output.*Slide motor/);
    expect(steps[steps.length - 1]).toMatch(/End of cycle/);
    expect(screen.getByText(/1 signal marked "not considered" is left out/)).toBeInTheDocument();
  });
});

describe("flow chart and port details", () => {
  const app = {
    id: "pwr", name: "Power mode", note: "", document: "FS_01.docx", where: "",
    inputs: [{ name: "HW_KL15_In", via: "hw" as const, info: "Ignition input | Source: Hardwired pin X1.02 | Data type: Digital" },
      { name: "BMS_State", via: "can" as const }, { name: "INT_Brk", via: "internal" as const }],
    outputs: [{ name: "PWR_VehState", via: "internal" as const }],
    states: [{ name: "SLEEP", description: "Low power" }, { name: "STANDBY", description: "Awake" }, { name: "READY", description: "HV on" }],
    transitions: [{ id: "T01", source: "SLEEP", target: "STANDBY", condition: "Any wake source", action: "Close main relay" },
      { id: "T02", source: "STANDBY", target: "READY", condition: "Start pressed", action: "Request HV" },
      { id: "T09", source: "Any", target: "SLEEP", condition: "KL15 off", action: "Power down" }],
  };

  it("draws the state machine the document defines, and the inputs-to-outputs chart on request", async () => {
    const { FlowChart } = await import("../Tabs/ApplicationFlow");
    render(<FlowChart app={app} />);
    expect(screen.getByRole("img", { name: "State machine of Power mode" })).toBeInTheDocument();
    const rows = within(screen.getByRole("table", { name: "Transitions of Power mode" })).getAllByRole("row");
    expect(rows).toHaveLength(4);
    await userEvent.click(rows[1]);
    expect(screen.getByRole("status")).toHaveTextContent("T01: SLEEP → STANDBY. When: Any wake source. Then: Close main relay.");
    await userEvent.click(screen.getByRole("tab", { name: "Inputs to outputs" }));
    const steps = within(screen.getByRole("list", { name: "Flow chart of Power mode" })).getAllByRole("listitem").map((li) => li.textContent);
    // wired, network and internal signals are separate steps
    expect(steps.join("|")).toMatch(/Read 1 wired input.*Receive 1 network signal.*Take 1 internal signal from other features.*Give 1 internal signal to other features/);
  });

  it("says what an input is when it is pointed at, and the flow diagram can be zoomed", async () => {
    const { PortDiagram } = await import("../Tabs/PortDiagram");
    const { FlowDiagram } = await import("../Tabs/ApplicationFlow");
    render(<><PortDiagram app={app} apps={[app]} /><FlowDiagram apps={[app]} title="VCU" onChart={() => undefined} /></>);
    const tip = screen.getByRole("tooltip");
    expect(tip).toHaveTextContent("HW_KL15_In");
    expect(tip).toHaveTextContent("Input · Hardwired");
    expect(tip).toHaveTextContent("Ignition input");
    expect(tip).toHaveTextContent("Source: Hardwired pin X1.02");
    // internal signals are their own group, not "Network"
    expect(screen.getByRole("img", { name: /Flow diagram of VCU/ })).toHaveTextContent(/Internal1 input/);
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByRole("group", { name: "Zoom" })).toHaveTextContent("125%");
    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByRole("group", { name: "Zoom" })).toHaveTextContent("100%");
  });
});
