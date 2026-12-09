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

const catalog = [ecu(21, "BCM â€“ Body Control Module", "Body"), ecu(11, "ABS ECU", "Braking")];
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

const fillForm = async () => {
  const dlg = screen.getByRole("dialog", { name: "New project" });
  await userEvent.type(within(dlg).getByLabelText("Project name"), "Truck BCM");
  const where = await within(dlg).findByLabelText("Where should the project be stored?");
  await userEvent.clear(where);
  await userEvent.type(where, "D:\\ECU Projects");
  const go = within(dlg).getByRole("button", { name: "Create project" });
  await vi.waitFor(() => expect(go).toBeEnabled());
  return go;
};

describe("New project form", () => {
  it("asks name, folder and AI model, then the domain once in a pop-up, and makes the project with it", async () => {
    const create = vi.spyOn(projectClient, "create").mockResolvedValue({ ...project, name: "Truck BCM" });
    const model = vi.spyOn(agentClient, "saveSettings").mockResolvedValue({} as never);
    const onCreated = vi.fn();
    render(<NewProjectForm onCreated={onCreated} onCancel={() => undefined} />);
    expect(screen.queryByText("Which vehicle domain is this ECU in?")).not.toBeInTheDocument();
    expect(within(screen.getByRole("dialog", { name: "New project" })).getByRole("button", { name: "Create project" })).toBeDisabled();
    await userEvent.click(await fillForm());
    // the pop-up: a dialog named by its question
    const pop = await screen.findByRole("dialog", { name: "Which vehicle domain is this ECU in?" });
    expect(create).not.toHaveBeenCalled();
    await userEvent.click(await within(pop).findByRole("button", { name: /^Body/ }));
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith("p1"));
    expect(create).toHaveBeenCalledWith("Truck BCM");
    expect(kept).toMatchObject({ name: "Truck BCM", step: 2, domain: "Body", createdId: "p1", setup: { location: "D:\\ECU Projects" } });
    expect(screen.queryByRole("dialog", { name: "Which vehicle domain is this ECU in?" })).not.toBeInTheDocument();
    expect(model).not.toHaveBeenCalled();        // no model picked: the engineer's default
  });

  it("Cancel (or Esc) on the pop-up makes nothing and goes back to the form", async () => {
    const create = vi.spyOn(projectClient, "create").mockResolvedValue({ ...project, name: "Truck BCM" });
    render(<NewProjectForm onCreated={vi.fn()} onCancel={() => undefined} />);
    const go = await fillForm();
    await userEvent.click(go);
    await userEvent.click(within(await screen.findByRole("dialog", { name: /vehicle domain/ })).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: /vehicle domain/ })).not.toBeInTheDocument();
    await userEvent.click(go);
    await screen.findByRole("dialog", { name: /vehicle domain/ });
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /vehicle domain/ })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "New project" })).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    expect(kept).toBeNull();
  });
});

