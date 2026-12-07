import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../../App";
import { authClient } from "../../api/authClient";
import { projectClient } from "../../api/projectClient";
import type { Project, ProjectSnapshot } from "../../types/project";

// Engineer's rule (2026-12-07): the home page (Start here, My projects) has no phase tabs and no area tabs;
// they appear only once a project is open.

const snapshot: ProjectSnapshot = {
  importedFiles: 0, analysisStatus: "not_started", identifiedEcu: null, requirementCount: 0, openQuestions: 0,
  validationStatus: "not_run", architectureStatus: "not_started", generationStatus: "not_started",
  buildStatus: "not_started", testStatus: "not_started", latestActivity: null,
};
const project: Project = {
  id: "p1", name: "Asha BCM", status: "in_progress", ecuType: null,
  createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-07T00:00:00Z",
  setup: {
    customer: null, vehiclePlatform: null, ecuName: null, ecuType: null, description: null, vehicleSegment: null,
    developmentStandard: "unknown", targetOS: null, microcontroller: null, compiler: null, ide: null,
    kstackLocation: null, outputDir: null, sourceDir: null, simulationTool: null, vcsRepo: null, confidentiality: "internal",
  },
  workflow: [], tabAvailability: { dashboard: true, settings: true }, history: [],
};

beforeEach(() => {
  vi.restoreAllMocks();
  try { sessionStorage.clear(); } catch { /* none */ }
  // every other request of the page answers "not found"
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ detail: "Not found" }), { status: 404, headers: { "Content-Type": "application/json" } }));
  vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false,
    user: { username: "asha", name: "Asha Rao", role: "engineer" } });
  vi.spyOn(projectClient, "list").mockResolvedValue([{ id: "p1", name: "Asha BCM", status: "in_progress", ecuType: null, updatedAt: "2026-12-07T00:00:00Z" }]);
  vi.spyOn(projectClient, "open").mockResolvedValue(project);
  vi.spyOn(projectClient, "snapshot").mockResolvedValue(snapshot);
});
afterEach(() => { try { sessionStorage.clear(); } catch { /* none */ } });

describe("phase tabs only inside a project", () => {
  it("the home page shows no phase tabs and no old bars; a project shows the phase tabs only, with a way back", async () => {
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByRole("heading", { name: "My projects" })).toBeInTheDocument();
    expect(screen.queryByTestId("phasebar")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Project Configuration/ })).not.toBeInTheDocument();
    // the old bars are gone everywhere: File / Project menus, Ready / Validation, the workflow stage bar
    expect(screen.queryByTestId("menubar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notif-bar")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Workflow progress")).not.toBeInTheDocument();

    await userEvent.click(await screen.findByRole("button", { name: /Asha BCM/ }));
    expect(await screen.findByTestId("phasebar")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Project Configuration/ })).toBeInTheDocument();
    // inside the project: the phase tabs only, no area tab row, and none of the old bars
    expect(screen.queryByRole("tab", { name: "Overview" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("menubar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notif-bar")).not.toBeInTheDocument();
    expect(screen.queryByText(/Validation: /)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Workflow progress")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "File" })).not.toBeInTheDocument();
    // what the File menu did that still matters: back to My projects closes the project
    await userEvent.click(screen.getByRole("button", { name: /My projects/ }));
    expect(await screen.findByRole("heading", { name: "My projects" })).toBeInTheDocument();
    expect(screen.queryByTestId("phasebar")).not.toBeInTheDocument();
  });
});
