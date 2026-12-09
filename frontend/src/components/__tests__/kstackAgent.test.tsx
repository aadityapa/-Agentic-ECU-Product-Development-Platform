import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KStackAgent, buildInKStack, diagnosticOps, licensedModules, type SwcPlan, keepToSwcSchema, networkSignalOps, relocateKpa, samePath, type KStackPlace } from "../../api/kstackAgent";
import type { ProjectWorkspace } from "../../api/workspaceClient";
import { KStackAgentPanel } from "../Wizard/KStackAgentPanel";

const ws = {
  projectId: "p1", projectName: "VCU", device: { vendor: "Infineon", family: "AURIX", part: "TC4D7XP", package: "" }, modules: ["Mcu", "Can", "CanIf"],
  dbcFiles: [
    { kind: "dbc", name: "Body.dbc", channel: "CAN0", network: "Body", node: "VCU", path: "", kstackPath: "", nodes: [], messages: 0, signals: 0, sha256: "", bytes: 0, services: 0, bitrate: "" },
    { kind: "cdd", name: "VCU.kdd", channel: "CAN0", network: "", node: "VCU", path: "", kstackPath: "", nodes: [], messages: 0, signals: 0, sha256: "", bytes: 0, services: 0, bitrate: "" },
  ],
} as unknown as ProjectWorkspace;

let plan: { modules: string[]; operations: object[]; truncated: boolean; linNad: string } = { modules: [], operations: [], truncated: false, linNad: "" };
let expected: { networks: object[] } = { networks: [] };
const hwAsked: Record<string, { path: string; params: Record<string, string> | null }[]>[] = [];
let hwAnswer: (snap: Record<string, { path: string; params: Record<string, string> | null }[]>) => object = () => ({ checked: 0, need: [], findings: [] });
type Call = { url: string; method: string; body?: any; auth?: string; space?: string };
const calls: Call[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Sync from K-Stack on AI Studio's server: off before a push unless a test turns it on. */
let syncState: Record<string, unknown> = { baseline: null, keep: {}, settings: { beforePush: false, onOpen: false, autoAdopt: false }, history: [], last: null };
/** What AI Studio's own server answers in a test (the K-Stack place, the flag); undefined = the default answers. */
let studio: ((url: string, init: RequestInit) => Response | undefined) | null = null;
function fakeFetch(agent: (c: Call) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit & { targetAddressSpace?: string } = {}) => {
    const own = url.startsWith("/api/") ? studio?.(url, init) : undefined;
    if (own) return own;
    if (url.includes("/kstack-sync")) return json(syncState);                                       // Sync from K-Stack's baseline on AI Studio
    if (url.endsWith("/agent-ops")) return json(plan);
    if (url.endsWith("/agent-expect")) return json(expected);
    if (url.endsWith("/verify-hardware")) {                                                                // AI Studio's check of the hardware modules
      const body = JSON.parse(String(init.body ?? "{}"));
      hwAsked.push(body.snapshot);
      return json(hwAnswer(body.snapshot));
    }                                             // what the requirement files state                                                    // the pin and peripheral setup from AI Studio
    if (url.startsWith("/api/projects/")) return new Response(new Uint8Array([66, 79]), { status: 200 });   // the file from AI Studio
    const c: Call = { url: url.replace("http://127.0.0.1:5085", ""), method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init.headers as Record<string, string>)?.Authorization, space: init.targetAddressSpace };
    calls.push(c);
    return agent(c);
  }));
}

beforeEach(() => { plan = { modules: [], operations: [], truncated: false, linNad: "" }; calls.length = 0; studio = null; syncState = { baseline: null, keep: {}, settings: { beforePush: false, onOpen: false, autoAdopt: false }, history: [], last: null }; expected = { networks: [] }; hwAsked.length = 0;
  hwAnswer = () => ({ checked: 0, need: [], findings: [] }); window.localStorage.clear(); vi.unstubAllGlobals(); });

// ---- K-Stack in the project's own folder (not in Documents\KStack Projects) ----
const DOCS = "C:\\Users\\N\\Documents\\KStack Projects\\VCU";
const HERE = "D:\\00_AI_Studio\\Project\\VCU\\Proj";
/** The project file as K-Stack writes it for a new project in its own folder. */
const freshKpa = () => ({
  Name: "VCU", Variant: "PostBuild", Target: "TC4D7", SchemaVersion: "AUTOSAR_00046", Description: "Created from Karnex AI Studio",
  GenFolder: `${DOCS}\\gen`, WorkspacePath: DOCS, InputFolder: `${DOCS}\\Input`, ConfigFolder: `${DOCS}\\Config`,
  EcuNodeName: "VCU", DeviceVendor: "Infineon", DeviceFamily: "AURIX TC4x", DevicePartNumber: "TC4D7", DevicePackage: "BGA292",
  NetworkChannels: {}, InputFiles: [], ModuleRefs: [{ ShortName: "Mcu", File: "Config/Mcu.xml" }, { ShortName: "Can", File: "Config/Can.xml" }],
  Modules: [], Composition: { Name: "VCU_Composition", Components: [] },
});
const docsProject = { id: "VCU", name: "VCU", part: "TC4D7", package: "BGA292", modules: ["Mcu", "Can", "CanIf"], networks: [], workspace: DOCS, file: `${DOCS}\\VCU.kpa`, genFolder: `${DOCS}\\gen` };
function placeHere() {
  const written: string[] = [], settled: boolean[] = [];
  const place: KStackPlace = {
    kpa: `${HERE}\\02_KStack\\Proj.kpa`, workspace: `${HERE}\\02_KStack`, input: `${HERE}\\02_KStack\\Input`, config: `${HERE}\\02_KStack\\Config`,
    gen: `${HERE}\\03_Workspace\\Proj\\src\\bsw`,
    write: async (text) => { written.push(text); }, settled: async (ok) => { settled.push(ok); },
  };
  return { place, written, settled };
}
/** K-Stack's agent for the move into the project folder: it opens the file where the page wrote it and adds the modules there. */
function agentThatMoves(o: { open?: () => Response; modules?: () => Response } = {}) {
  let mods: string[] = [];
  const here = () => ({ ...docsProject, id: "VCU_2", modules: mods, workspace: `${HERE}\\02_KStack`, file: `${HERE}\\02_KStack\\Proj.kpa`, genFolder: `${HERE}\\03_Workspace\\Proj\\src\\bsw` });
  return (c: Call): Response => {
    if (c.url === "/api/projects" && c.method === "POST") return json({ project: docsProject, log: [] }, 201);
    if (c.url === "/api/projects/VCU/download") return json(freshKpa());
    if (c.url === "/api/projects/open") return o.open ? o.open() : json(here());
    if (c.url === "/api/projects/VCU_2/modules") { if (o.modules) return o.modules(); mods = c.body.add; return json({ log: [], modules: mods }); }
    if (c.url === "/api/projects/VCU_2" && c.method === "GET") return json(here());
    if (c.method === "DELETE") return json({ message: "ok" });
    if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
    if (c.url.endsWith("/generate")) return json({ success: true, output: "x", modules: [], log: [] });
    return json({ log: [] });
  };
}

