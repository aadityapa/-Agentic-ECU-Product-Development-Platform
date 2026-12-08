import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmptyWorkspace } from "../EmptyWorkspace";

describe("EmptyWorkspace", () => {
  const noop = () => {};

  it("shows the project actions on the screen after home, without the Requirements section", async () => {
    render(
      <EmptyWorkspace
        onCreateNew={noop}
        onOpenExisting={noop}
        onImportRequirements={noop}
        onCreateRequirementsManually={noop}
      />,
    );
    // the home page carries the headings; the actions are one step on
    expect(screen.getByRole("heading", { level: 1, name: "KARNEX AI Studio" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Agentic ECU Product Development Platform" })).toBeInTheDocument();
    expect(screen.queryByText("Create New Project")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Get started" }));
    expect(screen.getByText("Create New Project")).toBeInTheDocument();
    expect(screen.getByText("Open Existing Project")).toBeInTheDocument();
    expect(screen.queryByText("Import Requirements")).not.toBeInTheDocument();
    expect(screen.queryByText("Create Requirements Manually")).not.toBeInTheDocument();
  });

  it("fires the create callback on click", async () => {
    const onCreateNew = vi.fn();
    render(
      <EmptyWorkspace
        onCreateNew={onCreateNew}
        onOpenExisting={noop}
        onImportRequirements={noop}
        onCreateRequirementsManually={noop}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Get started" }));
    await userEvent.click(screen.getByText("Create New Project"));
    expect(onCreateNew).toHaveBeenCalledOnce();
  });
});
