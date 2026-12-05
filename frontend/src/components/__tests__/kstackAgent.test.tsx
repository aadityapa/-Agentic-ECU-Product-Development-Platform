import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KStackAgent, buildInKStack } from "../../api/kstackAgent";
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
type Call = { url: string; method: string; body?: any; auth?: string; space?: string };
const calls: Call[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function fakeFetch(agent: (c: Call) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit & { targetAddressSpace?: string } = {}) => {
    if (url.endsWith("/agent-ops")) return json(plan);                                                    // the pin and peripheral setup from AI Studio
    if (url.startsWith("/api/projects/")) return new Response(new Uint8Array([66, 79]), { status: 200 });   // the file from AI Studio
    const c: Call = { url: url.replace("http://127.0.0.1:5085", ""), method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init.headers as Record<string, string>)?.Authorization, space: init.targetAddressSpace };
    calls.push(c);
    return agent(c);
  }));
}

beforeEach(() => { plan = { modules: [], operations: [], truncated: false, linNad: "" }; calls.length = 0; window.localStorage.clear(); vi.unstubAllGlobals(); });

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
    expect(calls.map((c) => `${c.method} ${c.url}`).filter((c) => !c.includes("/tree") && !c.includes("/candidates"))).toEqual(["POST /api/projects",
      "POST /api/projects/k9/networks", "POST /api/projects/k9/diagnostics", "POST /api/projects/k9/validate", "POST /api/projects/k9/generate"]);
    expect(calls[0].body).toMatchObject({ name: "VCU", part: "TC4D7XP", modules: ["Mcu", "Can", "CanIf"], ecuNode: "VCU" });
    expect(calls[1].body).toMatchObject({ name: "Body", channel: "CAN0", node: "VCU", database: { fileName: "Body.dbc", contentBase64: btoa("BO") } });
    expect(calls.every((c) => c.auth === "Bearer tok-1")).toBe(true);
    expect(run.steps.map((s) => [s.name, s.ok])).toEqual([["Project", true], ["Pins and peripherals", true], ["Network CAN0", true], ["Diagnostics", true], ["Validate", false], ["Generate", false]]);
    expect(run.steps[5].detail).toContain("1 module(s) generated, 1 not: LinTp");
    expect(window.localStorage.getItem("kstack.agent.project.p1")).toBe("k9");      // the same K-Stack project next time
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
      ["Diagnostics", "done"], ["Validate", "done"], ["Generate", "done"]]);
    expect([...new Set(seen.map((s) => s.current).filter(Boolean))]).toEqual(["Project", "Pins and peripherals", "Network CAN0", "Diagnostics", "Validate", "Generate"]);
    expect(seen.some((s) => /Sending settings 1 to 1 of 1 \(Port\)/.test(s.note))).toBe(true);
    expect(seen.some((s) => /K-Stack imports Body\.dbc for node VCU/.test(s.note))).toBe(true);
    const pct = seen.map((s) => s.percent);
    expect(pct.every((p, i) => i === 0 || p >= pct[i - 1] - 6)).toBe(true);              // it moves forward
    expect(run.progress!.percent).toBe(100);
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
    await userEvent.click(await within(panel).findByRole("button", { name: "Create, configure and generate in K-Stack" }));
    const done = await within(panel).findByRole("list", { name: "What was done in K-Stack on this PC" });
    expect(done).toHaveTextContent(/Generate\s*Done\s*1 module\(s\) generated\./);
    const bar = within(panel).getByRole("progressbar", { name: "Work in K-Stack" });
    expect(bar).toHaveAttribute("aria-valuenow", "100");
    expect(within(panel).getByText(/Finished: all \d+ steps done/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Download the generated code (zip)" })).toBeInTheDocument();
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
    const go = within(panel).getByRole("button", { name: "Create, configure and generate in K-Stack" });
    expect(go).toBeDisabled();                                                                      // LFBGA292 is not one of them: choose first
    await userEvent.selectOptions(pkg, "BGA292");
    await userEvent.click(go);
    await within(panel).findByRole("list", { name: "What was done in K-Stack on this PC" });
    expect(calls.find((c) => c.url === "/api/projects" && c.method === "POST")!.body).toMatchObject({ part: "TC4D7", package: "BGA292", modules: ["Mcu", "Port", "Can", "CanIf"] });

    // "Other": a dialog asks for the package; without it in K-Stack the project is made without device and MCAL
    calls.length = 0;
    await userEvent.selectOptions(within(panel).getByLabelText("Device package"), "__other__");
    await userEvent.click(within(panel).getByRole("button", { name: "Configure and generate again" }));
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

  it("explains what to check when K-Stack is not found", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    render(<KStackAgentPanel workspace={ws} />);
    await userEvent.click(screen.getByRole("button", { name: "Connect to K-Stack on this PC" }));
    expect(await screen.findByText("K-Stack did not answer on this PC.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
