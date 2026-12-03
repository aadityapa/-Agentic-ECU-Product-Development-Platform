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
    const one = screen.getByLabelText("Block diagram of Seat heating");
    expect(within(one).getByText("Heater switch")).toBeInTheDocument();
    expect(within(one).getByText("pin J1.A4")).toBeInTheDocument();
    expect(within(one).getByText("shared ×2")).toBeInTheDocument();
    expect(within(one).getByText("Sent over the network")).toBeInTheDocument();
    expect(within(one).getByText("NTC")).toBeInTheDocument();
    expect(screen.getByText(/Confirm the limit/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next application" }));
    expect(within(screen.getByLabelText("Block diagram of Seat memory")).getByText("not considered")).toBeInTheDocument();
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
});
