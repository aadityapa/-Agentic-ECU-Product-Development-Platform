import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { Dashboard } from "../Tabs/Dashboard";
import { ProjectProvider } from "../../state/projectStore";
import { projectClient } from "../../api/projectClient";
import { projectInfoClient } from "../../api/projectInfoClient";
import type { Project, ProjectSnapshot } from "../../types/project";

const project: Project = {
  id: "1",
  name: "Cluster_A1",
  status: "analyzing",
  ecuType: "IPC",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  setup: {
    customer: "Acme",
    vehiclePlatform: "EV-1",
    ecuName: null,
    ecuType: "IPC",
    description: null,
    vehicleSegment: null,
    developmentStandard: "autosar_classic",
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
  tabAvailability: {},
  history: [],
};

const snapshot: ProjectSnapshot = {
  importedFiles: 3,
  analysisStatus: "in_progress",
  identifiedEcu: "IPC",
  requirementCount: 47,
  openQuestions: 6,
  validationStatus: "not_run",
  architectureStatus: "not_started",
  generationStatus: "not_started",
  buildStatus: "not_started",
  testStatus: "not_started",
  latestActivity: "Project setup updated.",
};

describe("Dashboard", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("renders snapshot cards and identified ECU from the server", async () => {
    vi.spyOn(projectClient, "snapshot").mockResolvedValue(snapshot);
    render(
      <ProjectProvider initialProject={project}>
        <Dashboard project={project} />
      </ProjectProvider>,
    );
    expect(await screen.findByText("47")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("6")).toBeInTheDocument();
    expect(screen.getByTestId("dash-ecu")).toHaveTextContent("IPC");
    expect(screen.getByText("Project setup updated.")).toBeInTheDocument();
  });

  it("no longer asks for a customer or platform: with neither set it shows neither, and no setup button", async () => {
    vi.spyOn(projectClient, "snapshot").mockResolvedValue(snapshot);
    const bare = { ...project, setup: { ...project.setup, customer: null, vehiclePlatform: null } };
    render(
      <ProjectProvider initialProject={bare}>
        <Dashboard project={bare} />
      </ProjectProvider>,
    );
    await screen.findByText("47");
    expect(screen.queryByRole("button", { name: "Complete project setup" })).not.toBeInTheDocument();
    expect(screen.queryByText(/No customer set|platform TBD|Add customer and vehicle platform/)).not.toBeInTheDocument();
  });

  it("points at Project setup only while the ECU is not chosen", async () => {
    vi.spyOn(projectClient, "snapshot").mockResolvedValue(snapshot);
    const noEcu = { ...project, ecuType: null, setup: { ...project.setup, ecuType: null } };
    render(
      <ProjectProvider initialProject={noEcu}>
        <Dashboard project={noEcu} />
      </ProjectProvider>,
    );
    expect(await screen.findByText("Next: choose the ECU")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Project setup" })).toBeInTheDocument();
  });

  it("shows the customer from Project setup's Customer card", async () => {
    vi.spyOn(projectInfoClient, "get").mockResolvedValue({ customer: { oem: "Acme Trucks" } } as never);
    render(
      <ProjectProvider initialProject={project}>
        <Dashboard project={project} />
      </ProjectProvider>,
    );
    expect(await screen.findByText(/Acme Trucks/)).toBeInTheDocument();
  });
});