describe("set-up steps inside their areas", () => {
  const open = (tab: string) => render(
    <ProjectProvider initialProject={project}><Opener tab={tab} /><TabHost /></ProjectProvider>,
  );

  it("Project setup has no Domain step: it shows the domain read-only and opens on the ECU", async () => {
    kept = { name: "Truck BCM", step: 2, domain: "Body", createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    open("setup");
    // name, folder and model came from New project, the domain from its pop-up: the ECU, then whether the board is fixed
    expect(await screen.findByText("Which ECU?")).toBeInTheDocument();
    expect(within(screen.getByRole("tablist", { name: "Set-up steps" })).getAllByRole("tab").map((t) => t.textContent))
      .toEqual(["ECU", "Hardware board"]);
    expect((await screen.findByText("Vehicle domain")).closest("p")).toHaveTextContent("Vehicle domain Body");
    expect(screen.queryByText("Which vehicle domain is this ECU in?")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // nothing to show beside the ECU list yet: no viewer, the form takes the full width
    expect(screen.queryByLabelText("Live hardware view")).not.toBeInTheDocument();
  });

  it("an older project without a domain is asked once, in the pop-up, then never again", async () => {
    kept = { name: "Truck BCM", step: 1, createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    open("setup");
    const pop = await screen.findByRole("dialog", { name: "Which vehicle domain is this ECU in?" });
    await userEvent.click(await within(pop).findByRole("button", { name: /^Body/ }));
    expect(screen.queryByRole("dialog", { name: /vehicle domain/ })).not.toBeInTheDocument();
    expect(await screen.findByText("Which ECU?")).toBeInTheDocument();
    expect((await screen.findByText("Vehicle domain")).closest("p")).toHaveTextContent("Body");
    // another area, and back: no pop-up again
    await userEvent.click(within(screen.getByTestId("phasebar")).getByRole("tab", { name: /System Engineering/ }));
    await userEvent.click(within(screen.getByTestId("phasebar")).getByRole("tab", { name: /Project Configuration/ }));
    await userEvent.click(within(screen.getByTestId("phase-overview")).getAllByRole("button")[0]);
    expect(await screen.findByText("Which ECU?")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /vehicle domain/ })).not.toBeInTheDocument();
  });

  it("closing that pop-up leaves a note on the step, whose button asks again", async () => {
    kept = { name: "Truck BCM", step: 1, createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    open("setup");
    const pop = await screen.findByRole("dialog", { name: /vehicle domain/ });
    await userEvent.click(within(pop).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText(/This needs/)).toHaveTextContent("This needs Domain to be filled in first.");
    await userEvent.click(screen.getByRole("button", { name: "Go to Domain" }));
    expect(await screen.findByRole("dialog", { name: /vehicle domain/ })).toBeInTheDocument();
  });

  it("a project with only Project setup done: Project Configuration 100 %, the later phases 0 % with nothing in progress", async () => {
    kept = { name: "Truck BCM", step: 3, domain: "Body", ecuNo: 21, createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    open("phase:syseng");
    const bar = screen.getByTestId("phasebar");
    await vi.waitFor(() => expect(within(bar).getByRole("tab", { name: /Project Configuration/ })).toHaveTextContent("100% done"));
    for (const p of [/System Engineering/, /Software Design/, /Validation/])
      expect(within(bar).getByRole("tab", { name: p })).toHaveTextContent("0% done");
    const ov = screen.getByTestId("phase-overview");
    expect(within(ov).queryAllByRole("img", { name: "In progress" })).toHaveLength(0);
    expect(within(ov).getByTestId("area-progress-specs")).toHaveTextContent("0%No specification added yet");
    expect(within(ov).queryByTestId("area-progress-board")).not.toBeInTheDocument();  // no Hardware board & HSIS area any more
    expect(within(ov).getByTestId("area-progress-sync")).toHaveTextContent(/^0%/);      // Sync is a stage of its own now: 0 % until something is analysed
  });

  it("Collect system specifications of a project being set up shows its steps, not the old Requirements input screen", async () => {
    kept = { name: "Truck BCM", step: 3, domain: "Body", ecuNo: 21, createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    const openArea = { ...project, tabAvailability: { ...project.tabAvailability, requirements: true } } as Project;
    render(<ProjectProvider initialProject={openArea}><Opener tab="specs" /><TabHost /></ProjectProvider>);
    // the area is open: its set-up steps show (Hardware board, Specifications), the old screen under them does not;
    // no viewer beside them (KARNEX, 2026-12-09: "only the specification … list and network details")
    const steps = await screen.findByRole("tablist", { name: "Set-up steps" });
    expect(within(steps).getByRole("tab", { name: /Hardware board/ })).toBeInTheDocument();
    expect(within(steps).getByRole("tab", { name: /Specifications/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Hide viewer|Show viewer/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/This opens when/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Requirements input" })).not.toBeInTheDocument();
    expect(screen.queryByText("Extraction preview")).not.toBeInTheDocument();
  });

  it("once the ECU is set, Project setup shows only name, domain and ECU; Change brings the ECU step back", async () => {
    kept = { name: "Truck BCM", step: 3, domain: "Body", ecuNo: 21, createdId: "p1", setup: { location: "D:\\ECU Projects" } };
    open("setup");
    const info = await screen.findByRole("region", { name: "Project summary" });
    expect(info).toHaveTextContent("Truck BCM");
    expect(info).toHaveTextContent("Body");
    expect(await within(info).findByText("BCM â€“ Body Control Module")).toBeInTheDocument();
    // no project-information cards (the engineer decided against them, 2026-12-07)
    const panel = screen.getByTestId("tabpanel");
    // (the Milestones section is the baselines' milestone list, 2026-12-08, not the old dates card)
    expect(within(panel).getByTestId("milestones")).toBeInTheDocument();
    for (const gone of ["Customer", "Contacts", "Commercial", "Compliance", "Documents", "Studio settings", "Project status", "Project code"])
      expect(within(panel).queryByText(gone)).not.toBeInTheDocument();
    expect(within(panel).queryByText(/fields filled/)).not.toBeInTheDocument();
    expect(within(panel).queryByText("Save setup")).not.toBeInTheDocument();
    // under the summary: only "Is the hardware board already fixed?"; the ECU step is kept out of sight
    expect(await screen.findByText("Is the hardware board already fixed?")).toBeVisible();
    expect(screen.queryByText("Which ECU?")).not.toBeInTheDocument();
    await userEvent.click(within(info).getByRole("button", { name: "Change" }));
    expect(await screen.findByText("Which ECU?")).toBeVisible();
  });

  it("a board saved in Project setup shows locked in Collect system specifications; Edit opens all its fields", async () => {
    kept = { name: "Truck BCM", step: 3, domain: "Body", ecuNo: 21, choice: "low", boardAnswer: "fixed", createdId: "p1",
      doneSteps: ["name", "domain", "ecu", "board"], setup: { location: "D:\\ECU Projects" } };
    const withSpecs = { ...project, tabAvailability: { ...project.tabAvailability, requirements: true } } as Project;
    render(<ProjectProvider initialProject={withSpecs}><Opener tab="specs" /><TabHost /></ProjectProvider>);
    await userEvent.click(await within(await screen.findByRole("tablist", { name: "Set-up steps" })).findByRole("tab", { name: "Hardware board" }));
    const saved = await screen.findByRole("region", { name: "Saved hardware board" });
    expect(saved).toHaveTextContent("Yes, the board is fixed");
    expect(saved).toHaveTextContent(board.name);
    expect(screen.queryByText("Is the hardware board already fixed?")).not.toBeInTheDocument();
    await userEvent.click(within(saved).getByRole("button", { name: "Edit" }));
    expect(await screen.findByText("Is the hardware board already fixed?")).toBeVisible();
    expect(screen.getByRole("radio", { name: /Yes, the board is fixed/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /No, decide from the system specification/ })).not.toBeChecked();
  });
});
