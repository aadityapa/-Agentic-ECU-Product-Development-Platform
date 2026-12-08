import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KStackAgent, buildInKStack, placedAliases } from "../../api/kstackAgent";
import { readKStack, requestSync, restoreKept, undecided, withoutKept, type SyncResult, type SyncState } from "../../api/kstackSync";
import type { ProjectWorkspace } from "../../api/workspaceClient";
import { KStackAgentPanel } from "../Wizard/KStackAgentPanel";
import { TitleBar } from "../TitleBar";
import type { Project } from "../../types/project";

const ws = { projectId: "p1", projectName: "VCU", device: { vendor: "Renesas", family: "RH850", part: "R7F", package: "" }, modules: ["Port"], dbcFiles: [] } as unknown as ProjectWorkspace;
const PIN = "Port/PortConfigSet/PortPin_P10_2";
const P83 = "Port/PortConfigSet/PortPin_P08_3";

type Call = { url: string; method: string; body?: any };
const agentCalls: Call[] = [];
const studioCalls: Call[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let syncState: SyncState;
let compareAnswer: () => SyncResult;
let plan: { modules: string[]; operations: object[]; truncated: boolean; linNad: string };
/** K-Stack's Port as the agent answers it. */
let kstack: Record<string, Record<string, string>>;

const state = (over: Partial<SyncState> = {}): SyncState => ({
  baseline: { takenAt: "2026-12-06T12:40:00Z", reason: "push", kstackProject: "k9", values: 3, findings: 2 },
  keep: {}, settings: { beforePush: true, onOpen: false, autoAdopt: false }, history: [{ at: "2026-12-06T12:40:00Z", kind: "push", note: "Baseline set after the push" }], last: null, ...over,
});
const result = (over: Partial<SyncResult> = {}): SyncResult => ({
  at: "2026-12-07T02:12:00Z", hasBaseline: true, baselineAt: "2026-12-06T12:40:00Z",
  summary: { edited: 2, conflicts: 1, resolved: 1, open: 1, new: 1, overwritten: 1 },
  changes: [
    { key: `${PIN}#PortPinMode`, module: "Port", path: PIN, field: "PortPinMode", kind: "parameter", change: "changed", before: "TAUD0_TO2", after: "GTM_TOM0_3",
      studio: "TAUD0_TO2", conflict: false, overwritten: true, kept: false, fixes: ["Mode TAUD0_TO2 is not available"] },
    { key: `${P83}#PortPinDirection`, module: "Port", path: P83, field: "PortPinDirection", kind: "parameter", change: "changed", before: "OUT", after: "IN",
      studio: "OUT_HIGH", conflict: true, overwritten: true, kept: false, fixes: [] },
  ],
  errors: [
    { severity: "Error", module: "Dio", path: "Dio/DioChannel_P08_3", field: "", rule: "dir", message: "P08_3 is an input now", status: "new" },
    { severity: "Warning", module: "Adc", path: "Adc/G", field: "Prio", rule: "p", message: "Shared priority", status: "open" },
    { severity: "Error", module: "Port", path: PIN, field: "PortPinMode", rule: "m", message: "Mode TAUD0_TO2 is not available", status: "resolved" },
  ],
  adopted: null, state: state(), ...over,
});

function fake() {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (url.startsWith("/api/")) {
      studioCalls.push({ url, method, body });
      if (url.endsWith("/kstack-sync")) return json(syncState);
      if (url.endsWith("/kstack-sync/compare")) { const r = compareAnswer(); r.state = { ...r.state, keep: syncState.keep }; syncState = r.state; return json(r); }
      if (url.endsWith("/kstack-sync/adopt")) { syncState = { ...syncState, keep: { [`${PIN}#PortPinMode`]: "GTM_TOM0_3" } }; return json({ adopted: 1, studio: 0, later: 1, keep: 1, state: syncState }); }
      if (url.endsWith("/kstack-sync/baseline")) return json(syncState);
      if (url.endsWith("/kstack-sync/settings")) { syncState = { ...syncState, settings: { ...syncState.settings, ...body } }; return json(syncState); }
      if (url.endsWith("/agent-ops")) return json(plan);
      if (url.endsWith("/agent-expect")) return json({ networks: [] });
      if (url.endsWith("/verify-hardware")) return json({ checked: 0, need: [], findings: [] });
      return json({ detail: "not here" }, 404);
    }
    const c: Call = { url: url.replace("http://127.0.0.1:5085", ""), method, body };
    agentCalls.push(c);
    const u = c.url;
    if (u === "/api/hello") return json({ product: "KStack", version: "2.0", api: 1, paired: true, licensed: true, features: ["bsw", "swc"] });
    if (u === "/api/devices") return json({ error: "no" }, 404);
    if (u === "/api/projects/k9" && method === "GET") return json({ id: "k9", name: "VCU", part: "R7F", modules: ["Port"], networks: [], workspace: "W", file: "W\\VCU.kpa", genFolder: "" });
    if (u.startsWith("/api/projects/k9/tree")) return json({ path: "Port", shortName: "Port", type: "Port", children: [
      { path: "Port/PortConfigSet", shortName: "PortConfigSet", type: "PortConfigSet", children: Object.keys(kstack).filter((p) => p.includes("PortPin")).map((p) => ({ path: p, shortName: p.split("/").pop(), type: "PortPin", children: [] })) }] });
    if (u.startsWith("/api/projects/k9/container")) {
      const path = decodeURIComponent(u.split("path=")[1]);
      if (!(path in kstack) && path.includes("/Com")) return json({ error: "No container at " + path }, 404);
      return json({ path, parameters: Object.entries(kstack[path] ?? {}).map(([name, value]) => ({ name, value })), references: path === PIN ? [{ name: "PortPinClockRef", target: "./KSTACK/Ecuc/Mcu/C0" }] : [] });
    }
    if (u === "/api/projects/k9/swc") return json({ components: [{ name: "Fold_SWC", generated: false }, { name: "IoHwAb", generated: true }] });
    if (u === "/api/projects/k9/swc/components/Fold_SWC") return json({ name: "Fold_SWC", category: "Application", ports: [{ name: "R_FoldReq", direction: "Require", interface: "If_FoldReq" }], runnables: [{ name: "Fold_10ms", trigger: "TimingEvent", period: 10 }] });
    if (u === "/api/projects/k9/swc/connectors") return json([{ provide: "Body_SWC.P_FoldReq", require: "Fold_SWC.R_FoldReq" }]);
    if (u.endsWith("/batch")) return json({ results: (body.operations as object[]).map((_, index) => ({ index, ok: true })) });
    if (u.endsWith("/validate")) return json({ errors: 1, warnings: 0, infos: 1, findings: [{ severity: "Error", module: "Dio", path: "Dio/DioChannel_P08_3", field: "", rule: "dir", message: "P08_3 is an input now" }, { severity: "Info", module: "Os", path: "", field: "", rule: "", message: "fyi" }] });
    if (u.endsWith("/generate")) return json({ success: true, output: "W\\gen", modules: [], log: [] });
    return json({ log: [] });
  }));
}

