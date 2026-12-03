import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MenuBar } from "../MenuBar/MenuBar";
import { ProjectProvider } from "../../state/projectStore";
import type { Project } from "../../types/project";

const project: Project = {
  id: "1",
  name: "X",
  status: "draft",
  ecuType: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  setup: {
    customer: null, vehiclePlatform: null, ecuName: null, ecuType: null,
    description: null, vehicleSegment: null, developmentStandard: "unknown",
    targetOS: null, microcontroller: null, compiler: null, ide: null,
    kstackLocation: null, outputDir: null, sourceDir: null, simulationTool: null,
    vcsRepo: null, confidentiality: "internal",
  },
  workflow: [],
  tabAvailability: { dashboard: true, requirements: true, settings: true },
  history: [],
};

function renderMenu(initialProject: Project | null) {
  return render(
    <ProjectProvider initialProject={initialProject}>
      <MenuBar onNewProject={() => {}} onOpenProject={() => {}} />
    </ProjectProvider>,
  );
}

describe("File menu", () => {
  it("exposes every specified File item", async () => {
    renderMenu(project);
    await userEvent.click(screen.getByRole("button", { name: "File" }));
    const menu = screen.getByTestId("file-menu");
    for (const label of [
      "New Project",
      "Open Project",
      "Save",
      "Save As…",
      "Close Project",
      "Import",
      "Export",
      "Recent Projects",
      "Exit",
    ]) {
      expect(within(menu).getByText(label)).toBeInTheDocument();
    }
  });

  it("disables project-scoped items when no project is open", async () => {
    renderMenu(null);
    await userEvent.click(screen.getByRole("button", { name: "File" }));
    const menu = screen.getByTestId("file-menu");
    expect(within(menu).getByText("Save").closest("button")).toBeDisabled();
    expect(within(menu).getByText("New Project").closest("button")).toBeEnabled();
  });
});

describe("Project menu", () => {
  it("exposes every specified Project item", async () => {
    renderMenu(project);
    await userEvent.click(screen.getByRole("button", { name: "Project" }));
    const menu = screen.getByTestId("project-menu");
    for (const label of [
      "Project Information",
      "Analyze Requirements",
      "Validate Project",
      "Project Settings",
      "Toolchain Settings",
      "Integration Settings",
      "Generate Artifacts",
      "Build Project",
      "Run Tests",
      "Project History",
    ]) {
      expect(within(menu).getByText(label)).toBeInTheDocument();
    }
  });
});
