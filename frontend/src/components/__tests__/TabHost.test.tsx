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
const cards = () => within(screen.getByTestId("phase-overview")).getAllByRole("button");
const cardNames = () => cards().map((c) => c.querySelector(".ph-card__name")?.textContent);
const openCard = async (name: string) => userEvent.click(cards().find((c) => c.querySelector(".ph-card__name")?.textContent === name)!);

describe("TabHost by phase (phase tabs, overview cards)", () => {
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
    expect(tabs[3]).toHaveTextContent("8 areas");
    expect(tabs[5]).toHaveAttribute("aria-selected", "true");     // opens on Status summary, as before
  });

  it("has no area tab row: a phase tab opens the phase's overview cards in order", async () => {
    renderWith({ dashboard: true, settings: true });
    expect(screen.queryByRole("tab", { name: "Overview" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Status summary" })).not.toBeInTheDocument();
    await userEvent.click(phaseTab(/System Engineering/));
    expect(cardNames()).toEqual(["Collect system specifications", "Analysis", "Sync",
      "HW Signals", "System architecture", "Baseline"]);
    await userEvent.click(phaseTab(/Software Design/));
    expect(cardNames()).toEqual(["Development Environment Setup", "System specification analysis", "Software requirements", "Software architecture", "K-Stack", "Build", "Release software", "Flashing"]);
    await userEvent.click(phaseTab(/Hardware Design/));
    expect(cardNames()).toEqual(["Tool and Environment Setup", "System specification analysis", "Hardware architecture", "Circuit design", "Schematic design", "PCB design", "PCB layout", "BOM"]);
    await userEvent.click(phaseTab(/Validation & Verification/));
    expect(cardNames()).toEqual(["Test environment", "System specification analysis", "Test specification", "Software validation", "Flash", "Automation", "Report analysis", "Delivery report"]);
  });

  it("inside an area, a line leads back to the phase's overview", async () => {
    renderWith({ dashboard: true, requirements: true, settings: true });
    const where = screen.getByRole("navigation", { name: "Where you are" });
    expect(where).toHaveTextContent("Project Status Report overview");
    expect(where).toHaveTextContent("Status summary");
    expect(await screen.findByText("X")).toBeInTheDocument();     // the Dashboard
    await userEvent.click(within(where).getByRole("button", { name: /Project Status Report overview/ }));
    expect(screen.getByTestId("phase-overview")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Where you are" })).not.toBeInTheDocument();
  });

  it("Project setup no longer shows the old setup form", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/Project Configuration/));
    await openCard("Project setup");
    expect(screen.getByRole("navigation", { name: "Where you are" })).toHaveTextContent("Project setup");
    const panel = screen.getByTestId("tabpanel");
    for (const old of ["Save setup", "Integration & Storage", "Standard & Platform", "Toolchain and integration settings"])
      expect(within(panel).queryByText(old)).not.toBeInTheDocument();
  });

  it("Sync holds the reprogramming procedure and the specification questions; System architecture does not", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ detail: "Not found" }), { status: 404, headers: { "Content-Type": "application/json" } }));
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/System Engineering/));
    await openCard("Sync");
    const reprog = () => screen.getByTestId("tabpanel").querySelector("section.rp");     // the card (loading, its error or its content)
    expect(reprog()).not.toBeNull();
    await userEvent.click(within(screen.getByRole("navigation", { name: "Where you are" })).getByRole("button", { name: /System Engineering overview/ }));
    await openCard("System architecture");
    expect(reprog()).toBeNull();
  });

  it("keeps an area locked while the workflow has not reached it", async () => {
    renderWith({ dashboard: true, settings: true, clarifications: false });
    await userEvent.click(phaseTab(/Software Design/));
    await openCard("Software architecture");
    expect(screen.getByTestId("area-locked")).toHaveTextContent("opens when the project's workflow reaches it");
  });

  it("shows a new area as not available yet, without data", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/Project Status Report/));
    await openCard("Risks & issues");
    const area = screen.getByTestId("area-new");
    expect(area).toHaveTextContent("Risks & issues");
    expect(area).toHaveTextContent("Not available yet");
  });

  it("opens the Hardware Design screens (built from System Engineering)", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/Hardware Design/));
    await openCard("PCB layout");
    expect(await screen.findByTestId("hw-design")).toHaveTextContent("PCB layout");
  });

  it("tags each overview card Existing or New, with its status dot", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/Validation & Verification/));
    const c = cards();
    expect(c[0]).toHaveTextContent("Existing");
    expect(c[6]).toHaveTextContent("New");                 // Report analysis (Release software is built since 2026-12-08)
    expect(c[7]).toHaveTextContent("Existing");
    expect(c[6].querySelector(".ph-dot--new")).not.toBeNull();
    await userEvent.click(c[6]);
    expect(screen.getByTestId("area-new")).toHaveTextContent("Report analysis");
  });

  it("has no Hardware board & HSIS card: the board is asked in Project setup and Collect system specifications", async () => {
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/System Engineering/));
    expect(cardNames()).not.toContain("Hardware board & HSIS");
  });

  it("shows the stage's baseline bar on downstream areas and the Baseline area last in System Engineering", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/baselines")) return new Response(JSON.stringify({
        milestones: [], baselines: [], crs: [], gates: [], gatesOk: false, inReview: null, draftChangedSinceLatest: null,
        nextVersion: { minor: "1.0", major: "2.0" }, latestMilestoneId: null,
        stages: { hwdesign: {}, swdesign: {}, vv: {} },
      }), { status: 200 });
      return new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
    });
    renderWith({ dashboard: true, settings: true });
    await userEvent.click(phaseTab(/System Engineering/));
    expect(cardNames()[cardNames().length - 1]).toBe("Baseline");
    await openCard("Baseline");
    expect(await screen.findByTestId("baseline-panel")).toBeInTheDocument();
    await userEvent.click(phaseTab(/Hardware Design/));
    await openCard("Hardware architecture");
    expect(await screen.findByTestId("stage-baseline")).toHaveTextContent("No approved baseline yet");
  });
});