beforeEach(() => {
  vi.unstubAllGlobals(); window.localStorage.clear(); agentCalls.length = 0; studioCalls.length = 0;
  window.localStorage.setItem("kstack.agent.token", "tok");
  syncState = state(); compareAnswer = () => result();
  plan = { modules: ["Port"], truncated: false, linNad: "", operations: [
    { op: "set", path: PIN, name: "PortPinMode", value: "TAUD0_TO2" }, { op: "set", path: P83, name: "PortPinDirection", value: "OUT_HIGH" }] };
  kstack = { [PIN]: { PortPinMode: "GTM_TOM0_3" }, [P83]: { PortPinDirection: "IN" } };
  fake();
});

describe("Sync from K-Stack", () => {
  it("reads K-Stack back as one flat map: containers, parameters, references, own SWCs and connectors", async () => {
    const values = await readKStack(new KStackAgent(), "k9", ["Port"], true);
    expect(values).toMatchObject({
      "Port#": "Port", [`${PIN}#`]: "PortPin", [`${PIN}#PortPinMode`]: "GTM_TOM0_3", [`${PIN}#>PortPinClockRef`]: "./KSTACK/Ecuc/Mcu/C0",
      [`${P83}#PortPinDirection`]: "IN", "SWC/Fold_SWC#": "Application", "SWC/Fold_SWC#port:R_FoldReq": "Require If_FoldReq",
      "SWC/Fold_SWC#runnable:Fold_10ms": "TimingEvent 10 ms", "SWC/connector#Fold_SWC.R_FoldReq": "Body_SWC.P_FoldReq",
    });
    expect(Object.keys(values).some((k) => k.startsWith("SWC/IoHwAb"))).toBe(false);        // K-Stack's generated service component
    expect(agentCalls.every((c) => c.method === "GET")).toBe(true);                         // a sync only reads
  });

  it("leaves adopted values out of the push, and what still waits for a decision", () => {
    const ops = [{ op: "set", path: PIN, name: "PortPinMode", value: "X" }, { op: "ref", path: PIN, name: "R", target: "t" }, { op: "insert", parent: "Port", type: "T", name: "N" }];
    const out = withoutKept(ops, { [`${PIN}#PortPinMode`]: "GTM_TOM0_3", [`${PIN}#>R`]: "u" });
    expect(out.operations).toEqual([ops[2]]);
    expect(out.kept).toEqual([`${PIN}#PortPinMode`, `${PIN}#>R`]);
    expect(undecided(result()).map((c) => c.field)).toEqual(["PortPinMode", "PortPinDirection"]);
    expect(undecided(result({ changes: result().changes.map((c) => ({ ...c, conflict: false, kept: true })) }))).toEqual([]);
  });

  it("a push keeps adopted K-Stack values and sets the baseline from K-Stack afterwards", async () => {
    window.localStorage.setItem("kstack.agent.project.p1", "k9");
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false, undefined, undefined, { keep: { [`${PIN}#PortPinMode`]: "GTM_TOM0_3" } });
    const sent = agentCalls.filter((c) => c.url.endsWith("/batch")).flatMap((c) => c.body.operations);
    expect(sent).toEqual([{ op: "set", path: P83, name: "PortPinDirection", value: "OUT_HIGH" }]);
    expect(run.steps.find((s) => s.name === "Pins and peripherals")!.detail).toContain("1 value(s) adopted from your K-Stack edits were left as K-Stack has them");
    const base = studioCalls.find((c) => c.url.endsWith("/kstack-sync/baseline"))!;
    expect(base.body.kstackProject).toBe("k9");
    expect(base.body.values[`${PIN}#PortPinMode`]).toBe("GTM_TOM0_3");
    expect(base.body.findings).toEqual([expect.objectContaining({ message: "P08_3 is an input now" })]);       // infos left out
    expect(run.steps.find((s) => s.name === "Baseline")).toMatchObject({ ok: true });
  });

  it("syncs on the Review page: summary, error statuses, and the engineer's decisions adopted", async () => {
    window.localStorage.setItem("kstack.agent.project.p1", "k9");
    syncState = state({ settings: { beforePush: true, onOpen: true, autoAdopt: false } });
    render(<KStackAgentPanel workspace={ws} />);
    await userEvent.click(screen.getByRole("button", { name: "Connect to K-Stack on this PC" }));
    const sync = await screen.findByRole("region", { name: "Sync from K-Stack" });
    expect(await within(sync).findByText(/Synced with the K-Stack workspace/)).toBeInTheDocument();          // on connect, as set
    const compare = studioCalls.find((c) => c.url.endsWith("/kstack-sync/compare"))!;
    expect(compare.body.values[`${P83}#PortPinDirection`]).toBe("IN");
    const tiles = within(sync).getByLabelText("Sync summary").textContent;
    expect(tiles).toMatch(/Edited in K-Stack2.*Resolved1.*Still open1.*New1.*Conflicts1/);
    const table = within(sync).getByRole("table", { name: "Errors from K-Stack" });
    expect(within(table).getAllByRole("row").slice(1).map((r) => r.querySelector("td")!.textContent)).toEqual(["New", "Open", "Resolved"]);
    await userEvent.click(within(sync).getByRole("button", { name: /Resolved in K-Stack 1/ }));
    expect(within(table).getAllByRole("row")).toHaveLength(2);

    await userEvent.click(within(sync).getByRole("button", { name: "Review 2 changes" }));
    const dialog = screen.getByRole("dialog", { name: "What changed in K-Stack" });
    expect(within(dialog).getByRole("checkbox", { name: "Adopt PortPin_P10_2 · PortPinMode" })).toBeChecked();
    expect(within(dialog).getByText("1 error")).toBeInTheDocument();
    await userEvent.click(within(within(dialog).getByRole("radiogroup", { name: "Keep for PortPin_P08_3 · PortPinDirection" })).getByRole("radio", { name: "Studio" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Adopt as new baseline" }));
    const adopt = studioCalls.find((c) => c.url.endsWith("/kstack-sync/adopt"))!;
    expect(adopt.body.choices).toEqual({ [`${PIN}#PortPinMode`]: "kstack", [`${P83}#PortPinDirection`]: "studio" });
    expect(adopt.body.values[`${PIN}#PortPinMode`]).toBe("GTM_TOM0_3");
    expect(screen.queryByRole("dialog", { name: "What changed in K-Stack" })).not.toBeInTheDocument();
    expect(agentCalls.some((c) => c.method !== "GET" && !c.url.endsWith("/validate"))).toBe(false);          // nothing written to K-Stack

    await userEvent.click(within(sync).getByRole("checkbox", { name: /Adopt K-Stack edits without asking/ }));
    expect(studioCalls.find((c) => c.url.endsWith("/kstack-sync/settings"))!.body).toEqual({ autoAdopt: true });
  });

  it("syncs before a push and keeps K-Stack's edits when the engineer says so", async () => {
    window.localStorage.setItem("kstack.agent.project.p1", "k9");
    compareAnswer = () => result({ summary: { edited: 1, conflicts: 0, resolved: 1, open: 0, new: 0, overwritten: 1 }, changes: [result().changes[0]] });
    render(<KStackAgentPanel workspace={ws} />);
    await userEvent.click(screen.getByRole("button", { name: "Connect to K-Stack on this PC" }));
    await userEvent.click(await screen.findByRole("button", { name: "Configure and generate again" }).catch(() => screen.findByRole("button", { name: "Create, configure and generate in K-Stack" })));
    const pre = await screen.findByRole("dialog", { name: "Sync check before push" });
    expect(pre).toHaveTextContent("K-Stack has 1 edit the studio has not seen");
    expect(agentCalls.some((c) => c.url.endsWith("/batch"))).toBe(false);                                     // nothing pushed yet
    await userEvent.click(within(pre).getByRole("button", { name: "Continue" }));                              // keep K-Stack edits, then push
    await screen.findByText(/Finished/);
    const adopt = studioCalls.find((c) => c.url.endsWith("/kstack-sync/adopt"))!;
    expect(adopt.body.choices).toEqual({ [`${PIN}#PortPinMode`]: "kstack" });
    const sent = agentCalls.filter((c) => c.url.endsWith("/batch")).flatMap((c) => c.body.operations);
    expect(sent.map((o: { path: string }) => o.path)).toEqual([P83]);                                           // the adopted value was not sent over
  });

  it("the push waits for conflicts, and can push the studio's version anyway", async () => {
    window.localStorage.setItem("kstack.agent.project.p1", "k9");
    render(<KStackAgentPanel workspace={ws} />);
    await userEvent.click(screen.getByRole("button", { name: "Connect to K-Stack on this PC" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create, configure and generate in K-Stack" }));
    let pre = await screen.findByRole("dialog", { name: "Sync check before push" });
    expect(pre).toHaveTextContent("Conflicts with studio");
    await userEvent.click(within(pre).getByRole("button", { name: "Continue" }));                              // keep: the conflict is decided first
    expect(await screen.findByRole("dialog", { name: "What changed in K-Stack" })).toBeInTheDocument();
    expect(agentCalls.some((c) => c.url.endsWith("/batch"))).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Decide later" }));
    await userEvent.click(screen.getByRole("button", { name: "Create, configure and generate in K-Stack" }));
    pre = await screen.findByRole("dialog", { name: "Sync check before push" });
    await userEvent.click(within(pre).getByRole("radio", { name: /Push the studio's version anyway/ }));
    await userEvent.click(within(pre).getByRole("button", { name: "Continue" }));
    await screen.findByText(/Finished/);
    // the safe edit was adopted by the first Continue; the conflict gets the studio's value
    expect(agentCalls.filter((c) => c.url.endsWith("/batch")).flatMap((c) => c.body.operations)).toEqual([{ op: "set", path: P83, name: "PortPinDirection", value: "OUT_HIGH" }]);
  });

  it("knows where AI Studio's pins and channels went in K-Stack", () => {
    const raw = [{ op: "set", path: "Port/PortConfigSet/PortPin_HW_Fog", name: "PortPinMode", value: "A" },
      { op: "insert", parent: "Dio/DioConfig/DioPort_10", type: "DioChannel", name: "DioChannel_HW_Fog" },
      { op: "set", path: "Dio/DioConfig/DioPort_10/DioChannel_HW_Fog", name: "DioChannelId", value: "2" }] as never[];
    expect(placedAliases(raw, new Map([["PortPin_HW_Fog", PIN], ["PortPin_Same", "Port/PortConfigSet/PortPin_Same"]]),
      new Map([["DioChannel_HW_Fog", "Dio/DioConfig/DioPort_P10/DioChannel_HW_Fog"]]))).toEqual({
      "Port/PortConfigSet/PortPin_HW_Fog": PIN, "Dio/DioConfig/DioPort_10/DioChannel_HW_Fog": "Dio/DioConfig/DioPort_P10/DioChannel_HW_Fog" });
  });

  it("puts adopted values back after the imports: containers first, then values, references and connectors", async () => {
    const COM = "Com/ComConfig/ComIPdu_Diag";
    kstack = { [PIN]: { PortPinMode: "GTM_TOM0_3" } };           // the network import dropped ComIPdu_Diag
    const r = await restoreKept(new KStackAgent(), "k9", {
      [`${PIN}#PortPinMode`]: "GTM_TOM0_3",                       // still there: not sent
      [`${COM}#`]: "ComIPdu", [`${COM}#ComIPduSignalProcessing`]: "IMMEDIATE",
      [`${PIN}#>PortPinClockRef`]: "./KSTACK/Ecuc/Mcu/C1",
      "SWC/connector#Fold_SWC.R_FoldReq": "Mirror_SWC.P_FoldReq",
    });
    const bsw = agentCalls.find((c) => c.url.endsWith("/batch") && !c.url.includes("/swc/"))!.body.operations;
    expect(bsw).toEqual([
      { op: "insert", parent: "Com/ComConfig", type: "ComIPdu", name: "ComIPdu_Diag" },
      { op: "set", path: COM, name: "ComIPduSignalProcessing", value: "IMMEDIATE" },
      { op: "ref", path: PIN, name: "PortPinClockRef", target: "./KSTACK/Ecuc/Mcu/C1" },
    ]);
    expect(agentCalls.find((c) => c.url.endsWith("/swc/batch"))!.body.operations).toEqual([
      { op: "disconnect", require: "Fold_SWC.R_FoldReq" }, { op: "connect", provide: "Mirror_SWC.P_FoldReq", require: "Fold_SWC.R_FoldReq" }]);
    expect(r.restored).toHaveLength(4);
    expect(r.refused).toEqual([]);
  });

  it("a push with adopted values puts them back before Verify and sends the aliases with the baseline", async () => {
    window.localStorage.setItem("kstack.agent.project.p1", "k9");
    kstack = { [PIN]: { PortPinMode: "TAUD0_TO2" }, [P83]: { PortPinDirection: "IN" } };     // something changed it back
    const run = await buildInKStack(new KStackAgent(), ws, () => undefined, false, undefined, undefined, { keep: { [`${PIN}#PortPinMode`]: "GTM_TOM0_3" } });
    const names = run.steps.map((s) => s.name);
    expect(names.indexOf("Your K-Stack edits")).toBeLessThan(names.indexOf("Verify"));
    expect(run.steps.find((s) => s.name === "Your K-Stack edits")!.detail).toContain("1 adopted value(s) put back");
    expect(studioCalls.find((c) => c.url.endsWith("/kstack-sync/baseline"))!.body.aliases).toEqual({});
  });

  it("the project header offers Sync from K-Stack once the project was pushed on this PC, and the panel connects and syncs", async () => {
    const project = { id: "p1", name: "VCU", status: "draft", ecuType: null } as unknown as Project;
    const { unmount } = render(<TitleBar project={project} />);
    expect(screen.queryByRole("button", { name: "Sync from K-Stack" })).not.toBeInTheDocument();     // never pushed here
    unmount();
    window.localStorage.setItem("kstack.agent.project.p1", "k9");
    const tabs: string[] = [];
    render(<TitleBar project={project} onOpenTab={(t) => tabs.push(t)} />);
    await userEvent.click(screen.getByRole("button", { name: "Sync from K-Stack" }));
    expect(tabs).toEqual(["kstack"]);   // the K-Stack area (Sync is the specifications' sync since 2026-12-08)
    // the K-Stack panel comes on the page after the click: it takes the request, connects and syncs
    render(<KStackAgentPanel workspace={ws} />);
    const sync = await screen.findByRole("region", { name: "Sync from K-Stack" });
    expect(await within(sync).findByText(/Synced with the K-Stack workspace/)).toBeInTheDocument();
    expect(studioCalls.filter((c) => c.url.endsWith("/kstack-sync/compare"))).toHaveLength(1);
    // a second request while the panel is on the page
    requestSync("p1");
    await vi.waitFor(() => expect(studioCalls.filter((c) => c.url.endsWith("/kstack-sync/compare"))).toHaveLength(2));
  });
});
