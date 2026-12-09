import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Clarifications } from "../Tabs/Clarifications";
import { ProjectProvider } from "../../state/projectStore";
import { ecuBuildClient } from "../../api/ecuBuildClient";
import type { Project } from "../../types/project";
import type { EcuExpansion, EcuRefinement } from "../../types/ecuBuild";

const project = { id: "p1", name: "X" } as unknown as Project;

const confirmed = { confirmed: true, ecuType: "ABS ECU", categories: [] } as unknown as EcuExpansion;

const refinement: EcuRefinement = {
  projectId: "p1",
  ecuType: "ABS ECU",
  provider: "mock",
  createdAt: "t",
  confirmed: false,
  segments: [
    {
      id: "communication",
      label: "Communication",
      manualNote: "",
      fields: [
        {
          id: "communication.0",
          label: "Number of CAN channels",
          type: "number",
          value: 1,
          options: [],
          unit: null,
          rationale: null,
        },
      ],
    },
  ],
};

// Clarifications uses useProject() for tab navigation → needs a provider.
const renderClar = () =>
  render(
    <ProjectProvider initialProject={project}>
      <Clarifications project={project} />
    </ProjectProvider>,
  );

describe("Clarifications", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("confirms the top-level profile here: the dashboard that held it is gone (KARNEX, 2026-12-09)", async () => {
    const profile = { projectId: "p1", ecuType: "VCU", confirmed: false, provider: "mock", createdAt: "t",
      categories: [{ id: "safety", label: "Safety", manualNote: "", items: [{ id: "s1", name: "ASIL B", selected: true, recommended: true, rationale: null }] }] } as unknown as EcuExpansion;
    vi.spyOn(ecuBuildClient, "get").mockResolvedValue(profile);
    vi.spyOn(ecuBuildClient, "getPlatform").mockResolvedValue(null);
    const select = vi.spyOn(ecuBuildClient, "select").mockResolvedValue({ ...profile, confirmed: true } as EcuExpansion);
    vi.spyOn(ecuBuildClient, "getRefinement").mockResolvedValue(refinement);
    renderClar();
    expect(await screen.findByRole("status")).toHaveTextContent("Step 1 of 3: confirm the top-level ECU profile below.");
    expect(screen.queryByText(/on the Dashboard/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Confirm .* Architecture/ })).toHaveAttribute("title", "Confirm the ECU profile (step 1 below) first");
    fireEvent.click(await screen.findByRole("button", { name: "Confirm profile" }));
    expect(select).toHaveBeenCalledWith("p1", expect.any(Array), true);
    // the detailed classification follows straight away
    expect(await screen.findByText(/Number of CAN channels/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Step 2 of 3");
  });

  it("shows the AI detailed classification once the profile is confirmed", async () => {
    vi.spyOn(ecuBuildClient, "get").mockResolvedValue(confirmed);
    vi.spyOn(ecuBuildClient, "getPlatform").mockResolvedValue(null);
    vi.spyOn(ecuBuildClient, "getRefinement").mockResolvedValue(refinement);
    renderClar();
    expect(
      await screen.findByText(/Number of CAN channels/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Uses CAN")).not.toBeInTheDocument();
  });

  it("shows a Confirm & continue to Architecture button", async () => {
    vi.spyOn(ecuBuildClient, "get").mockResolvedValue(confirmed);
    vi.spyOn(ecuBuildClient, "getPlatform").mockResolvedValue(null);
    vi.spyOn(ecuBuildClient, "getRefinement").mockResolvedValue(refinement);
    renderClar();
    expect(
      await screen.findByRole("button", { name: /Confirm .* Architecture/ }),
    ).toBeInTheDocument();
  });
});
