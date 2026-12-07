import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentRun } from "../../api/kstackAgent";
import { workspaceClient } from "../../api/workspaceClient";
import { CreatedSummary } from "../Wizard/CreatedSummary";
import { workspace } from "./wizardFixtures";

// K-Stack on this PC (the agent): a stand-in that reports a finished run, as the real panel does after its last stage
vi.mock("../Wizard/KStackAgentPanel", () => ({
  KStackAgentPanel: ({ onRun }: { onRun?: (r: AgentRun | null) => void }) => (
    <div>
      <button type="button" onClick={() => onRun?.(null)}>Run that fails</button>
      <button type="button" onClick={() => onRun?.({ project: null, steps: [], validation: null,
        generated: { success: true, output: "", modules: [], log: [] } })}>Create, configure and generate in K-Stack</button>
    </div>
  ),
}));
vi.mock("../Wizard/ConfigCheck", () => ({ ConfigCheck: () => null }));

beforeEach(() => vi.restoreAllMocks());

describe("The ready summary is the result of generating the code from K-Stack", () => {
  it("hosted site: shown after K-Stack on this PC generated the code, with the project read again", async () => {
    const hosted = { ...workspace, hosted: true };
    const fresh = vi.spyOn(workspaceClient, "get").mockResolvedValue(hosted);
    const onReady = vi.fn();
    render(<CreatedSummary workspace={hosted} summaryOnGenerate onReady={onReady} />);
    expect(screen.queryByRole("region", { name: "Project summary" })).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent("Generate the code from K-Stack (K-Stack on this PC, below)");

    await userEvent.click(screen.getByRole("button", { name: "Run that fails" }));
    expect(screen.queryByRole("region", { name: "Project summary" })).toBeNull();
    expect(onReady).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Create, configure and generate in K-Stack" }));
    const summary = await screen.findByRole("region", { name: "Project summary" });
    expect(within(summary).getByText("K-Stack project")).toBeInTheDocument();
    expect(within(summary).getByText("Pin mapping (Port module)")).toBeInTheDocument();
    expect(fresh).toHaveBeenCalledWith("p1");
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("the Dashboard shows the summary as before", () => {
    render(<CreatedSummary workspace={workspace} compact onWorkspace={() => {}} />);
    expect(screen.getByRole("region", { name: "Project summary" })).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
  });
});
