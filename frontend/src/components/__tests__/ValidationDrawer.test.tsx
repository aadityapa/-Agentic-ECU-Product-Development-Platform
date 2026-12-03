import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ValidationDrawer } from "../ValidationDrawer";
import { validationClient } from "../../api/validationClient";
import type { ValidationIssue } from "../../types/validation";

const issue: ValidationIssue = {
  id: "ISS-1",
  ruleId: "flag-ambiguous",
  severity: "major",
  description: "Ambiguous: “It shall be fast”",
  why: "Ambiguous wording leads to differing interpretations.",
  recommendation: "Rewrite to be measurable.",
  options: ["Accept recommendation", "Modify", "Defer", "Ignore with justification"],
  affectedStatementIds: ["STM-1"],
  sourceRefs: [],
  resolution: { action: "open" },
};

describe("ValidationDrawer", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("shows the current issue with severity and why", () => {
    render(
      <ValidationDrawer
        projectId="p1"
        issues={[issue]}
        onClose={() => {}}
        onChanged={() => {}}
      />,
    );
    expect(screen.getByText("major")).toBeInTheDocument();
    expect(
      screen.getByText(/Ambiguous wording leads to differing/),
    ).toBeInTheDocument();
  });

  it("blocks ignore without a justification", async () => {
    const resolve = vi.spyOn(validationClient, "resolve");
    render(
      <ValidationDrawer
        projectId="p1"
        issues={[issue]}
        onClose={() => {}}
        onChanged={() => {}}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Ignore with justification" }),
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(screen.getByText(/Enter a justification/)).toBeInTheDocument();
  });

  it("accepts a recommendation via the client", async () => {
    const resolve = vi
      .spyOn(validationClient, "resolve")
      .mockResolvedValue({ ...issue, resolution: { action: "accepted_recommendation" } });
    vi.spyOn(validationClient, "issues").mockResolvedValue([]);
    render(
      <ValidationDrawer
        projectId="p1"
        issues={[issue]}
        onClose={() => {}}
        onChanged={() => {}}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Accept recommendation" }),
    );
    expect(resolve).toHaveBeenCalledWith(
      "p1",
      "ISS-1",
      "accepted_recommendation",
      undefined,
    );
  });
});
