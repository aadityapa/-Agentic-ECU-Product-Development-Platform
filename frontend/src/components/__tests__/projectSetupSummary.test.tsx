import { useEffect } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectSetupSummary } from "../Tabs/ProjectSetupSummary";
import { TabHost } from "../Tabs/TabHost";
import { EmptyWorkspace } from "../EmptyWorkspace";
import { ProjectProvider, useProject } from "../../state/projectStore";
import { agentClient } from "../../api/agentClient";
import { authClient } from "../../api/authClient";
import { projectClient } from "../../api/projectClient";
import type { Project } from "../../types/project";

// The engineer decided against the project-information cards (2026-12-07): Project setup shows name, domain and
// ECU only, the AI model settings sit in AI agent & access, and My projects shows customer and status only when set.

const facts = { domain: "Braking and vehicle dynamics", ecu: "ABS ECU", ecuAbbr: "ABS", mcu: "", networks: [], folder: "D:\\ECU Projects\\Truck ABS" };
const project = {
  id: "p1", name: "Truck ABS", status: "draft", ecuType: null, createdAt: "", updatedAt: "",
  setup: { customer: null }, workflow: [], tabAvailability: { dashboard: true, settings: true }, history: [],
} as unknown as Project;
const access = {
  username: "asha", role: "engineer", agent: true, defaultModel: "gpt-6.2-sol", notAllowed: [],
  models: [{ provider: "openai", id: "gpt-6.2-sol", label: "GPT-6.2 Sol", use: "Everyday tasks", inPerM: 2, outPerM: 10 }],
  monthlyLimitUsd: 20, usedUsd: 0, keyConfigured: true, globalInstructions: "", memoryMode: "suggest", maxSteps: 25, tools: {},
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ detail: "Not found" }), { status: 404 }));
});

function Opener({ tab }: { tab: string }) {
  const { setActiveTab } = useProject();
  useEffect(() => { setActiveTab(tab); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  return null;
}

describe("Project setup summary", () => {
  it("shows the name, the domain chosen at creation and the ECU, nothing more", async () => {
    const change = vi.fn();
    render(<ProjectSetupSummary name="Truck ABS" facts={facts} onChangeEcu={change} />);
    const box = screen.getByRole("region", { name: "Project summary" });
    expect(box).toHaveTextContent("Truck ABS");
    expect(box).toHaveTextContent("Braking and vehicle dynamics");
    expect(box).toHaveTextContent("Chosen at creation");
    expect(box).toHaveTextContent("ABS ECU");
    expect(within(box).queryAllByRole("textbox")).toHaveLength(0);
    expect(box).not.toHaveTextContent(/Customer|Project code|Project status|fields filled|Storage folder/);
    await userEvent.click(within(box).getByRole("button", { name: "Change" }));
    expect(change).toHaveBeenCalled();
  });
});

describe("AI agent & access", () => {
  it("holds the project's AI model, steps per run and agent memory", async () => {
    vi.spyOn(agentClient, "access").mockResolvedValue(access as never);
    vi.spyOn(agentClient, "state").mockResolvedValue({
      settings: { model: "", instructions: "", memoryEnabled: true, maxSteps: null }, model: "gpt-6.2-sol", memory: [], runs: [], access,
    } as never);
    vi.spyOn(projectClient, "snapshot").mockRejectedValue(new Error("none"));
    render(<ProjectProvider initialProject={project}><Opener tab="agent" /><TabHost /></ProjectProvider>);
    expect((await screen.findAllByLabelText("Model for this project")).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Max steps per run").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Keep agent memory for this project/).length).toBeGreaterThan(0);
  });
});

describe("My projects card", () => {
  const show = async (row: Record<string, unknown>) => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: { username: "asha", name: "Asha", role: "engineer" } });
    vi.spyOn(projectClient, "list").mockResolvedValue([{ id: "p1", name: "Truck ABS", status: "in_progress", ecuType: null,
      updatedAt: new Date().toISOString(), ...row } as never]);
    render(<EmptyWorkspace onCreateNew={vi.fn()} onOpenExisting={vi.fn()} onImportRequirements={vi.fn()} onCreateRequirementsManually={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    return screen.findByRole("button", { name: /Truck ABS/ });
  };

  it("shows the customer and the project status when they are set", async () => {
    const card = await show({ customer: "Acme Trucks", projectStatus: "Nominated" });
    expect(card).toHaveTextContent("Acme Trucks");
    expect(within(card).getByTitle("Project status")).toHaveTextContent("Nominated");
  });

  it("leaves them out cleanly when they are not", async () => {
    const card = await show({});
    expect(within(card).queryByTitle("Project status")).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent(/null|undefined/);
  });
});
