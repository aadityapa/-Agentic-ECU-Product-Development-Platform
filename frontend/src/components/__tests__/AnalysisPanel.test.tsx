import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AnalysisPanel } from "../Tabs/AnalysisPanel";
import { ProjectProvider } from "../../state/projectStore";
import { analysisClient } from "../../api/analysisClient";
import type { Project } from "../../types/project";
import type { AnalysisSummary } from "../../types/analysis";

const project = { id: "p1", name: "X", ecuType: null, updatedAt: "t" } as unknown as Project;

// AnalysisPanel uses useProject() (refresh after confirm) → needs a provider.
const renderPanel = () =>
  render(
    <ProjectProvider initialProject={project}>
      <AnalysisPanel project={project} />
    </ProjectProvider>,
  );

const summary: AnalysisSummary = {
  result: {
    id: "AN-1",
    projectId: "p1",
    createdAt: "2026-01-01T00:00:00Z",
    provider: "mock",
    ecuIdentification: {
      recommended: "Instrument cluster (IPC)",
      confidence: 0.82,
      evidence: ["mentions 'speed'", "mentions 'fuel'"],
      alternatives: [{ type: "BCM", confidence: 0.11 }],
      questions: [],
      lowConfidence: false,
    },
    statements: [
      {
        id: "STM-1",
        text: "The ECU shall acquire wheel speed",
        classification: "functional",
        flags: ["missing_units"],
        sourceRefs: [],
        suggestion: "Suggested: state explicit units and a numeric limit or range.",
      },
    ],
    clarifications: [],
    parameters: [],
  },
  classificationCounts: { communication: 2, diagnostic: 1 },
  flagCounts: { ambiguous: 1 },
};

const withClarifications: AnalysisSummary = {
  ...summary,
  result: {
    ...summary.result,
    clarifications: [
      {
        question: "Confirm this is an IPC?",
        suggestedAnswer: "Likely yes — evidence points to IPC.",
        rationale: "Strongest keyword match.",
        userAnswer: null,
      },
    ],
  },
};

describe("AnalysisPanel", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("renders ECU identification with confidence and evidence", async () => {
    vi.spyOn(analysisClient, "get").mockResolvedValue(summary);
    renderPanel();
    expect(await screen.findByText("Instrument cluster (IPC)")).toBeInTheDocument();
    expect(screen.getByText("82%")).toBeInTheDocument();
    expect(screen.getByText("mentions 'speed'")).toBeInTheDocument();
    expect(screen.getByText(/communication · 2/)).toBeInTheDocument();
    expect(screen.getByText(/Classified requirements/)).toBeInTheDocument();
    expect(
      screen.getByText("The ECU shall acquire wheel speed"),
    ).toBeInTheDocument();
  });

  it("shows the AI suggested fix for a flagged requirement", async () => {
    vi.spyOn(analysisClient, "get").mockResolvedValue(summary);
    renderPanel();
    expect(
      await screen.findByText(/state explicit units and a numeric limit/),
    ).toBeInTheDocument();
  });

  it("renders clarifying questions with the AI's suggested answer and saves", async () => {
    vi.spyOn(analysisClient, "get").mockResolvedValue(withClarifications);
    const save = vi
      .spyOn(analysisClient, "saveClarifications")
      .mockResolvedValue(withClarifications);
    renderPanel();
    expect(await screen.findByText(/Confirm this is an IPC/)).toBeInTheDocument();
    expect(screen.getByText(/Likely yes — evidence points to IPC/)).toBeInTheDocument();
    const box = screen.getByPlaceholderText(/Your answer/);
    await userEvent.type(box, "Yes, it is an IPC.");
    await userEvent.click(screen.getByRole("button", { name: /Save answers/ }));
    expect(save).toHaveBeenCalledWith("p1", [
      { index: 0, answer: "Yes, it is an IPC." },
    ]);
  });

  it("offers a confirm gate and calls confirmEcu", async () => {
    vi.spyOn(analysisClient, "get").mockResolvedValue(summary);
    const confirm = vi.spyOn(analysisClient, "confirmEcu").mockResolvedValue(summary);
    renderPanel();
    const btn = await screen.findByRole("button", {
      name: /Confirm Instrument cluster/,
    });
    await userEvent.click(btn);
    expect(confirm).toHaveBeenCalledWith("p1", "Instrument cluster (IPC)");
  });

  it("renders nothing when there is no analysis", async () => {
    const spy = vi.spyOn(analysisClient, "get").mockResolvedValue(null);
    const { container } = render(
      <ProjectProvider initialProject={project}>
        <AnalysisPanel project={project} />
      </ProjectProvider>,
    );
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(container.querySelector(".an")).toBeNull();
  });
});
