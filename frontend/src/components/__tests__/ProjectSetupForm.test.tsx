import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectSetupForm } from "../Tabs/ProjectSetupForm";
import { ProjectProvider } from "../../state/projectStore";
import { projectClient } from "../../api/projectClient";
import type { Project } from "../../types/project";

const project: Project = {
  id: "1",
  name: "Cluster_A1",
  status: "draft",
  ecuType: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  setup: {
    customer: null,
    vehiclePlatform: null,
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
  tabAvailability: {},
  history: [],
};

describe("ProjectSetupForm", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("renders the project name disabled and key fields", () => {
    render(
      <ProjectProvider initialProject={project}>
        <ProjectSetupForm project={project} />
      </ProjectProvider>,
    );
    const nameInput = screen.getByDisplayValue("Cluster_A1");
    expect(nameInput).toBeDisabled();
    expect(screen.getByText("Customer / organization")).toBeInTheDocument();
    expect(screen.getByText("Development standard")).toBeInTheDocument();
    expect(screen.getByText("KStack install / service location")).toBeInTheDocument();
  });

  it("saves setup through the client and confirms", async () => {
    const spy = vi
      .spyOn(projectClient, "updateSetup")
      .mockResolvedValue({ ...project, setup: { ...project.setup, customer: "Acme" } });

    render(
      <ProjectProvider initialProject={project}>
        <ProjectSetupForm project={project} />
      </ProjectProvider>,
    );

    await userEvent.type(
      screen.getByPlaceholderText("e.g. IPC, ABS, BCM"),
      "IPC",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save setup" }));

    expect(spy).toHaveBeenCalledOnce();
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });
});
