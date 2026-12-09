import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { SetupWizard } from "../Wizard/SetupWizard";
import { fileId, keepServerFiles, serverFiles } from "../Wizard/wizardDraft";
import { ecuSelectClient } from "../../api/ecuSelectClient";
import { workspaceClient } from "../../api/workspaceClient";
import { baselinesClient, type BaselineState } from "../../api/baselinesClient";
import { documentClient } from "../../api/documentClient";
import { sysStagesClient } from "../../api/sysStagesClient";
import { board, ecu, matchResult, req, workspaceOptions } from "./wizardFixtures";

// KARNEX, 2026-12-09 (BYD_VCU): a project being set up kept its specification files only in the browser that added
// them, so another PC or browser showed "Every file is obsolete" on Analysis and nothing on Sync. The files are now
// kept with the project on the server too, and read back from there (or from the documents the project imported).

type Row = { id: string; name: string; size: number; lastModified: number; type?: string; channel?: string };
const reply = (status: number, body?: unknown, blob?: Blob) => ({
  ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => blob ?? new Blob([]), text: async () => JSON.stringify(body ?? ""),
});
// the server's side of /wizard-files (and the project's imported documents)
function server(docs: { id: string; filename: string; sizeBytes: number; body: string }[] = []) {
  const blobs = new Map<string, Blob>();
  let manifest: Record<string, Row[]> | null = null;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const m = /\/api\/projects\/p1\/wizard-files(?:\/blob\/([a-z0-9]+))?$/.exec(url);
    if (m && m[1]) {
      if (init?.method === "PUT") { blobs.set(m[1], init.body as Blob); return reply(200, { kept: true }); }
      return blobs.has(m[1]) ? reply(200, undefined, blobs.get(m[1])) : reply(404);
    }
    if (m) {
      if (init?.method === "PUT") {
        const next = JSON.parse(String(init.body)).manifest as Record<string, Row[]>;
        if (Object.values(next).flat().some((r) => !blobs.has(r.id))) return reply(409);
        manifest = next;
        return reply(200, { kept: true });
      }
      return reply(200, { manifest, have: [...blobs.keys()] });
    }
    if (url.endsWith("/api/projects/p1/documents")) return reply(200, docs.map(({ body: _b, ...d }) => d));
    const o = /\/api\/projects\/p1\/documents\/([^/]+)\/original$/.exec(url);
    if (o) { const d = docs.find((x) => x.id === o[1]); return d ? reply(200, undefined, new Blob([d.body])) : reply(404); }
    return reply(404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, blobs, manifest: () => manifest };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(ecuSelectClient, "catalog").mockResolvedValue([ecu(21, "BCM – Body Control Module", "Body")]);
  vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board]);
  vi.spyOn(ecuSelectClient, "functionIo").mockImplementation(async (_no, fn) => ({ function: fn, inputs: [], outputs: [], provider: "built-in" }));
  vi.spyOn(ecuSelectClient, "suggestFunctions").mockResolvedValue({ ecuNo: 21, functions: [], provider: "built-in", model: null });
  vi.spyOn(ecuSelectClient, "match").mockImplementation(async (_no, r) => matchResult(ecu(21, "BCM – Body Control Module", "Body"), r!));
  vi.spyOn(workspaceClient, "options").mockResolvedValue(workspaceOptions);
  vi.spyOn(documentClient, "list").mockResolvedValue([]);
  vi.spyOn(sysStagesClient, "get").mockRejectedValue(new Error("none"));
  vi.spyOn(sysStagesClient, "save").mockResolvedValue(undefined as never);
  vi.spyOn(baselinesClient, "get").mockResolvedValue({ baselines: [], milestones: [], draftChangedSinceLatest: null } as unknown as BaselineState);
});
afterEach(() => { vi.unstubAllGlobals(); });

const spec = new File(["spec"], "VCU_Spec.txt", { type: "text/plain", lastModified: 1765000000000 });
const dbc = new File(["BU_: VCU"], "PT_CAN.dbc", { lastModified: 1765000000001 });

