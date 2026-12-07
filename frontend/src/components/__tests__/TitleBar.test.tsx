import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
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
  it("always shows the KARNEX logo in place of the studio's name", () => {
    render(<TitleBar project={null} />);
    expect(screen.getByRole("img", { name: "KARNEX AI Studio" })).toBeInTheDocument();
  });

  it("goes Home (Start here) from the Home button beside the user and from the logo", async () => {
    const back = vi.fn();
    render(<TitleBar project={project} onBack={back} />);
    await userEvent.click(screen.getByRole("button", { name: /^Home$/ }));
    expect(back).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("img", { name: "KARNEX AI Studio" }));
    expect(back).toHaveBeenCalledTimes(2);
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

  it("goes back to My projects, and shows what the old notification bar showed: working and errors", async () => {
    const back = vi.fn();
    const dismiss = vi.fn();
    render(<TitleBar project={project} onBack={back} busy error="Saving failed" onDismissError={dismiss} />);
    expect(screen.getByText("Working…")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Saving failed");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismiss).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /My projects/ }));
    expect(back).toHaveBeenCalled();
    expect(screen.queryByText(/Validation/)).not.toBeInTheDocument();
  });
});
