import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TabHost } from "../Tabs/TabHost";
import { ProjectProvider } from "../../state/projectStore";
import { projectClient } from "../../api/projectClient";
import type { Project, ProjectSnapshot } from "../../types/project";

const snapshot: ProjectSnapshot = {
  importedFiles: 0,
  analysisStatus: "not_started",
  identifiedEcu: null,
  requirementCount: 0,
  openQuestions: 0,
  validationStatus: "not_run",
  architectureStatus: "not_started",
  generationStatus: "not_started",
  buildStatus: "not_started",
  testStatus: "not_started",
  latestActivity: "Created project 'X'.",
};

function makeProject(availability: Record<string, boolean>): Project {
  return {
    id: "1",
    name: "X",
    status: "draft",
    ecuType: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    setup: {
      customer: "Acme",
      vehiclePlatform: "EV-1",
      ecuName: null,
      ecuType: null,
      description: null,
      vehicleSegment: null,
      developmentStandard: "unknown",
      targetOS: null,
      microcontroller: null,
      compiler: null,
      ide: null,
      kstackLocation: null,
      outputDir: null,
      sourceDir: null,
      simulationTool: null,
      vcsRepo: null,
      confidentiality: "internal",
    },
    workflow: [],
    tabAvailability: availability,
    history: [],
  };
}

function renderWith(availability: Record<string, boolean>) {
  return render(
    <ProjectProvider initialProject={makeProject(availability)}>
      <TabHost />
    </ProjectProvider>,
  );
}

describe("TabHost gating", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(projectClient, "snapshot").mockResolvedValue(snapshot);
  });

  it("renders only available tabs and hides gated ones", () => {
    renderWith({
      dashboard: true,
      requirements: true,
      settings: true,
      architecture: false,
      build: false,
    });
    const strip = screen.getByTestId("tabstrip");
    expect(within(strip).getByText("Requirements")).toBeInTheDocument();
    expect(within(strip).getByText("Dashboard")).toBeInTheDocument();
    expect(within(strip).queryByText("Architecture")).toBeNull();
    expect(within(strip).queryByText("Build")).toBeNull();
  });

  it("renders the Dashboard for the dashboard tab", async () => {
    renderWith({ dashboard: true, requirements: true, settings: true });
    // Dashboard shows the project name as its heading
    expect(await screen.findByText("X")).toBeInTheDocument();
  });

  it("does not surface legacy folded-in tabs (P5 collapse)", () => {
    // Communication/SWC/BSW/MCAL etc. are folded into Classification/Architecture
    // and are no longer standalone tabs even if availability flags them.
    renderWith({ dashboard: true, communication: true, settings: true });
    const strip = screen.getByTestId("tabstrip");
    expect(within(strip).queryByText("Communication")).toBeNull();
    expect(within(strip).getByText("Dashboard")).toBeInTheDocument();
  });

  it("renders the setup form for the settings tab", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(screen.getByRole("tab", { name: "Settings" }));
    const panel = screen.getByTestId("tabpanel");
    expect(within(panel).getByText("Project setup")).toBeInTheDocument();
  });
});
