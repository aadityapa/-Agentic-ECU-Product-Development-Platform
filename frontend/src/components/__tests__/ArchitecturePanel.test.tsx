import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ArchitecturePanel } from "../Tabs/ArchitecturePanel";
import { ProjectProvider } from "../../state/projectStore";
import { architectureClient } from "../../api/architectureClient";
import type { Project } from "../../types/project";
import type { Architecture } from "../../types/architecture";

const project = { id: "p1", name: "X" } as unknown as Project;

const arch: Architecture = {
  projectId: "p1",
  createdAt: "2026-01-01T00:00:00Z",
  systemContext: "IPC within the vehicle network.",
  swBoundary: "SWCs over RTE.",
  communicationArch: "CAN via Com/PduR.",
  diagnosticArch: "UDS via Dcm.",
  memoryArch: "NVM over Fee/Fls.",
  modeArch: "EcuM states.",
  safetyArch: "QM.",
  securityArch: "None.",
  bootArch: "Bootloader.",
  deploymentArch: "Single-core.",
  swcs: [
    {
      id: "SWC-001", name: "DisplayManager", purpose: "Render", responsibilities: ["rendering"],
      providedInterfaces: ["P"], requiredInterfaces: ["R"], ports: [], dataElements: [],
      runnables: [], events: [], timing: "20 ms", dependencies: [], diagnostics: "",
      safetyClass: "QM", resourceEstimate: "2KB", testRequirements: [], requirementIds: ["REQ-SW-0001"],
    },
  ],
  bsw: [{ name: "Dcm", category: "Diagnostics", rationale: "UDS", recommended: true }],
  mcal: [{ name: "Can", category: "Communication", rationale: "CAN driver", recommended: true }],
  decisions: [
    { topic: "ECU type", recommendation: "IPC", alternatives: ["BCM"], tradeoff: "t", risk: "r", open: true },
  ],
  risks: ["Low ECU confidence."],
  approvalStatus: "draft",
};

function renderPanel() {
  return render(
    <ProjectProvider initialProject={project}>
      <ArchitecturePanel project={project} />
    </ProjectProvider>,
  );
}

describe("ArchitecturePanel", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("offers generation when there is no architecture", async () => {
    vi.spyOn(architectureClient, "get").mockResolvedValue(null);
    renderPanel();
    expect(
      await screen.findByRole("button", { name: "Generate architecture" }),
    ).toBeInTheDocument();
  });

  it("shows the gate error when generation is blocked", async () => {
    vi.spyOn(architectureClient, "get").mockResolvedValue(null);
    vi.spyOn(architectureClient, "generate").mockRejectedValue(
      new Error("API 409: Requirements must be approved"),
    );
    renderPanel();
    await userEvent.click(await screen.findByRole("button", { name: "Generate architecture" }));
    expect(await screen.findByText(/must be approved/)).toBeInTheDocument();
  });

  it("renders architecture views, decisions and an approve action", async () => {
    vi.spyOn(architectureClient, "get").mockResolvedValue(arch);
    renderPanel();
    expect(await screen.findByText("System context")).toBeInTheDocument();
    expect(screen.getByText("IPC within the vehicle network.")).toBeInTheDocument();
    expect(screen.getByText("ECU type")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Approve architecture" }),
    ).toBeInTheDocument();
  });

  it("approves the architecture via the client", async () => {
    vi.spyOn(architectureClient, "get").mockResolvedValue(arch);
    const approve = vi
      .spyOn(architectureClient, "approve")
      .mockResolvedValue({ ...arch, approvalStatus: "approved" });
    renderPanel();
    await userEvent.click(await screen.findByRole("button", { name: "Approve architecture" }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith("p1"));
  });
});
