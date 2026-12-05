import { renderHook, act } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectProvider, useProject } from "../../state/projectStore";
import { projectClient } from "../../api/projectClient";
import { ecuSelectClient } from "../../api/ecuSelectClient";
import { documentClient } from "../../api/documentClient";
import { workspaceClient, type ProjectWorkspace } from "../../api/workspaceClient";
import type { WizardResult } from "../Wizard/SetupWizard";

const net = (name: string) => ({ kind: "dbc", name, channel: "CAN0", node: "", nodes: [], path: "", kstackPath: "", network: "", messages: 0, signals: 0, sha256: "", bytes: 0, services: 0, bitrate: "" });
let files: ReturnType<typeof net>[];
const ws = () => ({ projectId: "p1", dbcFiles: [...files] }) as unknown as ProjectWorkspace;

beforeEach(() => {
  vi.restoreAllMocks();
  files = [net("Body_CAN.dbc"), net("Old_CAN.dbc"), net("VCU Spec.ldf")];
  vi.spyOn(projectClient, "get").mockResolvedValue({ id: "p1", name: "VCU" } as never);
  vi.spyOn(projectClient, "create").mockResolvedValue({ id: "p1", name: "VCU" } as never);
  vi.spyOn(ecuSelectClient, "confirm").mockResolvedValue({} as never);
  vi.spyOn(workspaceClient, "check").mockResolvedValue({ ok: true, projectDir: "D:\\P\\VCU", exists: true, message: "" });
  vi.spyOn(workspaceClient, "create").mockImplementation(async () => ws());
  vi.spyOn(workspaceClient, "addDbc").mockImplementation(async (_p, f) => { files = [...files.filter((x) => x.name !== f.name), net(f.name)]; return ws(); });
  vi.spyOn(workspaceClient, "removeDbc").mockImplementation(async (_p, name) => { files = files.filter((x) => x.name !== name); return ws(); });
  vi.spyOn(documentClient, "upload").mockResolvedValue([]);
});

const wrap = ({ children }: { children: ReactNode }) => <ProjectProvider>{children}</ProjectProvider>;
const result = (over: Partial<WizardResult>): WizardResult => ({
  name: "VCU", ecuNo: 21, requirement: {} as never, variantId: "low", hardware: { networkNodes: [] } as never, custom: null,
  setup: { location: "D:\\P" } as never, dbc: [{ file: new File(["BU_:"], "Body_CAN.dbc"), channel: "CAN0" }], docs: [], ...over,
});

describe("updating a created project from the wizard", () => {
  it("takes out of the project the network files taken out in the wizard, and keeps the rest", async () => {
    const { result: store } = renderHook(() => useProject(), { wrapper: wrap });
    let out: Awaited<ReturnType<typeof store.current.createConfigured>> | undefined;
    await act(async () => { out = await store.current.createConfigured(result({ projectId: "p1", keepFiles: ["Body_CAN.dbc", "VCU Spec.ldf"] })); });
    expect(workspaceClient.removeDbc).toHaveBeenCalledTimes(1);
    expect(workspaceClient.removeDbc).toHaveBeenCalledWith("p1", "Old_CAN.dbc");
    expect(out?.workspace?.dbcFiles.map((d) => d.name)).toEqual(["VCU Spec.ldf", "Body_CAN.dbc"]);
  });

  it("takes nothing out when the wizard does not say which files to keep (a new project, or editing the hardware)", async () => {
    const { result: store } = renderHook(() => useProject(), { wrapper: wrap });
    await act(async () => { await store.current.createConfigured(result({ projectId: "p1" })); });
    await act(async () => { await store.current.createConfigured(result({ keepFiles: ["Body_CAN.dbc"] })); });   // no project yet
    expect(workspaceClient.removeDbc).not.toHaveBeenCalled();
  });
});
