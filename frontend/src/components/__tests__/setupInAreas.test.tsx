import { useEffect } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewProjectForm } from "../NewProjectForm";
import { TabHost } from "../Tabs/TabHost";
import { ProjectProvider, useProject } from "../../state/projectStore";
import { projectClient } from "../../api/projectClient";
import { ecuSelectClient } from "../../api/ecuSelectClient";
import { workspaceClient } from "../../api/workspaceClient";
import { agentClient } from "../../api/agentClient";
import type { Project, ProjectSnapshot } from "../../types/project";
import { board, ecu, matchResult, workspaceOptions } from "./wizardFixtures";

// The New ECU project wizard is replaced (engineer, 2026-12-07): a short New project form, then the project opens
// on its phase tabs and every set-up step is filled in inside its own area.

const catalog = [ecu(21, "BCM – Body Control Module", "Body"), ecu(11, "ABS ECU", "Braking")];
const snapshot: ProjectSnapshot = {
  importedFiles: 0, analysisStatus: "not_started", identifiedEcu: null, requirementCount: 0, openQuestions: 0,
  validationStatus: "not_run", architectureStatus: "not_started", generationStatus: "not_started",
  buildStatus: "not_started", testStatus: "not_started", latestActivity: null,
};
const project = {
  id: "p1", name: "Truck BCM", status: "draft", ecuType: null, createdAt: "", updatedAt: "",
  setup: { customer: null }, workflow: [], tabAvailability: { dashboard: true, settings: true }, history: [],
} as unknown as Project;

let kept: Record<string, unknown> | null = null;
beforeEach(() => {
  vi.restoreAllMocks();
  kept = null;
  try { sessionStorage.clear(); } catch { /* none */ }
  // the server keeps the set-up draft of the project; every other request answers "not found"
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/wizard-draft")) {
      if (init?.method === "PUT") { kept = JSON.parse(String(init.body)).draft; return new Response("{}", { status: 200 }); }
      return new Response(JSON.stringify({ draft: kept }), { status: kept ? 200 : 404, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ detail: "Not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  });
  vi.spyOn(ecuSelectClient, "catalog").mockResolvedValue(catalog);
  vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board]);
  vi.spyOn(ecuSelectClient, "get").mockResolvedValue(null);
  vi.spyOn(ecuSelectClient, "functionIo").mockImplementation(async (_no, fn) => ({ function: fn, inputs: [], outputs: [], provider: "built-in" }));
  vi.spyOn(ecuSelectClient, "suggestFunctions").mockResolvedValue({ ecuNo: 21, functions: ["Central locking"], provider: "built-in", model: null });
  vi.spyOn(ecuSelectClient, "match").mockImplementation(async (no, r) => matchResult(catalog.find((e) => e.no === no) ?? catalog[0], r!));
  vi.spyOn(workspaceClient, "options").mockResolvedValue(workspaceOptions);
  vi.spyOn(workspaceClient, "check").mockImplementation(async (location, name) => ({
    ok: location.length > 2, projectDir: `${location}\\${name}`, exists: false, message: "The folder will be created.",
  }));
  vi.spyOn(workspaceClient, "suggestDomain").mockResolvedValue({ name: "", suggestions: [], provider: "built-in" });
  vi.spyOn(projectClient, "snapshot").mockResolvedValue(snapshot);
});

function Opener({ tab }: { tab: string }) {
  const { setActiveTab } = useProject();
  useEffect(() => { setActiveTab(tab); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  return null;
}

describe("New project form", () => {
  it("asks only the name, the folder and the AI model, makes the project and keeps the set-up at Domain", async () => {
    const create = vi.spyOn(projectClient, "create").mockResolvedValue({ ...project, name: "Truck BCM" });
    const model = vi.spyOn(agentClient, "saveSettings").mockResolvedValue({} as never);
    const onCreated = vi.fn();
    render(<NewProjectForm onCreated={onCreated} onCancel={() => undefined} />);
    const dlg = screen.getByRole("dialog", { name: "New project" });
    expect(within(dlg).queryByText("Which vehicle domain is this ECU in?")).not.toBeInTheDocument();
    const go = within(dlg).getByRole("button", { name: "Create project" });
    expect(go).toBeDisabled();
    await userEvent.type(within(dlg).getByLabelText("Project name"), "Truck BCM");
    const where = await within(dlg).findByLabelText("Where should the project be stored?");
    await userEvent.clear(where);
    await userEvent.type(where, "D:\\ECU Projects");
    await vi.waitFor(() => expect(go).toBeEnabled());
    await userEvent.click(go);
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith("p1"));
    expect(create).toHaveBeenCalledWith("Truck BCM");
    expect(kept).toMatchObject({ name: "Truck BCM", step: 1, createdId: "p1", setup: { location: "D:\\ECU Projects" } });
    expect(model).not.toHaveBeenCalled();        // no model picked: the engineer's default
  });
});

describe("set-up steps inside their areas", () => {
  const open = (tab: string) => render(
    <ProjectProvider initialProject={project}><Opener tab={tab} /><TabHost /></ProjectProvider>,
  );

  it("Project setup shows Project, Domain and ECU as steps, on the first one not filled in", async () => {
    kept = { name: "Truck BCM", step: 1, createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    open("setup");
    const steps = await screen.findByRole("tablist", { name: "Set-up steps" });
    expect(within(steps).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Project", "Domain", "ECU"]);
    expect(await screen.findByText("Which vehicle domain is this ECU in?")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();      // in the page, not over it
    // nothing to show beside a new project's first steps: no viewer, the form takes the full width
    expect(screen.queryByLabelText("Live hardware view")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Project" }));
    expect(await screen.findByText("What is this project called?")).toBeInTheDocument();
    expect(screen.queryByLabelText("Live hardware view")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /viewer/ })).not.toBeInTheDocument();
  });

  it("a step that needs an earlier one says which, and goes there", async () => {
    kept = { name: "Truck BCM", step: 1, createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    open("board");
    expect(await screen.findByText(/This needs/)).toHaveTextContent("This needs Domain to be filled in first.");
    await userEvent.click(screen.getByRole("button", { name: "Go to Domain" }));
    expect(await screen.findByText("Which vehicle domain is this ECU in?")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Where you are" })).toHaveTextContent("Project setup");
  });

  it("picking the domain fills the step: its dot turns done, and Continue opens the ECU step", async () => {
    kept = { name: "Truck BCM", step: 1, createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    open("setup");
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("tab", { name: "ECU" })).toHaveAttribute("aria-selected", "true");
    expect(within(screen.getByRole("tab", { name: "Domain" })).getByText("", { selector: ".ph-dot--done" })).toBeInTheDocument();
  });
});

