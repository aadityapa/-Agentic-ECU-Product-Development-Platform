import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RequirementsReview } from "../Tabs/RequirementsReview";
import { requirementClient } from "../../api/requirementClient";
import type { Project } from "../../types/project";
import type { Requirement } from "../../types/requirement";

const project = { id: "p1", name: "X" } as unknown as Project;

const swReq: Requirement = {
  id: "REQ-SW-0001",
  group: "software",
  title: "Data over CAN",
  statement: "The ECU shall transmit data over CAN.",
  type: "communication",
  priority: "medium",
  rationale: "Derived from source.",
  source: ["¶1"],
  assumptions: [],
  safetyClass: "QM",
  securityRelevant: false,
  verificationMethod: "Test",
  acceptanceCriteria: "",
  childIds: [],
  changeHistory: [],
  approvalStatus: "draft",
  sourceStatementId: "STM-1",
};

describe("RequirementsReview", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("offers generation when there are no requirements", async () => {
    vi.spyOn(requirementClient, "list").mockResolvedValue([]);
    render(<RequirementsReview project={project} group="software" title="Software requirements" />);
    expect(
      await screen.findByRole("button", { name: "Generate requirements" }),
    ).toBeInTheDocument();
  });

  it("lists requirements filtered by group with id and approval", async () => {
    vi.spyOn(requirementClient, "list").mockResolvedValue([swReq]);
    render(<RequirementsReview project={project} group="software" title="Software requirements" />);
    expect(await screen.findByText("REQ-SW-0001")).toBeInTheDocument();
    expect(screen.getByText("draft")).toBeInTheDocument();
  });

  it("expands a requirement to show traceability and quality fields", async () => {
    vi.spyOn(requirementClient, "list").mockResolvedValue([swReq]);
    render(<RequirementsReview project={project} group="software" title="Software requirements" />);
    await userEvent.click(await screen.findByText("Data over CAN"));
    expect(screen.getByText(/traces to STM-1/)).toBeInTheDocument();
    expect(screen.getByText("Verification")).toBeInTheDocument();
  });
});
