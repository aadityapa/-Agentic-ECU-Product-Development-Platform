import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { Clarifications } from "../Tabs/Clarifications";
import { ProjectProvider } from "../../state/projectStore";
import { ecuBuildClient } from "../../api/ecuBuildClient";
import type { Project } from "../../types/project";
import type { EcuExpansion, EcuRefinement } from "../../types/ecuBuild";

const project = { id: "p1", name: "X" } as unknown as Project;

const unconfirmed = { confirmed: false } as unknown as EcuExpansion;
const confirmed = { confirmed: true, ecuType: "ABS ECU" } as unknown as EcuExpansion;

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

  it("gates on the top-level profile when it is not confirmed", async () => {
    vi.spyOn(ecuBuildClient, "get").mockResolvedValue(unconfirmed);
    vi.spyOn(ecuBuildClient, "getPlatform").mockResolvedValue(null);
    renderClar();
    expect(
      await screen.findByText(/Confirm the top-level ECU profile/),
    ).toBeInTheDocument();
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
