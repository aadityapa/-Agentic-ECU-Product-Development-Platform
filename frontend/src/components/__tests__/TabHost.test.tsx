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

const phaseTab = (name: RegExp) => within(screen.getByTestId("phasebar")).getByRole("tab", { name });
const areaTabs = () => within(screen.getByTestId("tabstrip")).getAllByRole("tab").map((t) => t.textContent);

describe("TabHost by phase (two rows of tabs)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(projectClient, "snapshot").mockResolvedValue(snapshot);
  });

  it("shows the six numbered phase tabs in order, with their area count", () => {
    renderWith({ dashboard: true, settings: true });
    const tabs = within(screen.getByTestId("phasebar")).getAllByRole("tab");
    expect(tabs.map((t) => t.querySelector(".phasetab__label")?.textContent)).toEqual([
      "Project Configuration", "System Engineering", "Software Design", "Hardware Design",
      "Validation & Verification", "Project Status Report",
    ]);
    expect(tabs.map((t) => t.querySelector(".phasetab__no")?.textContent)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(tabs[3]).toHaveTextContent("6 areas");
    expect(tabs[5]).toHaveAttribute("aria-selected", "true");     // opens on Status summary, as before
  });

  it("shows the chosen phase's areas as tabs, Overview first", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/System Engineering/));
    expect(areaTabs()).toEqual(["Overview", "Hardware board & HSIS", "Collect system specifications", "Analysis", "Sync",
      "System-level configuration", "System architecture"]);
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(phaseTab(/Software Design/));
    expect(areaTabs()).toEqual(["Overview", "K-Stack", "IDE & Workspace", "Build", "Release software", "Flashing"]);
    expect(screen.getByRole("tab", { name: "Release software" })).toHaveClass("areatab--new");
    await userEvent.click(phaseTab(/Validation & Verification/));
    expect(areaTabs()).toEqual(["Overview", "Test environment", "Test specification", "Flash", "Automation",
      "Report analysis", "Delivery report"]);
  });

  it("opens on the status summary (the Dashboard), as before", async () => {
    renderWith({ dashboard: true, requirements: true, settings: true });
    expect(screen.getByRole("tab", { name: "Status summary" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("X")).toBeInTheDocument();
  });

  it("renders the setup form for Project setup", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/Project Configuration/));
    await userEvent.click(screen.getByRole("tab", { name: "Project setup" }));
    const panel = screen.getByTestId("tabpanel");
    expect(within(panel).getByText("Project setup")).toBeInTheDocument();
  });

  it("keeps an area locked while the workflow has not reached it", async () => {
    renderWith({ dashboard: true, settings: true, architecture: false });
    await userEvent.click(phaseTab(/System Engineering/));
    await userEvent.click(screen.getByRole("tab", { name: "System architecture" }));
    expect(screen.getByTestId("area-locked")).toHaveTextContent("opens when the project's workflow reaches it");
  });

  it("shows a new area as not available yet, without data", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/Hardware Design/));
    await userEvent.click(screen.getByRole("tab", { name: "PCB layout" }));
    const area = screen.getByTestId("area-new");
    expect(area).toHaveTextContent("PCB layout");
    expect(area).toHaveTextContent("Not available yet");
  });

  it("shows a phase overview with one card per area, tagged Existing or New", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/Software Design/));
    const ov = screen.getByTestId("phase-overview");
    const cards = within(ov).getAllByRole("button");
    expect(cards.map((c) => c.querySelector(".ph-card__name")?.textContent)).toEqual(
      ["K-Stack", "IDE & Workspace", "Build", "Release software", "Flashing"]);
    expect(cards[0]).toHaveTextContent("Existing");
    expect(cards[3]).toHaveTextContent("New");
    expect(cards[4]).toHaveTextContent("Existing");
    await userEvent.click(cards[3]);
    expect(screen.getByTestId("area-new")).toHaveTextContent("Release software");
    expect(screen.getByRole("tab", { name: "Release software" })).toHaveAttribute("aria-selected", "true");
  });

  it("marks the hardware board as global", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/System Engineering/));
    const board = within(screen.getByTestId("phase-overview")).getAllByRole("button")[0];
    expect(board).toHaveTextContent("Hardware board & HSIS");
    expect(board).toHaveTextContent("Global");
  });
});