describe("the set-up's files on the server", () => {
  it("keeps each file once and builds it again with its name, size, date and bus", async () => {
    const srv = server();
    expect(await keepServerFiles("p1", { reqDocs: [spec], dbc: [{ file: dbc, channel: "CAN0" }] })).toBe(true);
    expect(srv.manifest()?.reqDocs).toEqual([{ id: fileId(spec), name: "VCU_Spec.txt", size: 4, lastModified: 1765000000000, type: "text/plain" }]);
    expect(srv.manifest()?.dbc?.[0]).toMatchObject({ name: "PT_CAN.dbc", channel: "CAN0" });
    // again with the same files: nothing is sent twice
    srv.fetchMock.mockClear();
    expect(await keepServerFiles("p1", { reqDocs: [spec], dbc: [{ file: dbc, channel: "CAN0" }] })).toBe(true);
    expect(srv.fetchMock.mock.calls.filter(([u, i]) => /\/blob\//.test(u) && i?.method === "PUT")).toHaveLength(0);
    const back = await serverFiles("p1");
    const f = back?.reqDocs?.[0] as File;
    expect([f.name, f.size, f.lastModified]).toEqual(["VCU_Spec.txt", 4, 1765000000000]);
    expect(back?.dbc?.[0]).toMatchObject({ channel: "CAN0" });
  });

  it("another browser opening the set-up gets its specification files back, still analysed", async () => {
    const srv = server();
    await keepServerFiles("p1", { reqDocs: [spec] });
    srv.fetchMock.mockClear();
    const draft = { step: 4, name: "BYD_VCU", domain: "Body", ecuNo: 21, req: req(), createdId: "p1", boardV: 2,
      doneSteps: ["name", "domain", "ecu", "board", "reqs"], stageKeys: { analysed: "VCU_Spec.txt|4|1765000000000" },
      runs: [{ name: "VCU_Spec.txt", key: "VCU_Spec.txt|4|1765000000000", state: "done", sent: 1, found: "12 requirements" }] };
    render(<SetupWizard resume={{ projectId: "p1", name: "BYD_VCU", draft }} onKeep={vi.fn().mockResolvedValue("p1")}
      onFinish={vi.fn()} onCancel={vi.fn()} inline={{ step: "reqs", onStep: vi.fn(), area: "specs" }} />);
    const list = await screen.findByRole("list", { name: "Specification files" });
    expect(within(list).getByText("VCU_Spec.txt")).toBeInTheDocument();
    expect(within(list).getByText("Analysed")).toBeInTheDocument();
  });

  it("with no copy on the server, the documents the project imported give the analysed files back", async () => {
    server([{ id: "d1", filename: "VCU_Spec.txt", sizeBytes: 4, body: "spec" }, { id: "d2", filename: "Other.pdf", sizeBytes: 9, body: "not asked" }]);
    const draft = { step: 4, name: "BYD_VCU", domain: "Body", ecuNo: 21, req: req(), createdId: "p1", boardV: 2,
      doneSteps: ["name", "domain", "ecu", "board", "reqs"], stageKeys: { analysed: "VCU_Spec.txt|4|1765000000000" },
      runs: [{ name: "VCU_Spec.txt", key: "VCU_Spec.txt|4|1765000000000", state: "done", sent: 1, found: "12 requirements" }] };
    render(<SetupWizard resume={{ projectId: "p1", name: "BYD_VCU", draft }} onKeep={vi.fn().mockResolvedValue("p1")}
      onFinish={vi.fn()} onCancel={vi.fn()} inline={{ step: "reqs", onStep: vi.fn(), area: "specs" }} />);
    const list = await screen.findByRole("list", { name: "Specification files" });
    expect(within(list).getByText("VCU_Spec.txt")).toBeInTheDocument();
    expect(within(list).getByText("Analysed")).toBeInTheDocument();
    expect(within(list).queryByText("Other.pdf")).not.toBeInTheDocument();
    // and they are kept on the server from then on
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/wizard-files\/blob\//), expect.objectContaining({ method: "PUT" })), { timeout: 3000 });
  });
});
