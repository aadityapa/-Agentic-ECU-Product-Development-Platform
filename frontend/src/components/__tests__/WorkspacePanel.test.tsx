import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspacePanel } from "../Tabs/WorkspacePanel";
import { workspaceClient } from "../../api/workspaceClient";
import type { Project } from "../../types/project";
import { pinPlan, workspace, workspaceOptions } from "./wizardFixtures";

const project = { id: "p1", name: "Truck BCM" } as Project;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(workspaceClient, "pinmap").mockResolvedValue(pinPlan);
  vi.spyOn(workspaceClient, "sync").mockResolvedValue(workspace);
  vi.spyOn(workspaceClient, "ideKnowledge").mockResolvedValue({ scanned: true, summary: "- ARM GCC: S32DS/build_tools/gcc_v10.2" });
  vi.spyOn(workspaceClient, "options").mockResolvedValue(workspaceOptions);
  vi.spyOn(workspaceClient, "check").mockResolvedValue({ ok: true, projectDir: "D:\\ECU Projects\\Truck BCM", exists: false, message: "" });
});

describe("WorkspacePanel", () => {
  it("shows what was created, the DBC files and the K-Stack pin mapping", async () => {
    vi.spyOn(workspaceClient, "get").mockResolvedValue(workspace);
    render(<WorkspacePanel project={project} />);
    expect(await screen.findByText("K-Stack project")).toBeInTheDocument();
    expect(screen.getByText("Renesas RH850F1K, LQFP100")).toBeInTheDocument();
    expect(screen.getByText(/12 messages, 80 signals, node BCM/)).toBeInTheDocument();
    expect(screen.getByText(/2 of 3 MCU pins configured in the Port module, 1 to check/)).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getByText("Door ajar")).toBeInTheDocument();
    expect(within(table).getByText("CTXD1")).toBeInTheDocument();
    expect(within(table).getByText(/confirm in K-Stack/)).toBeInTheDocument();
    // unused pins are hidden until asked for
    expect(within(table).queryByText("DI_uC_IP3")).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Show unused pins"));
    expect(within(table).getByText("DI_uC_IP3")).toBeInTheDocument();
  });

  it("loads a DBC file into K-Stack and updates the project on request", async () => {
    vi.spyOn(workspaceClient, "get").mockResolvedValue(workspace);
    const add = vi.spyOn(workspaceClient, "addDbc").mockResolvedValue(workspace);
    const gen = vi.spyOn(workspaceClient, "generate").mockResolvedValue(workspace);
    render(<WorkspacePanel project={project} />);
    const file = new File(["BU_: BCM"], "Comfort.dbc");
    await userEvent.upload(await screen.findByLabelText("Add files to K-Stack"), file);
    await waitFor(() => expect(add).toHaveBeenCalledWith("p1", file));
    await userEvent.click(screen.getByRole("button", { name: "Update K-Stack project" }));
    await waitFor(() => expect(gen).toHaveBeenCalledWith("p1"));
  });

  it("shows what was read from S32 Design Studio", async () => {
    vi.spyOn(workspaceClient, "get").mockResolvedValue(workspace);
    const scan = vi.spyOn(workspaceClient, "ideScan").mockResolvedValue({ scanned: true, summary: "- SDK: S32SDK_S32K1XX_RTM_4.0.3" });
    render(<WorkspacePanel project={project} />);
    expect(await screen.findByText(/ARM GCC: S32DS\/build_tools\/gcc_v10.2/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(scan).toHaveBeenCalled());
    expect(await screen.findByText(/S32SDK_S32K1XX_RTM_4.0.3/)).toBeInTheDocument();
  });

  it("lets the engineer say which database node this ECU is", async () => {
    vi.spyOn(workspaceClient, "get").mockResolvedValue(workspace);
    const update = vi.spyOn(workspaceClient, "updateDbc").mockResolvedValue(workspace);
    render(<WorkspacePanel project={project} />);
    const node = await screen.findByLabelText("This ECU's node in Body_CAN.dbc");
    expect(node).toHaveValue("BCM");
    await userEvent.clear(node);
    await userEvent.type(node, "CCM{enter}");
    await waitFor(() => expect(update).toHaveBeenCalledWith("p1", "Body_CAN.dbc", { node: "CCM" }));
  });

  it("syncs the input files on load and shows what changed", async () => {
    vi.spyOn(workspaceClient, "get").mockResolvedValue(workspace);
    const sync = vi.spyOn(workspaceClient, "sync").mockResolvedValue({
      ...workspace, updatedAt: "later",
      lastSync: { added: ["Chassis.kdbc"], changed: ["Body_CAN.dbc"], removed: [], errors: [], at: "2026-11-25T10:00:00Z" },
    });
    render(<WorkspacePanel project={project} />);
    await waitFor(() => expect(sync).toHaveBeenCalledWith("p1"));
    expect(await screen.findByText(/added Chassis.kdbc; updated Body_CAN.dbc/)).toBeInTheDocument();
    expect(screen.getByText(/kept up to date with your folders automatically/)).toBeInTheDocument();
    // where it cannot be automated, generation is left to K-Stack
    expect(screen.getByText(/Press Generate in K-Stack/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate code" })).not.toBeInTheDocument();
  });

  it("generates the code through K-Stack when the command is set up", async () => {
    const ready = { ...workspace, generateConfigured: true, automation: "ui" as const, genFiles: 0 };
    vi.spyOn(workspaceClient, "get").mockResolvedValue(ready);
    vi.spyOn(workspaceClient, "sync").mockResolvedValue(ready);
    const gen = vi.spyOn(workspaceClient, "generateCode").mockResolvedValue({
      ...ready, genFiles: 42, updatedAt: "later",
      lastGenerate: { ok: true, configured: true, method: "ui", command: [], returncode: 0, generated: 42, log: [], logFile: "",
        steps: [{ name: "Input files", ok: true, detail: "Sync / Update applied 1 changed database(s)." },
          { name: "Generate code", ok: true, detail: "22 generated, 0 failed" }],
        message: "K-Stack generated the code: 42 files written.", at: "2026-11-25T10:00:00Z" },
    });
    render(<WorkspacePanel project={project} />);
    expect(await screen.findByText(/presses Sync \/ Update and Generate for you/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Generate code" }));
    await waitFor(() => expect(gen).toHaveBeenCalledWith("p1"));
    expect(await screen.findByText("42 files in src/bsw")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("K-Stack generated the code: 42 files written.");
    expect(screen.getByText("22 generated, 0 failed")).toBeInTheDocument();
  });

  it("changes the K-Stack installation and the platform", async () => {
    vi.spyOn(workspaceClient, "get").mockResolvedValue(workspace);
    const setTools = vi.spyOn(workspaceClient, "setTools").mockResolvedValue({ ...workspace, platformId: "aurix", platformLabel: "AURIX Development Studio" });
    render(<WorkspacePanel project={project} />);
    await userEvent.click(await screen.findByRole("button", { name: "Change tools" }));
    await userEvent.selectOptions(await screen.findByLabelText("Which workspace platform?"), "aurix");
    await userEvent.click(screen.getByRole("button", { name: "Save tools" }));
    await waitFor(() => expect(setTools).toHaveBeenCalledWith("p1", expect.objectContaining({ platformId: "aurix" })));
    expect(await screen.findByRole("button", { name: "Open AURIX Development Studio" })).toBeInTheDocument();
  });

  it("offers to create the project folder when the project has none", async () => {
    vi.spyOn(workspaceClient, "get").mockResolvedValue(null);
    const create = vi.spyOn(workspaceClient, "create").mockResolvedValue(workspace);
    render(<WorkspacePanel project={project} />);
    expect(await screen.findByText(/This project has no folder yet/)).toBeInTheDocument();
    const go = screen.getByRole("button", { name: "Create project folder" });
    await waitFor(() => expect(go).toBeEnabled());
    await userEvent.click(go);
    await waitFor(() => expect(create).toHaveBeenCalledWith("p1", expect.objectContaining({ location: "D:\\ECU Projects" })));
    expect(await screen.findByText("K-Stack project")).toBeInTheDocument();
  });
});
