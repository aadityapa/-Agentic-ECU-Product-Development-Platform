import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, renderHook, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import App from "../../App";
import { ProjectProvider, useProject } from "../../state/projectStore";
import { authClient } from "../../api/authClient";
import { projectClient } from "../../api/projectClient";
import { ecuSelectClient } from "../../api/ecuSelectClient";
import { workspaceClient } from "../../api/workspaceClient";
import { documentClient } from "../../api/documentClient";
import { loadSetupMode } from "../Tabs/setupSteps";
import type { Project } from "../../types/project";
import type { WizardResult } from "../Wizard/SetupWizard";
import { board, ecu, workspaceOptions } from "./wizardFixtures";

// The engineer's new project "ABS" showed ECU TYPE "Not identified" although the ECU was picked in Project setup
// (2026-12-07): the project gets its ECU type on Create, so until then the title bar shows the set-up's ECU.

const project = {
  id: "p1", name: "Truck ABS", status: "draft", ecuType: null, createdAt: "", updatedAt: "2026-12-07T00:00:00Z",
  setup: { customer: null }, workflow: [], tabAvailability: { dashboard: true, settings: true }, history: [],
} as unknown as Project;
let draft: Record<string, unknown> | null;
let calls: string[];

beforeEach(() => {
  vi.restoreAllMocks();
  try { sessionStorage.clear(); } catch { /* none */ }
  calls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/wizard-draft")) {
      if (init?.method === "DELETE") { draft = null; return new Response(null, { status: 204 }); }
      if (init?.method === "PUT") { draft = JSON.parse(String(init.body)).draft; return new Response("{}", { status: 200 }); }
      return new Response(JSON.stringify({ draft }), { status: draft ? 200 : 404, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ detail: "Not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  });
  vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: { username: "asha", name: "Asha", role: "engineer" } });
  vi.spyOn(projectClient, "list").mockResolvedValue([{ id: "p1", name: "Truck ABS", status: "draft", ecuType: null, updatedAt: "2026-12-07T00:00:00Z" }]);
  vi.spyOn(projectClient, "open").mockResolvedValue(project);
  vi.spyOn(projectClient, "snapshot").mockRejectedValue(new Error("none"));
  vi.spyOn(ecuSelectClient, "catalog").mockResolvedValue([ecu(11, "ABS ECU", "Braking")]);
  vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board]);
  vi.spyOn(ecuSelectClient, "get").mockResolvedValue(null);
  vi.spyOn(workspaceClient, "options").mockResolvedValue(workspaceOptions);
  vi.spyOn(workspaceClient, "suggestDomain").mockResolvedValue({ name: "", suggestions: [], provider: "built-in" });
});
afterEach(() => { try { sessionStorage.clear(); } catch { /* none */ } });

const openProject = async () => {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
  await userEvent.click(await screen.findByRole("button", { name: /^Truck ABS/ }));
};

describe("title bar ECU type of a project being set up", () => {
  it("shows the ECU picked in the set-up", async () => {
    draft = { name: "Truck ABS", step: 3, domain: "Braking", ecuNo: 11, createdId: "p1", setup: { location: "D:\\P" } };
    await openProject();
    await vi.waitFor(() => expect(screen.getByTestId("project-ecu-type")).toHaveTextContent("ABS ECU"));
  });

  it("says Not identified while no ECU is picked anywhere", async () => {
    draft = { name: "Truck ABS", step: 2, domain: "Braking", createdId: "p1", setup: { location: "D:\\P" } };
    await openProject();
    expect(await screen.findByTestId("phasebar")).toBeInTheDocument();
    expect(screen.getByTestId("project-ecu-type")).toHaveTextContent("Not identified");
  });
});

describe("Create project ends the set-up", () => {
  it("drops the kept set-up, so the project opens as a set-up project afterwards", async () => {
    draft = { name: "VCU", step: 11, domain: "Powertrain", ecuNo: 21, createdId: "p1" };
    vi.spyOn(projectClient, "get").mockResolvedValue({ id: "p1", name: "VCU" } as never);
    vi.spyOn(ecuSelectClient, "confirm").mockResolvedValue({} as never);
    vi.spyOn(workspaceClient, "check").mockResolvedValue({ ok: true, projectDir: "D:\\P\\VCU", exists: false, message: "" });
    vi.spyOn(workspaceClient, "create").mockResolvedValue({ projectId: "p1", dbcFiles: [] } as never);
    vi.spyOn(documentClient, "upload").mockResolvedValue([]);
    const wrap = ({ children }: { children: ReactNode }) => <ProjectProvider>{children}</ProjectProvider>;
    const { result: store } = renderHook(() => useProject(), { wrapper: wrap });
    const r = { name: "VCU", ecuNo: 21, requirement: {} as never, variantId: "low", hardware: { networkNodes: [] } as never,
      custom: null, setup: { location: "D:\\P" } as never, dbc: [], docs: [], projectId: "p1" } as WizardResult;
    await act(async () => { await store.current.createConfigured(r); });
    await vi.waitFor(() => expect(calls).toContain("DELETE /api/projects/p1/wizard-draft"));
    vi.mocked(ecuSelectClient.get).mockResolvedValue({ ecuNo: 21 } as never);
    expect((await loadSetupMode("p1")).kind).toBe("edit");
  });
});
