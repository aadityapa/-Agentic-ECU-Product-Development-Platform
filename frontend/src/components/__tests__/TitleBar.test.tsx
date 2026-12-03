import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { TitleBar } from "../TitleBar";
import type { Project } from "../../types/project";

const project: Project = {
  id: "1",
  name: "Brake ECU",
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
  tabAvailability: {},
  history: [],
};

describe("TitleBar", () => {
  it("always shows the app title", () => {
    render(<TitleBar project={null} />);
    expect(
      screen.getByText("KARNEX AI Studio"),
    ).toBeInTheDocument();
  });

  it("shows placeholder meta when no project", () => {
    render(<TitleBar project={null} />);
    expect(screen.getByTestId("project-name")).toHaveTextContent("none");
    expect(screen.getByTestId("project-ecu-type")).toHaveTextContent(
      "Not identified",
    );
  });

  it("reflects project name, status and ecu type", () => {
    render(<TitleBar project={project} />);
    expect(screen.getByTestId("project-name")).toHaveTextContent("Brake ECU");
    expect(screen.getByTestId("project-status")).toHaveTextContent("Draft");
    expect(screen.getByTestId("project-ecu-type")).toHaveTextContent(
      "Not identified",
    );
  });
});