describe("K-Stack on this PC", () => {
  it("says so when K-Stack does not answer, and never throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await new KStackAgent().detect()).toBeNull();
  });

  it("pairs once with the code the PC shows, and keeps the token", async () => {
    let polls = 0;
    fakeFetch((c) => c.url === "/api/pair" ? json({ pairingId: "x1", code: "482913" })
      : json(++polls < 2 ? { status: "pending" } : { status: "approved", token: "tok-1" }));
    const k = new KStackAgent();
    const shown: string[] = [];
    await k.pair((code) => shown.push(code), 0);
    expect(shown).toEqual(["482913"]);
    expect(window.localStorage.getItem("kstack.agent.token")).toBe("tok-1");
    expect(calls.every((c) => c.space === "loopback")).toBe(true);        // the browser's local-network rule
    expect(new KStackAgent().token).toBe("tok-1");
  });

  it("creates the project, adds every network with its database and node, the diagnostics, then validates and generates", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: ["Mcu", "Can", "CanIf"], networks: [], workspace: "C:\\\\K\\\\VCU", file: "C:\\\\K\\\\VCU\\\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.endsWith("/networks")) return json({ log: ["14 Rx + 16 Tx PDUs"] });
      if (c.url.endsWith("/diagnostics")) return json({ log: [] });
      if (c.url.endsWith("/validate")) return json({ errors: 1, warnings: 3, infos: 0, findings: [{ severity: "Error", module: "LinTp", path: "LinTp/X", field: "RxNodeAddress", rule: "", message: "is mandatory but not set" }] });
      return json({ success: false, output: "C:\\\\K\\\\VCU\\\\gen", modules: [{ module: "Can", success: true, errors: 0, message: "", files: [] }, { module: "LinTp", success: false, errors: 1, message: "", files: [] }], log: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined);
    calls.splice(0, calls.length, ...calls.filter((c) => c.url !== "/api/license"));   // the licence check comes first
    expect(calls.map((c) => `${c.method} ${c.url}`).filter((c) => !c.includes("/tree") && !c.includes("/candidates") && !c.includes("/container"))).toEqual(["POST /api/projects",
      "GET /api/hello", "POST /api/projects/k9/networks", "POST /api/projects/k9/diagnostics", "POST /api/projects/k9/validate", "POST /api/projects/k9/generate"]);
    expect(calls[0].body).toMatchObject({ name: "VCU", part: "TC4D7XP", modules: ["Mcu", "Can", "CanIf"], ecuNode: "VCU" });
    expect(calls.find((c) => c.url.endsWith("/networks"))!.body).toMatchObject({ name: "Body", channel: "CAN0", node: "VCU", database: { fileName: "Body.dbc", contentBase64: btoa("BO") } });
    expect(calls.every((c) => c.auth === "Bearer tok-1")).toBe(true);
    expect(run.steps.map((s) => [s.name, s.ok])).toEqual([["Project", true], ["Pins and peripherals", true], ["Network CAN0", true], ["Diagnostics", true], ["Classic CAN", true], ["Verify", true], ["Validate", false], ["Baseline", true], ["Generate", false]]);
    expect(run.steps[8].detail).toContain("1 module(s) generated, 1 not: LinTp");
    expect(window.localStorage.getItem("kstack.agent.project.p1")).toBe("k9");      // the same K-Stack project next time
  });

  it("moves a project file K-Stack made in its own folder to another place", () => {
    const to = { workspace: `${HERE}\\02_KStack`, input: `${HERE}\\02_KStack\\Input`, config: `${HERE}\\02_KStack\\Config`, gen: `${HERE}\\03_Workspace\\Proj\\src\\bsw` };
    const kpa = { ...freshKpa(), InputFiles: [{ Path: `${DOCS.toUpperCase()}\\Input\\Body.dbc`, Kind: "Comm" }], Extra: { Deep: [`${DOCS}/notes.txt`, `${DOCS}Other\\x`] } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = relocateKpa(kpa, `${DOCS}\\`, to) as any;
    expect([out.WorkspacePath, out.InputFolder, out.ConfigFolder, out.GenFolder]).toEqual([to.workspace, to.input, to.config, to.gen]);
    expect(out.InputFiles[0].Path).toBe(`${to.workspace}\\Input\\Body.dbc`);                 // any path into the old folder, however it is spelled
    expect(out.Extra.Deep).toEqual([`${to.workspace}/notes.txt`, `${DOCS}Other\\x`]);         // another folder that only starts alike stays
    expect(out.ModuleRefs).toEqual([]);                                                      // their files are not handed out: K-Stack adds the modules again
    expect([out.Name, out.DevicePartNumber, out.DevicePackage, out.Composition.Name]).toEqual(["VCU", "TC4D7", "BGA292", "VCU_Composition"]);
    expect(kpa.WorkspacePath).toBe(DOCS);                                                    // the original is not changed
    expect(samePath("D:/A/b\\", "d:\\a\\B")).toBe(true);
    expect(samePath("", "")).toBe(false);
  });

  it("creates the K-Stack project in the project's own folder: K-Stack opens the file there and adds the modules", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const { place, written, settled } = placeHere();
    fakeFetch(agentThatMoves());
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, true, undefined, place);
    calls.splice(0, calls.length, ...calls.filter((c) => c.url !== "/api/license"));   // the licence check comes first
    const seq = calls.map((c) => `${c.method} ${c.url}`);
    expect(seq.slice(0, 6)).toEqual(["POST /api/projects", "GET /api/projects/VCU/download", "POST /api/projects/open", "POST /api/projects/VCU_2/modules",
      "GET /api/projects/VCU_2", "DELETE /api/projects/VCU?deleteFiles=true"]);          // the copy in K-Stack's own folder was only the way there
    const file = JSON.parse(written[0]);
    expect(file).toMatchObject({ Name: "VCU", WorkspacePath: place.workspace, InputFolder: place.input, ConfigFolder: place.config, GenFolder: place.gen, ModuleRefs: [], DevicePackage: "BGA292" });
    expect(calls[2].body).toEqual({ path: place.kpa });
    expect(calls[3].body).toEqual({ add: ["Mcu", "Can", "CanIf"] });
    expect(settled).toEqual([true]);
    expect(run.project).toMatchObject({ id: "VCU_2", workspace: place.workspace });
    expect(window.localStorage.getItem("kstack.agent.project.p1")).toBe("VCU_2");
    expect(run.steps[0]).toMatchObject({ name: "Project", ok: true });
    expect(run.steps[0].detail).toContain(`in ${place.workspace}. Generated code goes to ${place.gen}.`);
    // everything after it happens in that project
    expect(seq.filter((x) => x.includes("/networks") || x.includes("/generate"))).toEqual(["POST /api/projects/VCU_2/networks", "POST /api/projects/VCU_2/generate"]);

    // the next time it is found there and used as it is
    calls.length = 0;
    const again = await buildInKStack(new KStackAgent(), ws, () => undefined, true, undefined, place);
    expect(calls.some((c) => c.url === "/api/projects" && c.method === "POST")).toBe(false);
    expect(again.steps[0].detail).toBe(`Using VCU in ${place.workspace}.`);
  });

  it("asks K-Stack for the project folder when creating; an agent that makes the project right there needs no move", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const { place, written, settled } = placeHere();
    const move = agentThatMoves();
    fakeFetch((c) => c.url === "/api/projects" && c.method === "POST"
      ? json({ project: { ...docsProject, id: "VCU", workspace: c.body.workspace, genFolder: c.body.genFolder, file: `${c.body.workspace}\\VCU.kpa` } }, 201) : move(c));
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false, undefined, place);
    expect(calls.find((c) => c.url === "/api/projects" && c.method === "POST")!.body).toMatchObject({ name: "VCU", workspace: place.workspace, genFolder: place.gen });
    expect(run.project).toMatchObject({ id: "VCU", workspace: place.workspace });
    expect(written).toEqual([]);
    expect(settled).toEqual([true]);
    expect(calls.some((c) => c.url === "/api/projects/open" || c.method === "DELETE" && c.url.includes("deleteFiles"))).toBe(false);
    expect(run.steps[0].detail).toContain(`in ${place.workspace}. Generated code goes to ${place.gen}.`);
  });

  it("leaves an earlier K-Stack project in K-Stack's own folder alone and makes the new one in the project folder", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    window.localStorage.setItem("kstack.agent.project.p1", "Old");
    const { place } = placeHere();
    const move = agentThatMoves();
    fakeFetch((c) => c.url === "/api/projects/Old" ? json({ ...docsProject, id: "Old", workspace: "C:\\Users\\N\\Documents\\KStack Projects\\Old" }) : move(c));
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false, undefined, place);
    expect(run.project?.id).toBe("VCU_2");
    expect(run.steps[0].detail).toContain("The earlier K-Stack project in C:\\Users\\N\\Documents\\KStack Projects\\Old was left as it is.");
    expect(calls.some((c) => c.method === "DELETE" && c.url.includes("/Old"))).toBe(false);
  });

  it("stops when the path K-Stack was given does not lead to the folder the page wrote into", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const { place, settled } = placeHere();
    fakeFetch(agentThatMoves({ open: () => json({ error: `No project file at ${place.kpa}.` }, 400) }));
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, true, undefined, place);
    expect(run.project).toBeNull();
    expect(run.steps).toHaveLength(1);
    expect(run.steps[0]).toMatchObject({ name: "Project", ok: false });
    expect(run.steps[0].detail).toContain(`K-Stack did not find the project file at ${place.kpa}.`);
    expect(settled).toEqual([false]);
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/projects/VCU?deleteFiles=true")).toBe(true);   // nothing is left in K-Stack's own folder
    expect(calls.some((c) => c.url.includes("/networks"))).toBe(false);
    expect(window.localStorage.getItem("kstack.agent.project.p1")).toBeNull();
  });

  it("falls back to K-Stack's own folder, and says so, when K-Stack cannot take the project in the project folder", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const { place, settled } = placeHere();
    fakeFetch(agentThatMoves({ modules: () => json({ error: "Unknown module 'Flux'." }, 400) }));
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false, undefined, place);
    expect(run.project?.id).toBe("VCU");                                       // the one in Documents\KStack Projects is used
    expect(run.steps[0]).toMatchObject({ name: "Project", ok: false });
    expect(run.steps[0].detail).toContain(`in ${DOCS}, K-Stack's own projects folder: it could not be put into ${place.workspace} (Unknown module 'Flux')`);
    expect(settled).toEqual([false]);
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/projects/VCU_2")).toBe(true);       // off K-Stack's list, no file deleted
    expect(calls.some((c) => c.method === "DELETE" && c.url.includes("deleteFiles"))).toBe(false);
    expect(calls.some((c) => c.url === "/api/projects/VCU/networks")).toBe(true);
  });

  it("sets CAN FD back to classic CAN when the set-up has no FD channel (K-Stack turns FD on from the chip's ability)", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    const fakeAgent = (c: Call) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: ["Can"], networks: [], workspace: "W", file: "", genFolder: "" } }, 201);
      if (c.url.includes("/tree?path=Can&")) return json({ path: "Can", shortName: "Can", type: "module", children: [{ path: "Can/CanConfigSet", shortName: "CanConfigSet", type: "CanConfigSet", children: [
        { path: "Can/CanConfigSet/CanController_0", shortName: "CanController_0", type: "CanController", children: [] },
        { path: "Can/CanConfigSet/Hoh_Tx0", shortName: "Hoh_Tx0", type: "CanHardwareObject", children: [] },
        { path: "Can/CanConfigSet/Hoh_Rx0", shortName: "Hoh_Rx0", type: "CanHardwareObject", children: [] }] }] });
      if (c.url.includes("/container?path=")) return json({ parameters: c.url.includes("CanController_0")
        ? [{ name: "FDBaudRateSupported", value: "True" }, { name: "CanControllerBaudRate", value: "500" }]
        : c.url.includes("Hoh_Tx0") ? [{ name: "IsFD", value: true }, { name: "IsBRS", value: "true", readOnly: "follows IsFD" }] : [{ name: "IsFD", value: "False" }] });
      if (c.url.endsWith("/parameter")) return json({ ok: true });
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [] });
    };
    plan = { ...plan, canFd: [] } as typeof plan;
    fakeFetch(fakeAgent);
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    expect(calls.filter((c) => c.url.endsWith("/parameter")).map((c) => c.body)).toEqual([
      { path: "Can/CanConfigSet/CanController_0", name: "FDBaudRateSupported", value: false },
      { path: "Can/CanConfigSet/Hoh_Tx0", name: "IsFD", value: false }]);              // only what was on, and not what K-Stack locks
    expect(run.steps.find((s) => s.name === "Classic CAN")!.detail).toContain("2 CAN FD setting(s) K-Stack had switched on were set to classic CAN (FDBaudRateSupported, IsFD)");

    // a set-up that does have a CAN FD channel is left as K-Stack made it
    calls.length = 0; window.localStorage.removeItem("kstack.agent.project.p1");
    plan = { ...plan, canFd: ["CAN1"] } as typeof plan;
    const fd = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    expect(calls.some((c) => c.url.endsWith("/parameter"))).toBe(false);
    expect(fd.steps.find((s) => s.name === "Classic CAN")!.detail).toContain("the set-up has CAN1 as CAN FD");
  });

  it("reads every parameter back and compares it with the requirements: corrects what K-Stack takes, lists the rest", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    plan = { modules: ["Port"], operations: [{ op: "set", path: "Port/P1", name: "PortPinDirection", value: "PORT_PIN_OUT" }, { op: "set", path: "Port/P2", name: "Nope", value: "1" }], truncated: false, linNad: "" };
    expected = { networks: [{ kind: "can", channel: "CAN0", file: "Body.dbc", node: "VCU", fd: false, bitrate: 500000, notes: [], messages: [
      { id: 0x300, extended: false, name: "VCU_Clu1", dlc: 8, tx: true, cycleMs: 100, sendType: "Cyclic", signals: [{ name: "Spd", start: 0, size: 8, little: true, signed: false }, { name: "Gone", start: 8, size: 4, little: true, signed: false }] },
      { id: 0x400, extended: false, name: "CLU_Req", dlc: 8, tx: false, cycleMs: null, sendType: "", signals: [] },
      { id: 0x555, extended: false, name: "Missing", dlc: 8, tx: false, cycleMs: null, sendType: "", signals: [] }] }] };
    const node = (path: string, type: string, children: object[] = []) => ({ path, shortName: path.split("/").pop(), type, children });
    const values: Record<string, Record<string, string>> = {
      "Can/S/CanController_CAN0": { FDBaudRateSupported: "False" },
      "Can/S/CanController_CAN0/B": { CanControllerBaudRate: "250" },                                     // differs: corrected
      "CanIf/I/CanIfTxPduCfg_VCU_Clu1_0x300": { CanIfTxPduCanId: "0x300", CanIfTxPduCanIdType: "STANDARD_CAN", CanIfTxPduDataLength: "8" },
      "CanIf/I/CanIfRxPduCfg_CLU_Req_0x400": { CanIfRxPduCanId: "0x400", CanIfRxPduCanIdType: "STANDARD_CAN", CanIfRxPduDataLength: "4" },   // differs: K-Stack refuses
      "Com/C/ComSignal_CAN0_VCU_Clu1_Spd_0x300": { ComBitPosition: "0", ComBitSize: "8", ComSignalEndianness: "LITTLE_ENDIAN", ComSignalType: "uint8" },
      "Com/C/ComIPdu_CAN0_VCU_Clu1_0x300/T/ComTxModeTrue": { ComTxModeTimePeriod: "0.01" },               // differs: corrected
      "Port/P1": { PortPinDirection: "PORT_PIN_IN" },                                                     // sent as OUT, K-Stack has IN
    };
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.endsWith("/batch")) return json({ results: [{ index: 0, ok: true }, { index: 1, ok: false, message: "no parameter Nope" }] });
      if (c.url.includes("/tree?path=CanIf&")) return json(node("CanIf", "module", [node("CanIf/I/CanIfTxPduCfg_VCU_Clu1_0x300", "CanIfTxPduCfg"), node("CanIf/I/CanIfRxPduCfg_CLU_Req_0x400", "CanIfRxPduCfg")]));
      if (c.url.includes("/tree?path=Can&")) return json(node("Can", "module", [node("Can/S/CanController_CAN0", "CanController", [node("Can/S/CanController_CAN0/B", "CanControllerBaudrateConfig")])]));
      if (c.url.includes("/tree?path=Com&")) return json(node("Com", "module", [node("Com/C/ComSignal_CAN0_VCU_Clu1_Spd_0x300", "ComSignal"),
        node("Com/C/ComIPdu_CAN0_VCU_Clu1_0x300", "ComIPdu", [node("Com/C/ComIPdu_CAN0_VCU_Clu1_0x300/T/ComTxModeTrue", "ComTxModeTrue")])]));
      if (c.url.includes("/tree")) return json([]);
      if (c.url.includes("/container?path=")) {
        const path = decodeURIComponent(c.url.split("path=")[1]);
        return json({ parameters: Object.entries(values[path] ?? {}).map(([name, value]) => ({ name, value })) });
      }
      if (c.url.endsWith("/parameter")) {
        if (c.body.name === "CanIfRxPduDataLength") return json({ ok: false, message: "read-only here" });
        values[c.body.path][c.body.name] = String(c.body.value);
        return json({ ok: true });
      }
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [], success: true, output: "", modules: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    const f = run.verification!.findings.map((x) => `${x.severity} ${x.module} ${x.item} ${x.parameter} ${x.expected}<-${x.actual}`);
    expect(f).toEqual([
      "error CanIf CAN0 CLU_Req (0x400) CanIfRxPduDataLength 8<-4",                          // K-Stack refused the correction
      "error CanIf CAN0 Missing (0x555) receive PDU received by VCU, 8 bytes<-not configured",
      "error Com CAN0 VCU_Clu1.Gone signal bit 8, 4 bit<-not configured",
      "refused Port P2 Nope 1<-not set",                                                      // once, on its own
      "warning Port P1 PortPinDirection PORT_PIN_OUT<-PORT_PIN_IN",
      "fixed Can CAN0 (B) CanControllerBaudRate 500<-250",
      "fixed Com CAN0 VCU_Clu1 (0x300) ComTxModeTimePeriod 0.1<-0.01",
    ]);
    expect(values["Can/S/CanController_CAN0/B"].CanControllerBaudRate).toBe("500");
    expect(run.steps.find((s) => s.name === "Verify")).toMatchObject({ ok: false });
    expect(run.steps.find((s) => s.name === "Verify")!.detail).toContain("2 corrected, 3 could not be corrected, 1 to check; 1 value(s) K-Stack refused are listed on their own");
  });

  it("checks Port, Dio, Adc, IoHwAb and Mcu against the requirement: reads what the check needs, corrects in K-Stack, checks again", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    const node = (path: string, type: string, children: object[] = []) => ({ path, shortName: path.split("/").pop(), type, children });
    const values: Record<string, Record<string, string>> = {
      "IoHwAb/HW_SeatOccSw": { IoHwAbActiveLevel: "IOHWAB_ACTIVE_HIGH" },
      "Port/PortConfigSet/PortPin_P02_3": { PortPinDirection: "PORT_PIN_IN" },
      "Mcu/McuModuleConfiguration/McuClockSettingConfig_0": {},
      "Can/C/CanControllerBaudrateConfig_0": { CanControllerBaudRate: "500", CanControllerPropSeg: "7", CanControllerSeg1: "6", CanControllerSeg2: "4" },
    };
    hwAnswer = (snap) => {
      const seat = snap.IoHwAb?.find((c) => c.path === "IoHwAb/HW_SeatOccSw");
      const pin = snap.Port?.find((c) => c.path === "Port/PortConfigSet/PortPin_P02_3");
      if (!pin?.params) return { checked: 1, need: ["Port/PortConfigSet/PortPin_P02_3"], findings: [] };    // Port pins: only when asked
      const f: object[] = [{ severity: "error", module: "Mcu", item: "clock", parameter: "McuClockSettingConfig", expected: "a clock setting", actual: "none", note: "Set the clock up in K-Stack." }];
      if (seat?.params?.IoHwAbActiveLevel !== "IOHWAB_ACTIVE_LOW")
        f.push({ severity: "error", module: "IoHwAb", item: "HW_SeatOccSw", parameter: "IoHwAbActiveLevel", expected: "active low", actual: seat?.params?.IoHwAbActiveLevel,
          note: "HW_SeatOccSw: Digital, active low.", fix: { op: "set", path: "IoHwAb/HW_SeatOccSw", name: "IoHwAbActiveLevel", value: "IOHWAB_ACTIVE_LOW" } });
      const can = snap.Can?.find((c) => c.path === "Can/C/CanControllerBaudrateConfig_0");
      if (can?.params && can.params.CanControllerSeg1 !== "5")
        f.push({ severity: "error", module: "Can", item: "CanControllerBaudrateConfig_0", parameter: "CanControllerBaudRate", expected: "500 kbit/s exactly", actual: "prescaler 5.333",
          note: "Not exact at 48 MHz.", fix: { op: "set", path: "Can/C/CanControllerBaudrateConfig_0", name: "CanControllerSeg1", value: "5",
            also: { CanControllerPropSeg: "8", CanControllerSeg1: "5", CanControllerSeg2: "2" } } });
      if (pin.params.PortPinDirection !== "PORT_PIN_OUT")
        f.push({ severity: "error", module: "Port", item: "HW_Horn (pad P02.3)", parameter: "PortPinDirection", expected: "OUT", actual: pin.params.PortPinDirection,
          note: "HW_Horn is an output.", fix: { op: "set", path: "Port/PortConfigSet/PortPin_P02_3", name: "PortPinDirection", value: "PORT_PIN_OUT" } });
      return { checked: 9, need: [], findings: f };
    };
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.includes("/tree?path=IoHwAb&")) return json(node("IoHwAb", "module", [node("IoHwAb/HW_SeatOccSw", "IoHwAbDigitalInput")]));
      if (c.url.includes("/tree?path=Port&")) return json(node("Port", "module", [node("Port/PortConfigSet", "PortConfigSet", [node("Port/PortConfigSet/PortPin_P02_3", "PortPin")])]));
      if (c.url.includes("/tree?path=Mcu&")) return json(node("Mcu", "module", [node("Mcu/McuModuleConfiguration/McuClockSettingConfig_0", "McuClockSettingConfig")]));
      if (c.url.includes("/tree?path=Can&")) return json(node("Can", "module", [node("Can/C/CanControllerBaudrateConfig_0", "CanControllerBaudrateConfig")]));
      if (c.url.includes("/tree")) return json(404, 404);
      if (c.url.includes("/container?path=")) {
        const path = decodeURIComponent(c.url.split("path=")[1]);
        return json({ parameters: Object.entries(values[path] ?? {}).map(([name, value]) => ({ name, value })) });
      }
      if (c.url.endsWith("/parameter")) {
        if (c.body.path.startsWith("Port/")) return json({ ok: false, message: "PortPinDirection is fixed by the pad" });
        values[c.body.path][c.body.name] = String(c.body.value);
        return json({ ok: true });
      }
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [], success: true, output: "", modules: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    // the Port pin was read only when the check asked for it
    const pinIn = (i: number) => hwAsked[i].Port.find((c) => c.path === "Port/PortConfigSet/PortPin_P02_3")!.params;
    expect(pinIn(0)).toBeNull();
    expect(pinIn(1)).toEqual({ PortPinDirection: "PORT_PIN_IN" });
    expect(values["IoHwAb/HW_SeatOccSw"].IoHwAbActiveLevel).toBe("IOHWAB_ACTIVE_LOW");                  // corrected in K-Stack
    // the CAN timing: the segments set together, so the bit rate is exact at K-Stack's clock
    expect(values["Can/C/CanControllerBaudrateConfig_0"]).toMatchObject({ CanControllerPropSeg: "8", CanControllerSeg1: "5", CanControllerSeg2: "2" });
    const hw = run.verification!.findings.filter((f) => ["Port", "IoHwAb", "Mcu", "Can"].includes(f.module) && f.item !== "hardware modules")
      .map((f) => `${f.severity} ${f.module} ${f.parameter}`);
    expect(hw).toEqual(["error Mcu McuClockSettingConfig", "error Port PortPinDirection", "fixed Can CanControllerBaudRate", "fixed IoHwAb IoHwAbActiveLevel"]);
    expect(run.verification!.findings.find((f) => f.module === "Port")!.note).toContain("K-Stack did not take the correction: PortPinDirection: PortPinDirection is fixed by the pad");
  });

  it("adds one SWC per feature with its ports and runnables in its own stage, and reads them back from K-Stack", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const swcPlan = {
      components: [
        { Name: "FogLamp_SWC", Category: "ApplicationSwComponentType", Provides: [{ Name: "FogLampActive", Direction: 0, InterfaceName: "", InitValue: "0" }],
          Requires: [{ Name: "FogSwitch", Direction: 1, InterfaceName: "IoHwAb_DigitalInput", InitValue: "0" }],
          Runnables: [{ Symbol: "FogLamp_Init", EventText: "InitEvent" }, { Symbol: "FogLamp_MainFunction", EventText: "TimingEvent", MinimumStartInterval: "0.01 s" }], Pims: [] },
        { Name: "Mine_SWC", Provides: [], Requires: [], Runnables: [] },
      ],
      interfaces: [{ Name: "IoHwAb_DigitalInput", Kind: 1, IsService: true }],
      findings: [{ level: "warning", swc: "FogLamp_SWC", port: "WiperPwm", text: "not yet" }],
    };
    studio = (url) => (url.endsWith("/workspace/autoconfig") ? json(swcPlan) : undefined);
    const { place, written } = placeHere();
    const moves = agentThatMoves();
    // K-Stack already has the engineer's own Mine_SWC; after the move it reads what the page wrote last
    let reads = 0;
    const agent = (c: Call): Response => {
      if (c.url === "/api/projects/VCU_2/download") {
        const last = JSON.parse(written[written.length - 1]);
        if (reads++ === 0) last.Composition = { Name: "VCU_Composition", Components: [{ Name: "Mine_SWC", Provides: [], Requires: [], Runnables: [] }], Interfaces: [] };
        return json(last);
      }
      return moves(c);
    };
    fakeFetch(agent);
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, true, undefined, place);
    const stages = run.progress!.stages.map((s) => s.name);
    expect(stages.slice(stages.indexOf("Application SWCs") - 1, stages.indexOf("Application SWCs") + 2)).toEqual(["Classic CAN", "Application SWCs", "Verify"]);
    const swcStep = run.steps.find((s) => s.name === "Application SWCs")!;
    expect(swcStep.ok).toBe(true);
    expect(swcStep.detail).toContain("Added 1 SWC(s): FogLamp_SWC; 1 already in K-Stack.");
    expect(swcStep.detail).toContain("2 SWCs with 2 ports and 2 runnables");
    expect(swcStep.detail).toContain("1 port(s) not yet connected to IoHwAb: FogLamp_SWC / WiperPwm");
    const file = JSON.parse(written[1]);
    expect(file.Composition.Components.map((c: { Name: string }) => c.Name)).toEqual(["Mine_SWC", "FogLamp_SWC"]);
    expect(file.Composition.Interfaces.map((i: { Name: string }) => i.Name)).toEqual(["IoHwAb_DigitalInput"]);
    const seq = calls.map((c) => `${c.method} ${c.url}`);
    const at = seq.indexOf("DELETE /api/projects/VCU_2");
    expect(seq.slice(at - 1, at + 3)).toEqual(["GET /api/projects/VCU_2/download", "DELETE /api/projects/VCU_2", "POST /api/projects/open", "GET /api/projects/VCU_2/download"]);
    // the run goes on in the reopened project
    expect(seq.filter((x) => x.includes("/generate"))).toEqual(["POST /api/projects/VCU_2/generate"]);

    // the next run finds them all and writes nothing
    written.length = 0;
    written.push(JSON.stringify(file));
    calls.length = 0;
    const again = await buildInKStack(new KStackAgent(), ws, () => undefined, true, undefined, place);
    expect(written.length).toBe(1);
    expect(again.steps.find((s) => s.name === "Application SWCs")!.detail).toMatch(/^All 2 SWCs are in K-Stack with their 2 ports and 2 runnables/);
  });

  it("with an agent that has SWC calls: adds interfaces, SWCs, ports and runnables in one batch, connects them to IoHwAb and to each other", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const swcPlan = {
      components: [
        { Name: "FogLamp_SWC", Provides: [{ Name: "FogLampActive", Direction: 0, InterfaceName: "", InitValue: "0", TypeName: "uint16" }],
          Requires: [{ Name: "FogSwitch", Direction: 1, InterfaceName: "IoHwAb_DigitalInput", InitValue: "0", IoHwAb: "DI_uC_IP1", TypeName: "uint8" },
            { Name: "WiperPwm", Direction: 1, InterfaceName: "IoHwAb_PwmOutput", IoHwAb: "PWM_1" }],
          Runnables: [{ Symbol: "FogLamp_Init", EventText: "InitEvent" }, { Symbol: "FogLamp_MainFunction", EventText: "TimingEvent", MinimumStartInterval: "0.005 s" }] },
        { Name: "Window_SWC", Provides: [], Requires: [{ Name: "FogLampActive", Direction: 1, InterfaceName: "", InitValue: "0", TypeName: "uint16" }],
          Runnables: [{ Symbol: "Window_Init", EventText: "InitEvent" }] },
      ],
      interfaces: [], findings: [],
    };
    studio = (url) => (url.endsWith("/workspace/autoconfig") ? json(swcPlan) : undefined);
    const made: Record<string, { name: string; direction: string; interface: string; connectedTo: string[] }[]> = {};
    const runs: Record<string, string[]> = {};
    let batch: { op: string; [k: string]: unknown }[] = [];
    fakeFetch((c) => {
      if (c.url === "/api/hello") return json({ product: "KStack", version: "2.0.52", api: 1, paired: true, licensed: true, features: ["bsw", "swc"] });
      if (c.url === "/api/projects" && c.method === "POST") return json({ project: { ...docsProject, id: "k1" } }, 201);
      if (c.url === "/api/projects/k1/swc") return json({ components: [{ name: "IoHwAb", generated: true }], interfaces: [{ name: "IoHwAb_DigitalInput" }], connectors: [] });
      if (c.url === "/api/projects/k1/swc/components/IoHwAb")
        return json({ name: "IoHwAb", generated: true, ports: [{ name: "DI_uC_IP1", direction: "Provide", interface: "IoHwAb_DigitalInput" }], runnables: [] });
      const m = c.url.match(/^\/api\/projects\/k1\/swc\/components\/(\w+)$/);
      if (m) return made[m[1]] ? json({ name: m[1], ports: made[m[1]], runnables: (runs[m[1]] ?? []).map((symbol) => ({ symbol })) }) : json({ error: "No such component" }, 400);
      if (c.url === "/api/projects/k1/swc/batch") {
        batch = c.body.operations;
        for (const o of batch) {
          if (o.op === "component.add") { made[String(o.name)] = []; runs[String(o.name)] = []; }
          if (o.op === "port.add") made[String(o.swc)].push({ name: String(o.name), direction: String(o.direction), interface: String(o.interface), connectedTo: [] });
          if (o.op === "runnable.add") runs[String(o.swc)].push(String(o.name));
          if (o.op === "connect") { const [sw, port] = String(o.require).split("."); made[sw].find((p) => p.name === port)!.connectedTo.push(String(o.provide)); }
        }
        return json({ done: batch.length, results: batch.map((o, index) => ({ index, op: o.op, ok: true })) });
      }
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      if (c.url.endsWith("/generate")) return json({ success: true, output: "x", modules: [], log: [] });
      return json({ log: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined);
    expect(batch.map((o) => o.op)).toEqual(["interface.add", "component.add", "port.add", "port.add", "runnable.add", "runnable.add",
      "component.add", "port.add", "runnable.add", "connect", "connect"]);
    expect(batch[0]).toEqual({ op: "interface.add", name: "If_FogLampActive", kind: "SenderReceiver", element: "Value", elementType: "uint16", elementInit: "0" });
    expect(batch).toContainEqual({ op: "port.add", swc: "FogLamp_SWC", name: "FogSwitch", direction: "Require", interface: "IoHwAb_DigitalInput" });
    expect(batch).toContainEqual({ op: "runnable.add", swc: "FogLamp_SWC", name: "FogLamp_MainFunction", trigger: "TimingEvent", period: 5 });
    expect(batch).toContainEqual({ op: "connect", provide: "IoHwAb.DI_uC_IP1", require: "FogLamp_SWC.FogSwitch" });
    expect(batch).toContainEqual({ op: "connect", provide: "FogLamp_SWC.FogLampActive", require: "Window_SWC.FogLampActive" });
    expect(calls.some((c) => c.url.endsWith("/download") || c.url === "/api/projects/open")).toBe(false);     // no file rewrite
    const swcStep = run.steps.find((s) => s.name === "Application SWCs")!;
    expect(swcStep.ok).toBe(false);                                     // the PWM port has no IoHwAb interface in K-Stack yet
    expect(swcStep.detail).toContain("2 SWCs in K-Stack (2 added now) with 3 ports and 3 runnables; 2 of 3 require ports connected.");
    expect(swcStep.detail).toContain("Missing: FogLamp_SWC (port WiperPwm).");
    expect(swcStep.detail).toContain("K-Stack has no interface IoHwAb_PwmOutput");
  });

  it("with K-Stack's SWC knowledge (0207): reads the rules and the project first, keeps every edit to them, connects IoHwAb by its service ports and open ports from K-Stack's candidates, and checks the RTE", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const swcPlan = {
      components: [
        { Name: "FogLamp_SWC", Category: "ApplicationSwComponentType",
          Provides: [{ Name: "FogLampActive", Direction: 0, InterfaceName: "", InitValue: "0", TypeName: "uint16" }],
          Requires: [{ Name: "FogSwitch", Direction: 1, InterfaceName: "IoHwAb_DigitalInput", InitValue: "0", IoHwAb: "DI_uC_IP1", TypeName: "uint8" },
            { Name: "Ignition", Direction: 1, InterfaceName: "If_Ignition", InitValue: "0" },
            { Name: "Gear", Direction: 1, InterfaceName: "If_Gear", InitValue: "0" }],
          Runnables: [{ Symbol: "FogLamp_Init", EventText: "InitEvent" }, { Symbol: "FogLamp_MainFunction", EventText: "TimingEvent", MinimumStartInterval: "0.01 s" }] },
        { Name: "Window_SWC", Category: "NotACategory", Provides: [], Requires: [{ Name: "FogLampActive", Direction: 1, InterfaceName: "", InitValue: "0", TypeName: "float128" }],
          Runnables: [{ Symbol: "Window_MainFunction", EventText: "TimingEvent", MinimumStartInterval: "0.02 s" }] },
      ],
      interfaces: [], findings: [],
    };
    studio = (url) => (url.endsWith("/workspace/autoconfig") ? json(swcPlan) : undefined);
    const schema = {
      operations: [
        { op: "interface.add", fields: [{ name: "name", required: true }, { name: "kind", values: ["SenderReceiver", "ClientServer"] }, { name: "element" }, { name: "elementType", type: "type" }, { name: "elementInit" }] },
        { op: "component.add", fields: [{ name: "name", required: true }, { name: "category", type: "enum", values: ["ApplicationSwComponentType", "SensorActuatorSwComponentType"] }, { name: "implementation" }] },
        { op: "port.add", fields: [{ name: "swc", required: true }, { name: "name", required: true }, { name: "direction", required: true, values: ["Provide", "Require"] }, { name: "interface", required: true }, { name: "initValue" }] },
        { op: "runnable.add", fields: [{ name: "swc", required: true }, { name: "name", required: true }, { name: "trigger", values: ["TimingEvent", "InitEvent"] }, { name: "period" }] },
        { op: "connect", fields: [{ name: "provide", required: true }, { name: "require", required: true }] },
      ],
      platformTypes: ["boolean", "uint8", "uint16", "sint32"], rteRules: ["Each TimingEvent period is one RTE bucket, Rte_MainFunction_<period>ms."],
    };
    let knowCalls = 0;
    const batches: { op: string; [k: string]: unknown }[][] = [];
    fakeFetch((c) => {
      if (c.url === "/api/hello") return json({ product: "KStack", version: "2.0.53", api: 1, paired: true, licensed: true, features: ["bsw", "swc", "device-knowledge", "swc-knowledge"] });
      if (c.url === "/api/projects" && c.method === "POST") return json({ project: { ...docsProject, id: "k1" } }, 201);
      if (c.url === "/api/swc/schema") return json(schema);
      if (c.url === "/api/projects/k1/swc/knowledge") {
        knowCalls += 1;
        const svc = [{ name: "IoHwAb.DI_uC_IP1", direction: "Provide", interface: "IoHwAb_DigitalInput" }, { name: "IoHwAb.DI_uC_IP2", direction: "Provide", interface: "IoHwAb_DigitalInput" }];
        const ifs = [{ name: "IoHwAb_DigitalInput", kind: "ClientServer", isService: true }, { name: "If_Ignition" }, { name: "If_Gear" }];
        if (knowCalls === 1) return json({ interfaces: ifs, components: [{ name: "IoHwAb", generated: true }], servicePorts: svc, unconnected: [], osTasks: [], rteBuckets: [], notes: [] });
        return json({ interfaces: ifs, servicePorts: svc, osTasks: ["OsTask_Rte_10ms"],
          unconnected: [{ require: "FogLamp_SWC.Ignition", interface: "If_Ignition", provide: ["Body_SWC.Ignition"] },
            { require: "FogLamp_SWC.Gear", interface: "If_Gear", provide: ["Gbx_SWC.Gear", "Tcu_SWC.Gear"] }],
          rteBuckets: [{ periodMs: 10, mainFunction: "Rte_MainFunction_10ms", runnables: ["FogLamp_SWC.FogLamp_MainFunction"], osTask: "OsTask_Rte_10ms" }],
          notes: ["The project has no Os module: the RTE buckets get no OS task until Os is added."] });
      }
      if (c.url === "/api/projects/k1/swc") return json({ components: [{ name: "IoHwAb", generated: true }], interfaces: [], connectors: [] });
      if (c.url === "/api/projects/k1/swc/components/IoHwAb") return json({ name: "IoHwAb", generated: true, ports: [], runnables: [] });
      const m = c.url.match(/^\/api\/projects\/k1\/swc\/components\/(\w+)$/);
      if (m) return json({ name: m[1], ports: [], runnables: [] });
      if (c.url === "/api/projects/k1/swc/batch") {
        batches.push(c.body.operations);
        return json({ done: c.body.operations.length, results: c.body.operations.map((o: { op: string }, index: number) => ({ index, op: o.op, ok: true })) });
      }
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      if (c.url.endsWith("/generate")) return json({ success: true, output: "x", modules: [], log: [] });
      return json({ log: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined);
    const urls = calls.map((c) => c.url);
    expect(urls.indexOf("/api/swc/schema")).toBeLessThan(urls.indexOf("/api/projects/k1/swc/batch"));
    expect(urls.indexOf("/api/projects/k1/swc/knowledge")).toBeLessThan(urls.indexOf("/api/projects/k1/swc/batch"));
    const [first, second] = batches;
    // kept to the rules: a category K-Stack does not list and a type it does not know are dropped, its defaults apply
    expect(first).toContainEqual({ op: "component.add", name: "FogLamp_SWC", category: "ApplicationSwComponentType", implementation: "FogLamp_SWC_Impl" });
    expect(first).toContainEqual({ op: "component.add", name: "Window_SWC", implementation: "Window_SWC_Impl" });
    expect(first.find((o) => o.op === "interface.add")).toEqual({ op: "interface.add", name: "If_FogLampActive", kind: "SenderReceiver", element: "Value", elementType: "uint16", elementInit: "0" });
    // IoHwAb by the service port K-Stack lists for the entry
    expect(first).toContainEqual({ op: "connect", provide: "IoHwAb.DI_uC_IP1", require: "FogLamp_SWC.FogSwitch" });
    // an open port with one candidate is connected; one with several is left to the engineer
    expect(second).toEqual([{ op: "connect", provide: "Body_SWC.Ignition", require: "FogLamp_SWC.Ignition" }]);
    const swcStep = run.steps.find((s) => s.name === "Application SWCs")!;
    expect(swcStep.detail).toContain("FogLamp_SWC.Gear: 2 possible sources (Gbx_SWC.Gear, Tcu_SWC.Gear), pick one in K-Stack");
    expect(swcStep.detail).toContain("category NotACategory is not one of ApplicationSwComponentType, SensorActuatorSwComponentType, K-Stack's default is kept");
    expect(swcStep.detail).toContain("RTE: Rte_MainFunction_10ms (1 runnable(s), OS task OsTask_Rte_10ms).");
    expect(swcStep.detail).toContain("Not in the RTE: Window_SWC.Window_MainFunction is in no Rte_MainFunction_20ms.");
    expect(swcStep.detail).toContain("K-Stack notes: The project has no Os module");
    expect(swcStep.ok).toBe(false);
  });

  it("with K-Stack 0209: IoHwAb ports (PWM too) by iohwab.port, a sender-receiver PWM port swapped, network ports mapped to their signal, the state as per-instance memory", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const swcPlan = {
      components: [{ Name: "FogLamp_SWC", Category: "ApplicationSwComponentType", Provides: [],
        Requires: [{ Name: "FogSwitch", Direction: 1, InterfaceName: "IoHwAb_DigitalInput", InitValue: "0", IoHwAb: "DI_uC_IP1", TypeName: "uint8" },
          { Name: "WiperPwm", Direction: 1, InterfaceName: "IoHwAb_PwmOutput", InitValue: "0", IoHwAb: "WiperPwm", TypeName: "uint16" },
          { Name: "Vehicle_speed", Direction: 1, InterfaceName: "", InitValue: "0", TypeName: "uint16", Via: "can", Signal: "Vehicle speed" }],
        Runnables: [{ Symbol: "FogLamp_Init", EventText: "InitEvent" }], Pims: [{ Name: "FogLamp_State", TypeName: "uint8", InitValue: "0" }] }],
      interfaces: [], findings: [],
    };
    studio = (url) => (url.endsWith("/workspace/autoconfig") ? json(swcPlan) : undefined);
    const f = (...names: string[]) => names.map((name) => ({ name }));
    const schema = { operations: [
      { op: "interface.add", fields: f("name", "kind", "element", "elementType", "elementInit") },
      { op: "component.add", fields: f("name", "category", "implementation") },
      { op: "port.add", fields: f("swc", "name", "direction", "interface", "initValue") },
      { op: "runnable.add", fields: f("swc", "name", "trigger", "period") },
      { op: "connect", fields: f("provide", "require") },
      { op: "iohwab.port", fields: [{ name: "swc", required: true }, { name: "signal", required: true }, { name: "name" }, { name: "replace" }] },
      { op: "signal.map", fields: [{ name: "name", required: true }, { name: "port" }, { name: "element" }, { name: "field" }] },
      { op: "pim.add", fields: f("swc", "name", "type", "initValue", "storage") },
    ] };
    let knowCalls = 0;
    const batches: { op: string; [k: string]: unknown }[][] = [];
    fakeFetch((c) => {
      if (c.url === "/api/hello") return json({ product: "KStack", version: "2.0.55", api: 1, paired: true, licensed: true,
        features: ["bsw", "swc", "swc-knowledge", "swc-signals", "swc-pim", "iohwab-ports"] });
      if (c.url === "/api/projects" && c.method === "POST") return json({ project: { ...docsProject, id: "k1" } }, 201);
      if (c.url === "/api/swc/schema") return json(schema);
      if (c.url === "/api/projects/k1/swc/knowledge") {
        knowCalls += 1;
        const base = { interfaces: [{ name: "IoHwAb_DigitalInput" }, { name: "IoHwAb_PwmOutput" }, { name: "If_Vehicle_speed" }],
          ioHwAbSignals: [{ signal: "DI_uC_IP1", interface: "IoHwAb_DigitalInput", servicePort: "IoHwAb.P_DI_uC_IP1" },
            { signal: "WiperPwm", kind: "PWM output", interface: "IoHwAb_PwmOutput", channel: "PwmChannel_WiperPwm", servicePort: "IoHwAb.P_WiperPwm" }],
          servicePorts: [], pims: [], rteBuckets: [], notes: [] };
        if (knowCalls === 1) return json(base);
        return json({ ...base, unconnected: [{ require: "FogLamp_SWC.Vehicle_speed", interface: "If_Vehicle_speed", provide: [] }],
          networkSignals: [{ name: "Sig_CAN0_ESP_Vehicle_speed", direction: "Rx", mappedPort: "" }, { name: "Sig_CAN0_ESP_Yaw", direction: "Rx", mappedPort: "" },
            { name: "Sig_CAN0_BCM_Vehicle_speed_Tx", direction: "Tx", mappedPort: "" }] });
      }
      if (c.url === "/api/projects/k1/swc") return json({ components: [{ name: "IoHwAb", generated: true }, { name: "FogLamp_SWC" }], interfaces: [], connectors: [] });
      if (c.url === "/api/projects/k1/swc/components/IoHwAb") return json({ name: "IoHwAb", generated: true, ports: [], runnables: [] });
      if (c.url === "/api/projects/k1/swc/components/FogLamp_SWC")     // an earlier run made the PWM a sender-receiver port
        return json({ name: "FogLamp_SWC", ports: [{ name: "WiperPwm", direction: "Require", interface: "If_WiperPwm", connectedTo: [] }], runnables: [{ symbol: "FogLamp_Init" }] });
      if (c.url === "/api/projects/k1/swc/batch") {
        batches.push(c.body.operations);
        return json({ done: c.body.operations.length, results: c.body.operations.map((o: { op: string }, index: number) => ({ index, op: o.op, ok: true })) });
      }
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      if (c.url.endsWith("/generate")) return json({ success: true, output: "x", modules: [], log: [] });
      return json({ log: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined);
    const [first, second] = batches;
    expect(first).toContainEqual({ op: "iohwab.port", swc: "FogLamp_SWC", signal: "DI_uC_IP1", name: "FogSwitch" });
    expect(first).toContainEqual({ op: "iohwab.port", swc: "FogLamp_SWC", signal: "WiperPwm", replace: "WiperPwm" });
    expect(first).toContainEqual({ op: "pim.add", swc: "FogLamp_SWC", name: "FogLamp_State", type: "uint8", initValue: "0", storage: "RAM" });
    expect(first.some((o) => (o.op === "port.add" || o.op === "connect") && /FogSwitch|WiperPwm/.test(String(o.name ?? o.require)))).toBe(false);
    expect(first.some((o) => o.op === "component.add" || o.op === "runnable.add")).toBe(false);          // K-Stack has them
    // the received speed goes to the one Rx network signal named like it, not to the Tx one
    expect(second).toEqual([{ op: "signal.map", name: "Sig_CAN0_ESP_Vehicle_speed", port: "FogLamp_SWC.Vehicle_speed" }]);
    const swcStep = run.steps.find((s) => s.name === "Application SWCs")!;
    expect(swcStep.detail).toContain("1 network signal(s) mapped to their ports.");
    expect(swcStep.detail).toContain("2 IoHwAb port(s) made by K-Stack and connected to svc:IoHwAb.");
    expect(swcStep.detail).toContain("1 per-instance memory(ies) added.");
    expect(swcStep.detail).not.toContain("Still open");
  });

  it("maps network ports to their signal by the end of its name, lists a received signal several SWCs read, and what is not a Com signal", () => {
    const port = (Name: string, Signal = Name) => ({ Name, Direction: 1, InterfaceName: "", Via: "can", Signal });
    const plan = { interfaces: [], findings: [], components: [
      { Name: "Pwr_SWC", Runnables: [], Requires: [port("SKM_KnobPos"), port("BMS_State"), port("TCU_NM_StayAwake"), port("Diag_FuncReq_Data"), port("HW_KL30_Volt")],
        Provides: [port("VCU_VehSpd"), port("VCU_HVReq")] },
      { Name: "Lgt_SWC", Runnables: [], Requires: [port("SKM_KnobPos"), port("BMS_Fault")], Provides: [port("VCU_HVReq")] },
    ] };
    const sigs = [
      { name: "Sig_CAN0_SKM_Sts_SKM_KnobPos", direction: "Rx", comSignal: "Com/ComSignal/ComSignal_CAN0_SKM_Sts_SKM_KnobPos_0x420", mappedPort: "" },
      { name: "Sig_CAN2_BMS_Sts1_BMS_State", direction: "Rx", mappedPort: "" },
      { name: "Sig_CAN2_BMS_Sts1_BMS_Fault", direction: "Rx", mappedPort: "Other_SWC.Flt" },
      { name: "Sig_CAN2_VCU_VehSts_VCU_VehSpd", direction: "Tx", mappedPort: "" },
      { name: "Sig_CAN2_VCU_VehSts_VCU_VehSpdValid", direction: "Tx", mappedPort: "" },     // contains VehSpd: not taken, the exact end wins
      { name: "Sig_CAN2_VCU_BmsCmd_VCU_HVReq", direction: "Tx", mappedPort: "" },
    ];
    const today = networkSignalOps(plan as never, sigs);
    expect(today.ops).toEqual([{ op: "signal.map", name: "Sig_CAN2_BMS_Sts1_BMS_State", port: "Pwr_SWC.BMS_State" },
      { op: "signal.map", name: "Sig_CAN2_VCU_VehSts_VCU_VehSpd", port: "Pwr_SWC.VCU_VehSpd" }]);
    expect(today.shared).toEqual(["Sig_CAN0_SKM_Sts_SKM_KnobPos is read by 2 SWCs (Pwr_SWC.SKM_KnobPos, Lgt_SWC.SKM_KnobPos) and K-Stack maps a received signal to one port"]);
    expect(today.ambiguous).toContain("Sig_CAN2_VCU_BmsCmd_VCU_HVReq is written by 2 SWCs (Pwr_SWC.VCU_HVReq, Lgt_SWC.VCU_HVReq): one must provide it");
    expect(today.ambiguous).toContain("Sig_CAN2_BMS_Sts1_BMS_Fault is mapped to Other_SWC.Flt in K-Stack, not to Lgt_SWC.BMS_Fault: left as it is");
    expect(today.offBus).toEqual(["1 port(s) of network management (CanNm / ComM)", "1 port(s) of diagnostic frames (CanTp / Dcm)", "1 port(s) of hardwired signals (IoHwAb)"]);
    expect(today.missing).toEqual([]);
    // a K-Stack whose signal.map takes several ports: the shared signal goes to every reader
    const fan = networkSignalOps(plan as never, sigs, { operations: [{ op: "signal.map", fields: [{ name: "name" }, { name: "port" }, { name: "ports" }] }] });
    expect(fan.ops).toContainEqual({ op: "signal.map", name: "Sig_CAN0_SKM_Sts_SKM_KnobPos", port: "Pwr_SWC.SKM_KnobPos", ports: "Pwr_SWC.SKM_KnobPos, Lgt_SWC.SKM_KnobPos" });
    expect(fan.shared).toEqual([]);
  });

  it("maps a port the Software Architecture mapped to K-Stack's network signal of exactly that message and name", () => {
    // KARNEX 2026-12-09: "During the KSTACK SWC interface , use that understanding and map the ports"
    const port = (Name: string, ComMessage: string, ComSignal: string) =>
      ({ Name, Direction: 1, InterfaceName: "", Via: "can", Signal: Name, ComSignal, ComMessage, Channel: "CAN0", Database: "Vehicle.dbc" });
    const plan = { interfaces: [], findings: [], components: [
      { Name: "Pwr_SWC", Runnables: [], Provides: [], Requires: [port("CLU_Speed", "CLU_Sts2", "Speed"), port("BMS_HVReady", "BMS_Sts1", "BMS_HVReady"),
        port("Odo", "IC_Sts", "Odo"), { Name: "Diag_ReadVin", Direction: 1, InterfaceName: "", Via: "can", OffBus: "Dcm" }] },
    ] };
    const sigs = [
      { name: "Sig_CAN0_CLU_Sts_Speed", direction: "Rx", mappedPort: "" },
      { name: "Sig_CAN0_CLU_Sts2_Speed", direction: "Rx", mappedPort: "" },
      { name: "Sig_CAN0_BMS_Sts1_BMS_HVReady", direction: "Rx", mappedPort: "" },
      { name: "Sig_CAN0_BMS_Sts2_BMS_HVReady2", direction: "Rx", mappedPort: "" },
    ];
    const r = networkSignalOps(plan as never, sigs);
    expect(r.ops).toEqual([{ op: "signal.map", name: "Sig_CAN0_CLU_Sts2_Speed", port: "Pwr_SWC.CLU_Speed" },
      { op: "signal.map", name: "Sig_CAN0_BMS_Sts1_BMS_HVReady", port: "Pwr_SWC.BMS_HVReady" }]);
    expect(r.ambiguous).toEqual([]);
    expect(r.missing).toEqual(["Pwr_SWC.Odo: K-Stack has no received network signal for IC_Sts.Odo (Vehicle.dbc): import Vehicle.dbc for this ECU's node in K-Stack"]);
    expect(r.offBus).toEqual(["1 port(s) of diagnostic frames (CanTp / Dcm)"]);
  });

  it("keeps SWC edits to K-Stack's rules: unknown operations and fields, and missing or disallowed required values", () => {
    const schema = { operations: [{ op: "port.add", fields: [{ name: "swc", required: true }, { name: "name", required: true }, { name: "direction", required: true, values: ["Provide", "Require"] }, { name: "interface", required: true }] }] };
    const r = keepToSwcSchema([
      { op: "port.add", swc: "A", name: "P", direction: "Provide", interface: "If_P", colour: "red" },
      { op: "port.add", swc: "A", name: "Q", direction: "Sideways", interface: "If_Q" },
      { op: "port.add", swc: "A", name: "R", direction: "Require" },
      { op: "port.fly", swc: "A", name: "S" },
    ], schema);
    expect(r.operations).toEqual([{ op: "port.add", swc: "A", name: "P", direction: "Provide", interface: "If_P" }]);
    expect(r.dropped).toEqual(["port.add A.P: K-Stack takes no field colour", "port.add A.Q: direction Sideways is not one of Provide, Require",
      "port.add A.R: needs interface", "port.fly A.S: K-Stack has no operation port.fly"]);
  });

  it("lists the SWCs to add by hand when K-Stack keeps the project where the page cannot write", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    studio = (url) => (url.endsWith("/workspace/autoconfig")
      ? json({ components: [{ Name: "FogLamp_SWC", Provides: [], Requires: [], Runnables: [] }], interfaces: [], findings: [] }) : undefined);
    fakeFetch((c) => {
      if (c.url === "/api/projects" && c.method === "POST") return json({ project: docsProject, log: [] }, 201);
      if (c.url === "/api/projects/VCU/download") return json(freshKpa());
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      if (c.url.endsWith("/generate")) return json({ success: true, output: "x", modules: [], log: [] });
      return json({ log: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined);
    const swcStep = run.steps.find((s) => s.name === "Application SWCs")!;
    expect(swcStep.ok).toBe(false);
    expect(swcStep.detail).toContain("Add these SWCs in K-Stack by hand: FogLamp_SWC.");
    expect(calls.some((c) => c.url === "/api/projects/open")).toBe(false);
    expect(run.steps.some((s) => s.name === "Generate")).toBe(true);                    // the run goes on
  });

  it("tells the page every stage: what is done, what runs right now and what is still to come", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    plan = { modules: ["Port"], truncated: false, linNad: "", operations: [{ op: "set", path: "Port/A", name: "X", value: "1" }] };
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: ["Can"], networks: [], workspace: "W", file: "", genFolder: "" } }, 201);
      if (c.url.endsWith("/batch")) return json({ results: [{ index: 0, ok: true }] });
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      if (c.url.endsWith("/generate")) return json({ success: true, output: "W", modules: [], log: [] });
      return json({ log: [] });
    });
    const seen: { current: string; percent: number; note: string }[] = [];
    const run = await buildInKStack(new KStackAgent(), ws, (r) => { if (r.progress) seen.push({ current: r.progress.current, percent: r.progress.percent, note: r.progress.note }); });
    expect(run.progress!.stages.map((s) => [s.name, s.state])).toEqual([["Project", "done"], ["Pins and peripherals", "done"], ["Network CAN0", "done"],
      ["Diagnostics", "done"], ["Classic CAN", "done"], ["Verify", "done"], ["Validate", "done"], ["Baseline", "done"], ["Generate", "done"]]);
    expect([...new Set(seen.map((s) => s.current).filter(Boolean))]).toEqual(["Project", "Pins and peripherals", "Network CAN0", "Diagnostics", "Verify", "Validate", "Baseline", "Generate"]);
    expect(seen.some((s) => /Sending settings 1 to 1 of 1 \(Port\)/.test(s.note))).toBe(true);
    expect(seen.some((s) => /K-Stack imports Body\.dbc for node VCU/.test(s.note))).toBe(true);
    const pct = seen.map((s) => s.percent);
    expect(pct.every((p, i) => i === 0 || p >= pct[i - 1] - 6)).toBe(true);              // it moves forward
    expect(run.progress!.percent).toBe(100);
  });

  it("lists a refused value once, says why its container was not added, and does not check PDUs of a database it cannot read one by one", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    plan = { modules: ["Gpt"], truncated: false, linNad: "", operations: [
      { op: "insert", parent: "Gpt/GptChannelConfigSet", type: "GptChannelConfiguration", name: "GptChannel_Main" },
      { op: "set", path: "Gpt/GptChannelConfigSet/GptChannel_Main", name: "GptChannelMode", value: "GPT_CH_MODE_CONTINUOUS" }] };
    (plan as { skipped?: string[] }).skipped = ["Gpt/GptGeneralConfiguration/OsTickMs"];
    expected = { networks: [{ kind: "can", channel: "CAN1", file: "Diag.kdbc", node: "VCU", fd: false, bitrate: null, notes: [], messages: [], readable: false, nodeListed: false, ids: [] }] };
    hwAnswer = () => ({ checked: 1, need: [], findings: [                                               // the same value again: dropped
      { severity: "error", module: "Gpt", item: "GptChannel_Main", parameter: "GptChannelMode", expected: "GPT_CH_MODE_CONTINUOUS", actual: "", note: "" }] });
    const node = (path: string, type: string, children: object[] = []) => ({ path, shortName: path.split("/").pop(), type, children });
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.endsWith("/batch")) return json({ results: [{ index: 0, ok: false, message: "GptChannelConfigSet is full" },
        { index: 1, ok: false, message: "'Gpt/GptChannelConfigSet' has no container 'GptChannel_Main'." }] });
      if (c.url.includes("/tree?path=CanIf&")) return json(node("CanIf", "module", [node("CanIf/I/CanIfTxPduCfg_Diag_TCU_PhysResp_0x7EF", "CanIfTxPduCfg"),
        node("CanIf/I/CanIfRxPduCfg_ABS_Sts_0x1C1", "CanIfRxPduCfg")]));
      if (c.url.includes("/tree")) return json([]);
      if (c.url.includes("/container?path=CanIf")) return json({ parameters: [{ name: c.url.includes("Tx") ? "CanIfTxPduCanId" : "CanIfRxPduCanId", value: c.url.includes("7EF") ? "0x7EF" : "0x1C1" }] });
      if (c.url.includes("/container?path=")) return json({ parameters: [] });
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [], success: true, output: "", modules: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    const hw = run.steps.find((s) => s.name === "Pins and peripherals")!;
    expect(hw.detail).toContain("0 value(s) set, 1 refused by K-Stack");
    expect(hw.detail).toContain("(adding GptChannel_Main was refused: GptChannelConfigSet is full)");
    expect(hw.detail).toContain("1 value(s) that are not AUTOSAR parameters were not sent (first: Gpt/GptGeneralConfiguration/OsTickMs)");
    const f = run.verification!.findings;
    expect(f.filter((x) => x.parameter === "GptChannelMode").map((x) => x.severity)).toEqual(["refused"]);
    const canIf = f.filter((x) => x.module === "CanIf");
    expect(canIf).toHaveLength(1);
    expect(canIf[0]).toMatchObject({ severity: "warning", item: "2 PDUs", parameter: "direction" });
    expect(canIf[0].note).toContain("Diag.kdbc: no message could be read");
  });

  it("configures K-Stack's own Port pins: matches each assignment to its pad's pin, renames it, never adds a pin", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    const pinOps = (name: string) => [
      { op: "insert", parent: "Port/PortConfigSet", type: "PortPin", name },
      { op: "set", path: `Port/PortConfigSet/${name}`, name: "PortPinId", value: "3" },
      { op: "set", path: `Port/PortConfigSet/${name}`, name: "PortPinDirection", value: "PORT_PIN_OUT" }];
    plan = { modules: ["Port"], truncated: false, linNad: "", operations: [
      { op: "insert", parent: "Port", type: "PortConfigSet", name: "PortConfigSet" },
      ...pinOps("PortPin_DO_uC_SEL_M4"), ...pinOps("PortPin_DO_uC_7"), ...pinOps("PortPin_X")] };
    (plan as { portPins?: object[] }).portPins = [
      { name: "PortPin_DO_uC_SEL_M4", pad: "A6", keys: ["DO_uC_SEL_M4", "A6", "HW_Drl"] },
      { name: "PortPin_DO_uC_7", pad: "P02.5", keys: ["DO_uC_7", "P02.5"] },
      { name: "PortPin_X", pad: "Z9", keys: ["X1", "Z9"] }];
    const C = "Port/PortConfigSet/PortContainer_P02";
    const node = (path: string, type: string, children: object[] = []) => ({ path, shortName: path.split("/").pop(), type, children });
    const batches: object[][] = [];
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.includes("/tree?path=Port&")) return json(node("Port", "module", [node("Port/PortConfigSet", "PortConfigSet", [node(C, "PortContainer", [
        node(`${C}/PortPin_P02_5`, "PortPin"), node(`${C}/PortPin_P02_6`, "PortPin"), node(`${C}/PortPin_P02_7`, "PortPin")])])]));
      if (c.url.includes("/container?path=")) {
        const path = decodeURIComponent(c.url.split("path=")[1]);
        return json({ parameters: [{ name: "PortPinDirection", value: "PORT_PIN_IN" }, ...(path.endsWith("P02_7") ? [{ name: "PortPinPackageBall", value: "A6" }] : [])] });
      }
      if (c.url.endsWith("/rename")) return json({ ok: true });
      if (c.url.endsWith("/batch")) { batches.push(c.body.operations); return json({ results: c.body.operations.map((_: object, index: number) => ({ index, ok: true })) }); }
      if (c.url.includes("/tree")) return json([]);
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [], success: true, output: "", modules: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    expect(calls.filter((c) => c.url.endsWith("/rename")).map((c) => c.body)).toEqual([
      { path: `${C}/PortPin_P02_7`, name: "PortPin_DO_uC_SEL_M4" },          // by the ball K-Stack's pin states
      { path: `${C}/PortPin_P02_5`, name: "PortPin_DO_uC_7" }]);             // by the port pin in its name
    expect(batches[0]).toEqual([
      { op: "set", path: `${C}/PortPin_DO_uC_SEL_M4`, name: "PortPinDirection", value: "PORT_PIN_OUT" },
      { op: "set", path: `${C}/PortPin_DO_uC_7`, name: "PortPinDirection", value: "PORT_PIN_OUT" }]);   // no inserts, no ids, nothing for X
    const hw = run.steps.find((s) => s.name === "Pins and peripherals")!;
    expect(hw.ok).toBe(false);
    expect(hw.detail).toContain("2 assigned pin(s) configured on K-Stack's own pins (2 renamed to the requirement's name); 1 were not placed: the port pin of their ball is not in the package table");
    expect(hw.detail).toContain("first: PortPin_X, pad Z9");
  });

  it("renames K-Stack's default pin of the ball's port pin (L1 -> PortPin_P00_0) to the requirement's name, deep in PortContainers", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    const pinOps = (name: string) => [
      { op: "insert", parent: "Port/PortConfigSet", type: "PortPin", name },
      { op: "set", path: `Port/PortConfigSet/${name}`, name: "PortPinDirection", value: "PORT_PIN_OUT" }];
    plan = { modules: ["Port", "IoHwAb"], truncated: false, linNad: "", operations: [
      { op: "insert", parent: "Port", type: "PortConfigSet", name: "PortConfigSet" },
      ...pinOps("PortPin_LS_DO_uC_15"), ...pinOps("PortPin_LS_DO_uC_16"),
      { op: "ref", path: "IoHwAb/IoHwAbDigitalOutput_HW_BrakeLamp", name: "IoHwAbDioChannelRef", target: "./KSTACK/Ecuc/Port/PortConfigSet/PortContainer/PortPin/PortPin_LS_DO_uC_15" }] };
    (plan as { portPins?: object[] }).portPins = [
      { name: "PortPin_LS_DO_uC_15", rename: "PortPin_HW_BrakeLamp", pad: "L1", port: "P00_0", keys: ["LS_DO_uC_15", "L1", "HW_BrakeLamp", "P00_0"] },
      { name: "PortPin_LS_DO_uC_16", rename: "PortPin_HW_TurnL", pad: "L2", port: "P01_9", keys: ["LS_DO_uC_16", "L2", "HW_TurnL", "P01_9"] }];
    const S = "Port/PortConfigSet/PortContainers";
    const node = (path: string, type: string, children: object[] = []) => ({ path, shortName: path.split("/").pop(), type, children });
    const batches: object[][] = [];
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.includes("/tree?path=Port&")) return json(node("Port", "module", [node("Port/PortConfigSet", "PortConfigSet", [node(S, "PortContainers", [
        node(`${S}/PortContainer_P00`, "PortContainer", [node(`${S}/PortContainer_P00/PortPins`, "PortPins", [
          node(`${S}/PortContainer_P00/PortPins/PortPin_P00_1`, ""), node(`${S}/PortContainer_P00/PortPins/PortPin_P00_0`, "")])])])])]));
      if (c.url.includes("/container?path=")) return json({ parameters: [] });
      if (c.url.endsWith("/rename")) return json({ ok: true });
      if (c.url.endsWith("/batch")) { batches.push(c.body.operations); return json({ results: c.body.operations.map((_: object, index: number) => ({ index, ok: true })) }); }
      if (c.url.includes("/tree")) return json([]);
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [], success: true, output: "", modules: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    const P0 = `${S}/PortContainer_P00/PortPins`;
    expect(calls.filter((c) => c.url.endsWith("/rename")).map((c) => c.body)).toEqual([{ path: `${P0}/PortPin_P00_0`, name: "PortPin_HW_BrakeLamp" }]);
    // P01 is not in K-Stack: its container first, then the pin, under the requirement's name
    expect(batches[0]).toEqual([
      { op: "insert", parent: S, type: "PortContainer", name: "PortContainer_P01" },
      { op: "insert", parent: `${S}/PortContainer_P01/PortPins`, type: "PortPin", name: "PortPin_HW_TurnL" }]);
    expect(batches[1]).toEqual([
      { op: "set", path: `${P0}/PortPin_HW_BrakeLamp`, name: "PortPinDirection", value: "PORT_PIN_OUT" },
      { op: "set", path: `${S}/PortContainer_P01/PortPins/PortPin_HW_TurnL`, name: "PortPinDirection", value: "PORT_PIN_OUT" },
      { op: "ref", path: "IoHwAb/IoHwAbDigitalOutput_HW_BrakeLamp", name: "IoHwAbDioChannelRef", target: "./KSTACK/Ecuc/Port/PortConfigSet/PortContainer/PortPin/PortPin_HW_BrakeLamp" }]);
    expect(run.steps.find((s) => s.name === "Pins and peripherals")!.detail).toContain("(1 renamed to the requirement's name, 1 K-Stack did not have added under the container of their port).");
  });

  it("learns K-Stack's device knowledge first: routes each pin from its pad's functions and generates only family modules", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    plan = { modules: ["Port"], truncated: false, linNad: "", operations: [
      { op: "set", path: "Port/PortConfigSet/PortPin_CAN1_TXD", name: "PortPinMode", value: "PERIPHERAL" },
      { op: "set", path: "Port/PortConfigSet/PortPin_CAN1_TXD", name: "PortPinDirection", value: "PORT_PIN_OUT" }] };
    (plan as { portPins?: object[] }).portPins = [
      { name: "PortPin_CAN1_TXD", rename: "PortPin_CAN1_TXD", pad: "F1", port: "P02_0", keys: ["CAN1_TXD", "F1", "P02_0"], use: "peripheral", function: "CAN00_TXD", direction: "OUT" }];
    const C = "Port/PortConfigSet/PortContainer_P02";
    const node = (path: string, type: string, children: object[] = []) => ({ path, shortName: path.split("/").pop(), type, children });
    const batches: object[][] = [];
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", package: "LFBGA292", modules: ["Port", "Spi"], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url === "/api/hello") return json({ product: "KStack", api: 1, features: ["bsw", "swc", "device-knowledge"] });
      if (c.url.startsWith("/api/devices/TC4D7/knowledge")) return json({
        device: { modules: [{ name: "Port", generation: "family" }, { name: "Spi", generation: "none" }] },
        pins: { pins: [{ pad: "P02_0", port: "P02", container: "PortContainer_P02", pinId: 0,
          functions: [{ signal: "CAN0_TXD00", dir: "OUT", portPinMode: "ALT5", muxSignal: "CAN0#CAN0_TXD00" }],
          fields: [{ name: "PortPinMode", default: "ALT0", literals: ["ALT0", "ALT5"] }] }] }, schemas: {} });
      if (c.url.includes("/tree?path=Port&")) return json(node("Port", "module", [node("Port/PortConfigSet", "PortConfigSet", [node(C, "PortContainer", [node(`${C}/PortPin_P02_0`, "PortPin")])])]));
      if (c.url.endsWith("/rename")) return json({ ok: true });
      if (c.url.endsWith("/batch")) { batches.push(c.body.operations); return json({ results: c.body.operations.map((_: object, index: number) => ({ index, ok: true })) }); }
      if (c.url.includes("/tree")) return json([]);
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [], success: true, output: "", modules: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, true);
    expect(calls.some((c) => c.url === "/api/devices/TC4D7/knowledge?modules=mcal&package=LFBGA292")).toBe(true);
    expect(batches[0]).toEqual([
      { op: "set", path: `${C}/PortPin_CAN1_TXD`, name: "PortPinMode", value: "ALT5" },
      { op: "set", path: `${C}/PortPin_CAN1_TXD`, name: "PortPinInitialMode", value: "ALT5" },
      { op: "set", path: `${C}/PortPin_CAN1_TXD`, name: "PortPinMuxSignal", value: "CAN0#CAN0_TXD00" },
      { op: "set", path: `${C}/PortPin_CAN1_TXD`, name: "PortPinDirection", value: "PORT_PIN_OUT" }]);
    expect(calls.find((c) => c.url.endsWith("/generate"))!.body).toEqual({ modules: ["Port"] });
    expect(run.steps.find((s) => s.name === "Pins and peripherals")!.detail).toContain("Device knowledge: 1 pin(s) routed from their pad's functions.");
    expect(run.steps.find((s) => s.name === "Generate")!.detail).toContain("Not generated: Spi (K-Stack has no generator for them on TC4D7).");
  });

  it("puts each Dio channel on the port of its pin: renames K-Stack's channel, else creates it there, the port first", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    plan = { modules: ["Port", "Dio"], truncated: false, linNad: "", operations: [
      { op: "insert", parent: "Dio", type: "DioConfig", name: "DioConfig" },
      { op: "insert", parent: "Dio/DioConfig", type: "DioPort", name: "DioPort_P02" },
      { op: "set", path: "Port/PortConfigSet/PortPin_DO_uC_7", name: "PortPinDirection", value: "PORT_PIN_OUT" }] };
    Object.assign(plan, {
      portPins: [{ name: "PortPin_DO_uC_7", pad: "C2", keys: ["DO_uC_7", "C2"] }, { name: "PortPin_DO_uC_8", pad: "D1", keys: ["DO_uC_8", "D1"] },
        { name: "PortPin_FB1", pad: "W9", keys: ["FB1", "W9"] }],
      dioChannels: [{ name: "DioChannel_DO_uC_7", pad: "C2", portPin: "PortPin_DO_uC_7", port: null, keys: ["DO_uC_7", "C2"] },
        { name: "DioChannel_DO_uC_8", pad: "D1", portPin: "PortPin_DO_uC_8", port: null, keys: ["DO_uC_8", "D1"] },
        { name: "DioChannel_X", pad: "Z9", portPin: "", port: null, keys: ["X", "Z9"] }] });
    const node = (path: string, type: string, children: object[] = []) => ({ path, shortName: path.split("/").pop(), type, children });
    const P = "Port/PortConfigSet";
    const batches: { operations: { op: string; parent?: string; name?: string; path?: string; value?: string }[] }[] = [];
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.includes("/tree?path=Port&")) return json(node("Port", "module", [node(P, "PortConfigSet", [node(`${P}/PortPin_P02_5`, "PortPin"), node(`${P}/PortPin_P33_1`, "PortPin")])]));
      if (c.url.includes("/tree?path=Dio&")) return json(node("Dio", "module", [node("Dio/DioConfig", "DioConfig", [
        node("Dio/DioConfig/DioPort_P02", "DioPort", [node("Dio/DioConfig/DioPort_P02/DioChannel_P02_5", "DioChannel")])])]));
      if (c.url.includes("/container?path=")) {
        const path = decodeURIComponent(c.url.split("path=")[1]);
        const ball: Record<string, string> = { [`${P}/PortPin_P02_5`]: "C2", [`${P}/PortPin_P33_1`]: "D1" };
        return json({ parameters: ball[path] ? [{ name: "PortPinBall", value: ball[path] }] : [] });
      }
      if (c.url.endsWith("/rename")) return json({ ok: true });
      if (c.url.endsWith("/batch")) { batches.push(c.body); return json({ results: c.body.operations.map((_: object, index: number) => ({ index, ok: true })) }); }
      if (c.url.includes("/tree")) return json([]);
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [], success: true, output: "", modules: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    expect(calls.filter((c) => c.url.endsWith("/rename")).map((c) => c.body)).toEqual([
      { path: `${P}/PortPin_P02_5`, name: "PortPin_DO_uC_7" }, { path: `${P}/PortPin_P33_1`, name: "PortPin_DO_uC_8" },
      { path: "Dio/DioConfig/DioPort_P02/DioChannel_P02_5", name: "DioChannel_DO_uC_7" }]);          // K-Stack's channel of P02.5
    // P33.1 has no Dio port in K-Stack: the port first, then the channel under it
    expect(batches[0].operations).toEqual([
      { op: "insert", parent: "Dio/DioConfig", type: "DioPort", name: "DioPort_P33" },
      { op: "set", path: "Dio/DioConfig/DioPort_P33", name: "DioPortId", value: "33" },
      { op: "insert", parent: "Dio/DioConfig/DioPort_P33", type: "DioChannel", name: "DioChannel_DO_uC_8" }]);
    // AI Studio's own Dio ports are not sent as well
    expect(batches[1].operations.some((o) => (o.parent ?? o.path ?? "").startsWith("Dio"))).toBe(false);
    const hw = run.steps.find((s) => s.name === "Pins and peripherals")!;
    expect(hw.detail).toContain("Dio: 1 of K-Stack's channels renamed to the assignment, 1 created on the port of their pin (1 Dio port(s) added first); 1 not placed");
  });

  it("gives every analog signal an Adc channel: K-Stack's own for its input, else a new one under its ADC unit", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    const REF = "./KSTACK/Ecuc/Adc/AdcConfigSet/AdcHwUnit/AdcChannel/";
    plan = { modules: ["IoHwAb"], truncated: false, linNad: "", operations: [
      { op: "ref", path: "IoHwAb/IoHwAbAnalogInput_HW_KL30_Volt", name: "IoHwAbAdcChannelRef", target: `${REF}AdcChannel_ADC0_ANI12` }] };
    Object.assign(plan, { adcChannels: [
      { signal: "HW_KL30_Volt", pad: "T9", mux: "AN12", portPin: "", name: "AdcChannel_ADC0_ANI12", unit: "", keys: ["AN12", "T9"] },
      { signal: "HW_APS1_Volt", pad: "T10", mux: "AN6", portPin: "", name: "", unit: "", keys: ["AN6", "T10"] }] });
    const node = (path: string, type: string, children: object[] = []) => ({ path, shortName: path.split("/").pop(), type, children });
    const U = "Adc/AdcConfigSet/AdcHwUnit_TMADC0";
    const batches: { operations: object[] }[] = [];
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.includes("/tree?path=Adc&")) return json(node("Adc", "module", [node("Adc/AdcConfigSet", "AdcConfigSet", [node(U, "AdcHwUnit", [node(`${U}/AdcChannel_TMADC0_CH2`, "AdcChannel")])])]));
      if (c.url.includes("/container?path=")) return json({ parameters: c.url.includes("CH2") ? [{ name: "AdcChannelInput", value: "AN12" }] : [] });
      if (c.url.endsWith("/batch")) { batches.push(c.body); return json({ results: [{ index: 0, ok: true }] }); }
      if (c.url.includes("/tree")) return json([]);
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      return json({ log: [], success: true, output: "", modules: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    expect(batches[0].operations).toEqual([{ op: "insert", parent: U, type: "AdcChannel", name: "AdcChannel_TMADC0_AN6" }]);
    expect(calls.some((c) => c.url.endsWith("/rename"))).toBe(false);                 // K-Stack's own channel keeps its name
    // and IoHwAb's reference follows K-Stack's name
    expect(batches[1].operations).toEqual([{ op: "ref", path: "IoHwAb/IoHwAbAnalogInput_HW_KL30_Volt", name: "IoHwAbAdcChannelRef", target: `${REF}AdcChannel_TMADC0_CH2` }]);
    expect(run.steps.find((s) => s.name === "Pins and peripherals")!.detail)
      .toContain("Adc: 1 analog input(s) on K-Stack's own channels, 1 channel(s) added (HW_APS1_Volt -> AdcChannel_TMADC0_AN6;");
    expect(run.steps.find((s) => s.name === "Pins and peripherals")!.detail).toContain("1 IoHwAb channel reference(s) pointed at K-Stack's channel names");
  });

  it("sends the pins and peripheral settings, and completes what K-Stack's import leaves open", async () => {
    window.localStorage.setItem("kstack.agent.token", "tok-1");
    plan = { modules: ["Port"], truncated: false, linNad: "1", operations: [
      { op: "insert", parent: "Port/PortConfigSet", type: "PortPin", name: "PortPin_P10_2" },
      { op: "set", path: "Port/PortConfigSet/PortPin_P10_2", name: "PortPinDirection", value: "PORT_PIN_OUT" },
      { op: "set", path: "Port/PortConfigSet/PortPin_P10_2", name: "PortPinMode", value: "NOPE" }] };
    let validated = 0;
    fakeFetch((c) => {
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.endsWith("/batch")) return json({ done: 3, results: [{ index: 0, ok: false, message: "exists" }, { index: 1, ok: true }, { index: 2, ok: false, message: "NOPE is not a mode of this pad" }] });
      if (c.url.includes("/tree")) return json([{ path: "CanNm", shortName: "CanNm", children: [
        { path: "CanNm/CanNmChannel_CAN0", shortName: "CanNmChannel_CAN0", children: [{ path: "CanNm/CanNmChannel_CAN0/CanNmTxPdu", shortName: "CanNmTxPdu" }] },
        { path: "CanNm/CanNmChannel_CAN2", shortName: "CanNmChannel_CAN2", children: [{ path: "CanNm/CanNmChannel_CAN2/CanNmTxPdu", shortName: "CanNmTxPdu" }] }] }]);
      if (c.url.includes("/candidates")) return json(c.url.includes("DcmDsl") ? ["./KSTACK/Ecuc/Dcm/T"] : ["./A", "./B"]);
      if (c.url.endsWith("/validate")) return json(++validated === 1 ? { errors: 2, warnings: 2, infos: 0, findings: [
        { severity: "Error", module: "LinTp", path: "LinTp/Rx", field: "RxNodeAddress", rule: "", message: "'RxNodeAddress' is mandatory but not set." },
        { severity: "Warning", module: "Dcm", path: "Dcm/DcmDsl/P", field: "DcmDsl_ServiceTabel", rule: "", message: "Reference 'DcmDsl_ServiceTabel' (→ DcmDsdServiceTable) is not set." },
        { severity: "Warning", module: "Can", path: "Can/C0", field: "CanCpuClockRef", rule: "", message: "Reference 'CanCpuClockRef' (→ McuClockReferencePoint) is not set." }] }
        : { errors: 0, warnings: 1, infos: 0, findings: [] });
      if (c.url.endsWith("/generate")) return json({ success: true, output: "W\\gen", modules: [], log: [] });
      return json({ ok: true, log: [] });
    });
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined);
    // the hardware setup: inserts that K-Stack already has are not counted, a refused value is reported
    const hw = run.steps.find((s) => s.name === "Pins and peripherals")!;
    expect(hw.ok).toBe(false);
    expect(hw.detail).toContain("Port: 1 value(s) set, 1 refused by K-Stack (first: Port/PortConfigSet/PortPin_P10_2 / PortPinMode: NOPE is not a mode of this pad)");
    // completed without a choice: the repeated NM names, the LIN address from the LDF, the reference with one target
    expect(calls.filter((c) => c.url.endsWith("/rename")).map((c) => c.body.name)).toEqual(["CanNmTxPdu_CAN0", "CanNmTxPdu_CAN2"]);
    expect(calls.find((c) => c.url.endsWith("/parameter"))!.body).toEqual({ path: "LinTp/Rx", name: "RxNodeAddress", value: "1" });
    expect(calls.filter((c) => c.url.endsWith("/reference")).map((c) => c.body)).toEqual([{ path: "Dcm/DcmDsl/P", name: "DcmDsl_ServiceTabel", target: "./KSTACK/Ecuc/Dcm/T" }]);
    expect(run.steps.filter((s) => s.name === "Complete the configuration")).toHaveLength(3);
    expect(run.steps.find((s) => s.name === "Validate")!.detail).toBe("0 error(s), 1 warning(s) (before completing: 2 error(s), 2 warning(s)).");
  });

  it("walks the engineer from connecting to the result on the page", async () => {
    let paired = false;
    fakeFetch((c) => {
      if (c.url === "/api/hello") return json({ product: "KStack", version: "2.0", api: 1, paired, licensed: true });
      if (c.url === "/api/pair") return json({ pairingId: "x1", code: "111222" });
      if (c.url.startsWith("/api/pair/")) { paired = true; return json({ status: "approved", token: "t" }); }
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: "TC4D7", modules: [], networks: [], workspace: "W", file: "W\\\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      if (c.url.endsWith("/generate")) return json({ success: true, output: "W\\\\gen", modules: [{ module: "Can", success: true, errors: 0, message: "", files: [] }], log: [] });
      return json({ log: [] });
    });
    const k = new KStackAgent();
    const pair = k.pair.bind(k);
    k.pair = (show) => pair(show, 0);
    render(<KStackAgentPanel workspace={ws} agent={k} />);
    const panel = screen.getByRole("region", { name: "K-Stack on this PC" });
    await userEvent.click(within(panel).getByRole("button", { name: "Connect to K-Stack on this PC" }));
    expect(await within(panel).findByText(/K-Stack 2\.0 found\. This page is not paired with it yet\./)).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Pair with K-Stack" }));
    await userEvent.click(await within(panel).findByRole("button", { name: "Create, configure and verify in K-Stack" }));
    const done = await within(panel).findByRole("list", { name: "What was done in K-Stack on this PC" });
    // configured, verified and validated; the code is not generated yet
    expect(done).toHaveTextContent(/Verify\s*Done/);
    expect(done).not.toHaveTextContent(/Generate/);
    expect(calls.some((c) => c.url.endsWith("/generate"))).toBe(false);
    const bar = within(panel).getByRole("progressbar", { name: "Work in K-Stack" });
    expect(bar).toHaveAttribute("aria-valuenow", "100");
    expect(within(panel).getByText(/Finished: all \d+ steps done/)).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Download the generated code (zip)" })).toBeNull();
    // the engineer generates the code
    await userEvent.click(within(panel).getByRole("button", { name: "Generate code" }));
    expect(await within(panel).findByRole("status", { name: "Code generation" })).toHaveTextContent("1 module(s) generated. Output: W\\\\gen");
    expect(within(panel).getByRole("button", { name: "Download the generated code (zip)" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Generate code again" })).toBeInTheDocument();
  });

  it("lists the packages K-Stack has for the device; the engineer chooses before the configuration starts", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    const board = { ...ws, device: { ...ws.device, package: "LFBGA292" }, modules: ["Mcu", "Port", "Can", "CanIf"] } as unknown as ProjectWorkspace;
    fakeFetch((c) => {
      if (c.url === "/api/hello") return json({ product: "KStack", version: "2.0.50.0", api: 1, paired: true, licensed: true });
      if (c.url === "/api/devices") return json([{ vendor: "NXP", family: "S32K1xx", part: "S32K144", packages: ["LQFP100"] },
        { vendor: "Infineon", family: "AURIX TC4x", part: "TC4D7", packages: ["BGA292", "BGA436"] }]);
      if (c.url === "/api/projects") return json({ project: { id: "k9", name: "VCU", part: c.body.part ?? "", package: c.body.package, modules: c.body.modules, networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201);
      if (c.url === "/api/projects/k9") return json({ id: "k9", name: "VCU", part: "TC4D7", package: "BGA292", modules: [], networks: [], workspace: "W", file: "", genFolder: "" });
      if (c.url.endsWith("/validate")) return json({ errors: 0, warnings: 0, infos: 0, findings: [] });
      if (c.url.endsWith("/generate")) return json({ success: true, output: "W\\gen", modules: [], log: [] });
      return json({ log: [] });
    });
    render(<KStackAgentPanel workspace={board} />);
    const panel = screen.getByRole("region", { name: "K-Stack on this PC" });
    await userEvent.click(within(panel).getByRole("button", { name: "Connect to K-Stack on this PC" }));
    const pkg = await within(panel).findByLabelText("Device package");
    expect(within(panel).getByLabelText("Device vendor")).toHaveValue("Infineon");
    expect(within(panel).getByLabelText("Device family")).toHaveValue("AURIX TC4x");
    expect(within(panel).getByLabelText("Device part")).toHaveValue("TC4D7");                 // TC4D7XP is K-Stack's TC4D7
    expect(within(pkg).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose the package", "BGA292", "BGA436", "Other (not in this list)…"]);
    const go = within(panel).getByRole("button", { name: "Create, configure and verify in K-Stack" });
    expect(go).toBeDisabled();                                                                      // LFBGA292 is not one of them: choose first
    await userEvent.selectOptions(pkg, "BGA292");
    await userEvent.click(go);
    await within(panel).findByRole("list", { name: "What was done in K-Stack on this PC" });
    expect(calls.find((c) => c.url === "/api/projects" && c.method === "POST")!.body).toMatchObject({ part: "TC4D7", package: "BGA292", modules: ["Mcu", "Port", "Can", "CanIf"] });

    // "Other": a dialog asks for the package; without it in K-Stack the project is made without device and MCAL
    calls.length = 0;
    await userEvent.selectOptions(within(panel).getByLabelText("Device package"), "__other__");
    await userEvent.click(within(panel).getByRole("button", { name: "Configure and verify again" }));
    const dlg = await screen.findByRole("dialog", { name: "Package not in K-Stack" });
    expect(within(dlg).getByLabelText("Package of your part")).toHaveValue("LFBGA292");
    await userEvent.click(within(dlg).getByRole("button", { name: "Check K-Stack again" }));
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("K-Stack still has no package LFBGA292 for TC4D7.");
    await userEvent.click(within(dlg).getByRole("button", { name: "Start without MCAL" }));
    const done = await within(panel).findByRole("list", { name: "What was done in K-Stack on this PC" });
    const made = calls.find((c) => c.url === "/api/projects" && c.method === "POST")!.body;
    expect(made.part).toBeUndefined();
    expect(made.modules).toEqual(["Can", "CanIf"]);
    expect(done).toHaveTextContent("Not configured by K-Stack: it has no data for package LFBGA292. Left out: Mcu, Port.");
    expect(calls.some((c) => c.url.endsWith("/batch"))).toBe(false);
  });

  it("on the hosted site, works in the project folder on this PC and asks once for the full path of a folder chosen with Browse", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    // the folder chosen with Browse: the browser tells only its name, and lets the page write into it
    const files: Record<string, string> = {};
    const dir = (path: string): unknown => ({
      name: path.split("/").pop(), queryPermission: async () => "granted",
      getDirectoryHandle: async (n: string) => dir(`${path}/${n}`),
      getFileHandle: async (n: string) => ({ createWritable: async () => ({ write: async (d: Blob | string) => { files[`${path}/${n}`] = typeof d === "string" ? d : await d.text(); }, close: async () => undefined }) }),
    });
    let asked = 0;
    vi.stubGlobal("showDirectoryPicker", vi.fn(async () => { asked += 1; return dir("VCU"); }));
    const hosted = { ...ws, hosted: true, clientRoot: "VCU\\Proj", modules: ["Mcu", "Can", "CanIf"] } as unknown as ProjectWorkspace;
    const roots: string[] = [], flags: boolean[] = [], kept: string[] = [];
    studio = (url, init) => {
      if (url.endsWith("/workspace/kstack-place")) {
        const root = JSON.parse(String(init.body)).root as string;
        roots.push(root);
        if (!root) return json({ possible: false, reason: "path", folder: "VCU" });
        return json({ possible: true, clientRoot: HERE, kpa: `${HERE}\\02_KStack\\Proj.kpa`, workspace: `${HERE}\\02_KStack`, input: `${HERE}\\02_KStack\\Input`,
          config: `${HERE}\\02_KStack\\Config`, gen: `${HERE}\\03_Workspace\\Proj\\src\\bsw`,
          rel: { kpa: "02_KStack/Proj.kpa", workspace: "02_KStack", input: "02_KStack/Input", config: "02_KStack/Config", gen: "03_Workspace/Proj/src/bsw" } });
      }
      if (url.endsWith("/workspace/kstack-on-pc")) {
        const b = JSON.parse(String(init.body)) as { owned: boolean; root: string };
        flags.push(b.owned); kept.push(b.root);
        return json({ ...hosted, clientRoot: HERE, kstackOnPc: b.owned });
      }
      return undefined;
    };
    const move = agentThatMoves();
    fakeFetch((c) => c.url === "/api/hello" ? json({ product: "KStack", version: "2.0.50.0", api: 1, paired: true, licensed: true })
      : c.url === "/api/devices" ? json({ error: "not in this agent" }, 404) : move(c));
    const changed: ProjectWorkspace[] = [];
    render(<KStackAgentPanel workspace={hosted} onWorkspace={(w) => changed.push(w)} />);
    const panel = screen.getByRole("region", { name: "K-Stack on this PC" });
    await userEvent.click(within(panel).getByRole("button", { name: "Connect to K-Stack on this PC" }));
    const where = await within(panel).findByRole("group", { name: "Where K-Stack keeps the project" });
    expect(within(where).getByRole("radio", { name: /In this project's folder on this PC/ })).toBeChecked();
    const go = within(panel).getByRole("button", { name: "Create, configure and verify in K-Stack" });
    expect(go).toBeDisabled();                                                 // K-Stack needs the full path first
    await userEvent.type(within(where).getByLabelText("Full path of the folder on this PC"), "D:\\00_AI_Studio\\Project\\VCU");
    expect(within(where).getByText(`${HERE}\\02_KStack`)).toBeInTheDocument();
    await userEvent.click(go);
    const done = await within(panel).findByRole("list", { name: "What was done in K-Stack on this PC" });
    expect(asked).toBe(1);                                                      // the folder window, once
    expect(roots).toEqual(["D:\\00_AI_Studio\\Project\\VCU"]);
    expect(JSON.parse(files["VCU/Proj/02_KStack/Proj.kpa"])).toMatchObject({ WorkspacePath: `${HERE}\\02_KStack`, ModuleRefs: [] });
    expect(calls.find((c) => c.url === "/api/projects/open")!.body).toEqual({ path: `${HERE}\\02_KStack\\Proj.kpa` });
    expect(flags).toEqual([true]);
    expect(kept).toEqual(["D:\\00_AI_Studio\\Project\\VCU"]);                       // K-Stack found the project by this path: it is kept
    expect(changed[0]).toMatchObject({ kstackOnPc: true, clientRoot: HERE });
    expect(done).toHaveTextContent(`in ${HERE}\\02_KStack. Generated code goes to ${HERE}\\03_Workspace\\Proj\\src\\bsw.`);
  });

  it("can still keep the project in K-Stack's own projects folder on the hosted site", async () => {
    window.localStorage.setItem("kstack.agent.token", "t");
    vi.stubGlobal("showDirectoryPicker", vi.fn(async () => { throw new Error("not asked"); }));
    const hosted = { ...ws, hosted: true, clientRoot: "D:\\ECU\\Proj" } as unknown as ProjectWorkspace;
    const move = agentThatMoves();
    fakeFetch((c) => c.url === "/api/hello" ? json({ product: "KStack", version: "2.0", api: 1, paired: true, licensed: true })
      : c.url === "/api/devices" ? json({ error: "no" }, 404) : move(c));
    render(<KStackAgentPanel workspace={hosted} />);
    const panel = screen.getByRole("region", { name: "K-Stack on this PC" });
    await userEvent.click(within(panel).getByRole("button", { name: "Connect to K-Stack on this PC" }));
    const where = await within(panel).findByRole("group", { name: "Where K-Stack keeps the project" });
    expect(within(where).getByText("D:\\ECU\\Proj\\02_KStack")).toBeInTheDocument();           // typed in full on the first step: nothing to ask
    expect(within(where).queryByLabelText("Full path of the folder on this PC")).toBeNull();
    await userEvent.click(within(where).getByRole("radio", { name: /In K-Stack's own projects folder/ }));
    await userEvent.click(within(panel).getByRole("button", { name: "Create, configure and verify in K-Stack" }));
    const done = await within(panel).findByRole("list", { name: "What was done in K-Stack on this PC" });
    expect(done).toHaveTextContent(`in ${DOCS}.`);
    expect(calls.some((c) => c.url === "/api/projects/open")).toBe(false);
  });

  it("explains what to check when K-Stack is not found", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    render(<KStackAgentPanel workspace={ws} />);
    await userEvent.click(screen.getByRole("button", { name: "Connect to K-Stack on this PC" }));
    expect(await screen.findByText("K-Stack did not answer on this PC.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("K-Stack stage: licensed modules and diagnostic ports", () => {
  it("configures only the licensed BSW modules, and nothing without a licence", async () => {
    expect(licensedModules(["Mcu", "Can", "Dcm"], null).modules).toEqual(["Mcu", "Can", "Dcm"]);
    expect(licensedModules(["Mcu", "Can", "Dcm"], { valid: true, modules: { dcm: "not-licensed", Can: { state: "evaluation" } } }))
      .toEqual({ modules: ["Mcu", "Can"], left: ["Dcm"], why: "not licensed on this PC" });
    expect(licensedModules(["Mcu"], { valid: false, headline: "Licence expired" })).toEqual({ modules: [], left: ["Mcu"], why: "Licence expired" });

    window.localStorage.setItem("kstack.agent.token", "t");
    fakeFetch((c) => (c.url === "/api/license" ? json({ valid: true, modules: { CanIf: "not-licensed" } })
      : c.url === "/api/projects" ? json({ project: { id: "k1", name: "VCU", part: "TC4D7", modules: ["Mcu", "Can"], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" } }, 201)
        : c.url.endsWith("/validate") ? json({ errors: 0, warnings: 0, infos: 0, findings: [] }) : json({ log: [] })));
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    expect(calls.find((c) => c.url === "/api/projects" && c.method === "POST")!.body).toMatchObject({ modules: ["Mcu", "Can"] });
    expect(run.steps[0].detail).toContain("Left out, not licensed on this PC: CanIf.");
    expect(run.steps.some((s) => s.name === "Generate")).toBe(false);          // generated only on the engineer's click

    calls.length = 0;
    fakeFetch((c) => (c.url === "/api/license" ? json({ valid: false, headline: "No licence" }) : json({ log: [] })));
    const none = await buildInKStack(new KStackAgent(), ws, () => undefined, false);
    expect(none.steps).toEqual([{ name: "Project", ok: false, detail: "Nothing was configured: No licence. Renew or activate the licence in K-Stack, then start again." }]);
    expect(calls.some((c) => c.url === "/api/projects")).toBe(false);
  });

  it("connects each Dem event and Dcm DID to the feature SWC it belongs to", () => {
    const plan: SwcPlan = { interfaces: [], findings: [], components: [
      { Name: "PowerMode_SWC", Provides: [{ Name: "VCU_MCU_EnaReq" }], Requires: [{ Name: "BMS_ContactorSts" }], Runnables: [] },
      { Name: "Immobilizer_SWC", Provides: [{ Name: "IMM_Unlocked" }], Requires: [{ Name: "SKM_AuthResp" }], Runnables: [] },
    ] } as unknown as SwcPlan;
    const out = diagnosticOps(plan, {
      interfaces: [{ name: "DataServices_DID_ImmobilizerStatus", operations: [{ name: "ReadData" }] }] as never,
      components: [{ name: "PowerMode_SWC", ports: [] }, { name: "Immobilizer_SWC", ports: [] }],
      servicePorts: [
        { name: "svc:Dem.Event_BMS_Contactor_Fault", direction: "Provide", interface: "DiagnosticMonitor" },
        { name: "svc:Dcm.DataServices_DID_ImmobilizerStatus", direction: "Require", interface: "DataServices_DID_ImmobilizerStatus" },
        { name: "svc:Dem.Event_Unknown_Thing", direction: "Provide", interface: "DiagnosticMonitor" },
        { name: "svc:IoHwAb.P_HW_KL15_In", direction: "Provide", interface: "IoHwAb_DigitalInput" },
      ],
    });
    expect(out.ops).toEqual([
      { op: "port.add", swc: "PowerMode_SWC", name: "Dem_Event_BMS_Contactor_Fault", direction: "Require", interface: "DiagnosticMonitor" },
      { op: "connect", provide: "svc:Dem.Event_BMS_Contactor_Fault", require: "PowerMode_SWC.Dem_Event_BMS_Contactor_Fault" },
      { op: "port.add", swc: "Immobilizer_SWC", name: "Dcm_DataServices_DID_ImmobilizerStatus", direction: "Provide", interface: "DataServices_DID_ImmobilizerStatus" },
      { op: "connect", provide: "Immobilizer_SWC.Dcm_DataServices_DID_ImmobilizerStatus", require: "svc:Dcm.DataServices_DID_ImmobilizerStatus" },
      { op: "runnable.add", swc: "Immobilizer_SWC", name: "Immobilizer_Dcm_DataServices_DID_ImmobilizerStatus_ReadData", trigger: "OperationInvokedEvent",
        port: "Dcm_DataServices_DID_ImmobilizerStatus", element: "ReadData" },
    ]);
    expect([out.dem, out.dcm]).toEqual([1, 1]);
    expect(out.open).toEqual(["svc:Dem.Event_Unknown_Thing: no SWC fits by name, connect it in K-Stack"]);
  });
});
