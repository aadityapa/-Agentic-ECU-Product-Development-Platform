import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestEnvPage } from "../TestEnv/TestEnvPage";
import type { TestEnvView, TestTool, VbsView } from "../../api/testEnvClient";
import { reportOf } from "../../api/vbsTransport";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "Truck ABS" } as unknown as Project;
const BRIDGE = "http://127.0.0.1:5088";

beforeEach(() => { try { window.localStorage.clear(); } catch { /* no storage */ } });
afterEach(() => vi.unstubAllGlobals());

const vehsim = (over: Partial<TestTool> = {}): TestTool => ({
  id: "vehsim", label: "VEH-SIM (Karnex VBS)", found: true, path: "C:/Program Files/Karnex/Karnex VBS/KarnexVbs.exe", version: "2.3.1",
  rangeText: "1.0 – 9.99", status: "ok", license: { state: "licensed", text: "Pro" }, driver: null, agent: true,
  vbs: { reachable: true, via: "http", widgets: [], running: false, error: null },
  interfaces: [{ id: "vbs:virtual", label: "Virtual bus (no hardware, desk run)", ports: [{ id: "Virtual CAN1", kinds: ["CAN", "CAN FD"], hardware: "virtual" }] }],
  ...over,
});

const vbsView = (over: Partial<VbsView> = {}): VbsView => ({
  route: "backend", reachable: true, via: "http", port: 5087, token: { set: true, source: "AI Studio", last4: "1234" },
  bridge: { port: 5088, origins: ["https://aistudio.karnexgroup.com", "http://localhost:4114"], reported: "" },
  status: null, project: "", folder: "", at: "", lastVia: "", report: null, kept: [], yours: [], notes: [], failed: [],
  smoke: { network: "CAN0", message: "ESC_Status", signal: "ESC_YawRate", value: 0 },
  command: "vbs call project_create @vbs_project_create.json", createFile: "/api/projects/p1/test-env/vbs/project-create.json",
  ...over,
});

const view = (over: Partial<TestEnvView> = {}, vbs: Partial<VbsView> = {}): TestEnvView => ({
  settings: { tool: "vehsim", interface: "vbs:virtual", hil: null, hilSystem: "" },
  tools: [vehsim()], tool: vehsim(), locked: false, lockReasons: [],
  ecus: [{ key: "CAN0|ESC", name: "ESC", channel: "CAN0", kind: "CAN", databases: ["Vehicle_CAN.dbc"], dut: false, role: "simulate", sends: 1 }],
  counts: { ecus: 1, simulated: 1, real: 0 },
  channels: { interface: "vbs:virtual", interfaces: vehsim().interfaces, noPort: [], channels: [
    { name: "CAN0", kind: "CAN", bitrate: 500000, dataBitrate: null, databases: ["Vehicle_CAN.dbc"], ecus: ["ESC"], port: "Virtual CAN1", how: "auto",
      options: ["Virtual CAN1"], free: true, note: "" }] },
  project: { folder: "C:/store/Truck ABS/05_TestEnv/VEH-SIM", exists: false, files: 0, at: "", blockers: [] },
  hil: { available: null, systems: [], mapping: null, note: "" }, hosted: false, scannedAt: "", todo: "",
  vbs: vbsView(vbs), ...over,
});

type Handler = (body: unknown) => unknown | { __status: number; body: unknown };

function serve(routes: Record<string, Handler>) {
  const calls: { key: string; body: unknown; headers: Record<string, string> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url).split("?")[0]}`;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ key, body, headers: (init?.headers ?? {}) as Record<string, string> });
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ detail: `no route ${key}` }), { status: 404, headers: { "Content-Type": "application/json" } });
    const out = h(body) as { __status?: number; body?: unknown };
    const status = out && typeof out === "object" && "__status" in out ? out.__status! : 200;
    const data = out && typeof out === "object" && "__status" in out ? out.body : out;
    return new Response(status === 204 ? null : JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}

const ok = (tool: string, result: unknown = {}) => ({ ok: true, tool, result });

describe("Karnex VBS in the Test Environment tab", () => {
  it("local studio: goes through the backend and never calls the bridge", async () => {
    const created = view({ project: { folder: "C:/store/Truck ABS/05_TestEnv/VEH-SIM", exists: true, files: 6, at: "now", blockers: [] } },
      { project: "C:/store/Truck ABS/05_TestEnv/VEH-SIM/Truck_ABS.kvbs", report: { ok: true, errors: 0, warnings: 1, items: [{ severity: "warning", code: "", message: "CAN0 runs on virtual hardware", where: "" }] } });
    const calls = serve({
      "GET /api/projects/p1/test-env": () => view(),
      "POST /api/projects/p1/test-env/vbs/run": () => ({ ok: true, failed: [], report: created.vbs!.report, view: created, results: [], files: null }),
    });
    render(<TestEnvPage project={project} />);
    await screen.findByTestId("vbs-card");
    expect(screen.getByTestId("vbs-route")).toHaveTextContent("Through AI Studio · vbs http on 127.0.0.1:5087");
    await userEvent.click(screen.getByRole("button", { name: "Create in VBS" }));
    expect(await screen.findByText("CAN0 runs on virtual hardware")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update in VBS" })).toBeEnabled();
    expect(calls.some((c) => c.key === "POST /api/projects/p1/test-env/vbs/run" && (c.body as { action: string }).action === "project")).toBe(true);
    expect(calls.some((c) => c.key.includes("127.0.0.1"))).toBe(false);
  });

  it("hosted site: detection, project files and calls go through the Bench Bridge", async () => {
    window.localStorage.setItem("karnex.benchbridge.token", "tok");
    const hosted = view({ hosted: true, locked: true, lockReasons: ["VEH-SIM cannot be checked from here."], tool: vehsim({ status: "unknown", vbs: null }) },
      { route: "bridge", reachable: false, via: "", token: null });
    const opened = view({ hosted: true }, { route: "bridge", reachable: false, via: "", token: null });
    const done = view({ hosted: true }, { route: "bridge", reachable: false, token: null, project: "C:\\Bench\\Truck ABS\\05_TestEnv\\VEH-SIM\\Truck_ABS.kvbs", lastVia: "bridge",
      report: { ok: false, errors: 1, warnings: 0, items: [{ severity: "error", code: "PANEL-2", message: "unknown variable", where: "" }] } });
    const tools: string[] = [];
    const tool = (name: string, result: unknown) => (b: unknown) => { tools.push(name); return typeof result === "function" ? (result as (x: unknown) => unknown)(b) : result; };
    const calls = serve({
      "GET /api/projects/p1/test-env": () => hosted,
      [`GET ${BRIDGE}/api/hello`]: () => ({ product: "Karnex Bench Bridge", version: "1.0.0", api: 1, paired: true, vbs: { reachable: true, via: "http", port: 5087 } }),
      [`POST ${BRIDGE}/vbs/tools/vbs_info`]: tool("vbs_info", ok("vbs_info", { version: "2.3.1" })),
      [`POST ${BRIDGE}/vbs/tools/hardware_list`]: tool("hardware_list", ok("hardware_list", { hardware: [] })),
      "PUT /api/projects/p1/test-env/vbs/detected": () => opened,
      "GET /api/projects/p1/test-env/vbs/bundle": () => ({ project: "Truck ABS", kvbs: "Truck_ABS.kvbs", files: [{ path: "Databases/Vehicle_CAN.dbc", base64: "QlVf" }] }),
      [`POST ${BRIDGE}/files`]: () => ({ ok: true, folder: "C:\\Bench\\Truck ABS\\05_TestEnv\\VEH-SIM", written: ["Databases/Vehicle_CAN.dbc"], kept: [], refused: [] }),
      [`POST ${BRIDGE}/vbs/tools/project_get`]: tool("project_get", { __status: 404, body: { ok: false, tool: "project_get", error: { code: "not_found", message: "No such project" } } }),
      "POST /api/projects/p1/test-env/vbs/plan": () => ({ action: "project", project: "C:\\Bench\\Truck ABS\\05_TestEnv\\VEH-SIM\\Truck_ABS.kvbs", folder: "C:\\Bench",
        ops: [{ tool: "project_create", arguments: { name: "Truck_ABS" }, why: "", key: "" }],
        after: [{ tool: "project_validate", arguments: { project: "x" }, why: "", key: "" }], reloadGui: true, notes: [], kept: [], yours: [] }),
      [`POST ${BRIDGE}/vbs/tools/project_create`]: tool("project_create", ok("project_create", { path: "x" })),
      [`POST ${BRIDGE}/vbs/tools/project_validate`]: tool("project_validate", ok("project_validate", { errors: [{ code: "PANEL-2", message: "unknown variable" }] })),
      [`POST ${BRIDGE}/vbs/tools/gui_status`]: tool("gui_status", ok("gui_status", { running: false })),
      "POST /api/projects/p1/test-env/vbs/record": () => ({ ok: true, failed: [], report: done.vbs!.report, view: done }),
    });
    render(<TestEnvPage project={project} />);
    expect(await screen.findByTestId("bridge-status")).toHaveTextContent("Paired");
    await waitFor(() => expect(calls.some((c) => c.key === "PUT /api/projects/p1/test-env/vbs/detected")).toBe(true));
    expect(screen.getByTestId("vbs-route")).toHaveTextContent("Through the Karnex Bench Bridge · 127.0.0.1:5088");
    expect(screen.getByTestId("vbs-offline")).toHaveTextContent("vbs call project_create @vbs_project_create.json");
    await userEvent.click(await screen.findByRole("button", { name: "Create in VBS" }));
    expect(await screen.findByText("unknown variable")).toBeInTheDocument();
    expect(tools).toEqual(["vbs_info", "hardware_list", "project_get", "project_create", "project_validate", "gui_status"]);
    const bridgeCalls = calls.filter((c) => c.key.includes(BRIDGE));
    expect(bridgeCalls.every((c) => c.key.endsWith("/api/hello") || c.headers.Authorization === "Bearer tok")).toBe(true);
    const plan = calls.find((c) => c.key === "POST /api/projects/p1/test-env/vbs/plan")!.body as { folder: string; current: unknown };
    expect(plan.folder).toBe("C:\\Bench\\Truck ABS\\05_TestEnv\\VEH-SIM");
    expect(plan.current).toBeNull();
    const rec = calls.find((c) => c.key === "POST /api/projects/p1/test-env/vbs/record")!.body as { results: { tool: string; via: string }[] };
    expect(rec.results.map((r) => r.tool)).toEqual(["project_create", "project_validate"]);
    expect(calls.some((c) => c.key.startsWith("POST /api/test-env/vbs/call") || c.key.endsWith("/vbs/run"))).toBe(false);
  });

  it("hosted site: VbsAgent first — hello reported, pairing, files and calls straight to VEH-SIM's agent", async () => {
    const AGENT = "http://127.0.0.1:5087";
    const hello = { product: "Karnex VBS", agent: "VbsAgent", version: "1.0.51", automationVersion: "1.0.0", api: 1, paired: false, licensed: true,
      license: { valid: true, edition: "Pro", daysRemaining: 30, headline: "Pro (30 days left)" }, gui: { running: false } };
    let paired = false;
    const hosted = view({ hosted: true, locked: true, tool: vehsim({ status: "unknown", vbs: null }) }, { route: "bridge", reachable: false, via: "", token: null });
    const opened = view({ hosted: true, project: { folder: "C:\\KX\\Truck ABS\\05_TestEnv\\VEH-SIM", exists: false, files: 0, at: "", blockers: [] } },
      { route: "bridge", reachable: false, via: "", token: null });
    const done = view({ hosted: true }, { route: "bridge", reachable: false, token: null, project: "C:\\KX\\Truck ABS\\05_TestEnv\\VEH-SIM\\Truck_ABS.kvbs", lastVia: "agent" });
    const tools: string[] = [];
    const tool = (name: string, result: unknown) => () => { tools.push(name); return result; };
    const calls = serve({
      "GET /api/projects/p1/test-env": () => hosted,
      [`GET ${AGENT}/api/hello`]: () => ({ ...hello, paired }),
      [`POST ${AGENT}/api/pair`]: () => ({ pairingId: "p-9", code: "481516" }),
      [`GET ${AGENT}/api/pair/p-9`]: () => { paired = true; return { status: "approved", token: "agent-tok" }; },
      [`POST ${AGENT}/tools/hardware_list`]: tool("hardware_list", ok("hardware_list", { hardware: [] })),
      "PUT /api/projects/p1/test-env/vbs/detected": () => opened,
      "GET /api/projects/p1/test-env/vbs/bundle": () => ({ project: "Truck ABS", kvbs: "Truck_ABS.kvbs", files: [{ path: "README.md", base64: "aGk=" }] }),
      [`POST ${AGENT}/api/files`]: () => ({ written: ["README.md"], kept: [], refused: [] }),
      [`POST ${AGENT}/tools/project_get`]: tool("project_get", { __status: 404, body: { ok: false, tool: "project_get", error: { code: "not_found", message: "No such project" } } }),
      "POST /api/projects/p1/test-env/vbs/plan": () => ({ action: "project", project: "x", folder: "C:\\KX", ops: [{ tool: "project_create", arguments: {}, why: "", key: "" }],
        after: [], reloadGui: false, notes: [], kept: [], yours: [] }),
      [`POST ${AGENT}/tools/project_create`]: tool("project_create", ok("project_create", { path: "x" })),
      "POST /api/projects/p1/test-env/vbs/record": () => ({ ok: true, failed: [], report: null, view: done }),
      [`DELETE ${AGENT}/api/pair`]: () => ({ ok: true }),
    });
    render(<TestEnvPage project={project} />);
    expect(await screen.findByTestId("agent-status")).toHaveTextContent("Not paired");
    expect(screen.getByTestId("agent-hello")).toHaveTextContent("VEH-SIM 1.0.51 (automation 1.0.0) · licence Pro (30 days left)");
    expect(screen.getByTestId("vbs-route")).toHaveTextContent("Through VEH-SIM's agent · 127.0.0.1:5087");
    expect(screen.queryByTestId("bridge")).toBeNull();                       // the bridge's set-up only when VbsAgent is not usable
    const first = calls.find((c) => c.key === "PUT /api/projects/p1/test-env/vbs/detected")!.body as { info: { version: string }; via: string };
    expect(first).toMatchObject({ via: "VbsAgent", info: { version: "1.0.51" } });

    await userEvent.click(screen.getByRole("button", { name: "Pair with VEH-SIM" }));
    await waitFor(() => expect(screen.getByTestId("agent-status")).toHaveTextContent("Paired"));
    expect(window.localStorage.getItem("karnex.vbsagent.token")).toBe("agent-tok");
    expect(tools).toEqual(["hardware_list"]);

    await userEvent.click(await screen.findByRole("button", { name: "Create in VBS" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/projects/p1/test-env/vbs/record")).toBe(true));
    const files = calls.find((c) => c.key === `POST ${AGENT}/api/files`)!;
    expect((files.body as { folder: string }).folder).toBe("C:\\KX\\Truck ABS\\05_TestEnv\\VEH-SIM");
    expect(files.headers.Authorization).toBe("Bearer agent-tok");
    expect(tools).toEqual(["hardware_list", "project_get", "project_create"]);
    expect(calls.some((c) => c.key.includes("127.0.0.1:5088"))).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Forget this PC" }));
    await waitFor(() => expect(window.localStorage.getItem("karnex.vbsagent.token")).toBeNull());
    expect(calls.some((c) => c.key === `DELETE ${AGENT}/api/pair`)).toBe(true);
  });

  it("hosted site: an old VbsAgent says so and the Bench Bridge set-up shows", async () => {
    serve({
      "GET /api/projects/p1/test-env": () => view({ hosted: true }, { route: "bridge", reachable: false, token: null }),
      "GET http://127.0.0.1:5087/api/hello": () => ({ __status: 403, body: { error: { code: "forbidden", message: "Browser requests are not accepted." } } }),
    });
    render(<TestEnvPage project={project} />);
    expect(await screen.findByTestId("agent-status")).toHaveTextContent("Too old for browser access");
    expect(screen.getByTestId("agent-old")).toHaveTextContent("update VEH-SIM");
    expect(await screen.findByTestId("bridge-status")).toHaveTextContent("Not installed");
  });

  it("hosted site without the bridge: setup steps and the offline file", async () => {
    serve({ "GET /api/projects/p1/test-env": () => view({ hosted: true }, { route: "bridge", reachable: false, token: null }) });
    render(<TestEnvPage project={project} />);
    expect(await screen.findByTestId("bridge-status")).toHaveTextContent("Not installed");
    expect(screen.getByText(/setup-bench-bridge.bat/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create in VBS" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "download vbs_project_create.json" })).toHaveAttribute("href", "/api/projects/p1/test-env/vbs/project-create.json");
  });

  it("shows VBS's error code, message and hint, and the Start / Stop state", async () => {
    const withProject = view({}, { project: "C:/b/Truck_ABS.kvbs" });
    let licensed = false;
    serve({
      "GET /api/projects/p1/test-env": () => withProject,
      "POST /api/test-env/vbs/call": (b) => {
        const { tool } = b as { tool: string };
        if (tool === "simulation_start" && !licensed) return { ok: false, tool, error: { code: "not_licensed", message: "Simulation needs a licence.", hint: "Put licensing.dat beside vbs.exe." } };
        if (tool === "simulation_start") return ok(tool, { mode: "headless" });
        if (tool === "simulation_status") return ok(tool, { running: true, mode: "headless" });
        if (tool === "simulation_stop") return ok(tool, { framesSent: 120, durationSeconds: 4.2 });
        if (tool === "simulation_set_signal") return ok(tool);
        if (tool === "simulation_read_signals") return ok(tool, { signals: [{ network: "CAN0", message: "ESC_Status", signal: "ESC_YawRate", value: 0 }] });
        return ok(tool);
      },
    });
    render(<TestEnvPage project={project} />);
    await userEvent.click(await screen.findByRole("button", { name: "Start simulation" }));
    const err = await screen.findByTestId("vbs-error");
    expect(err).toHaveTextContent("not_licensed");
    expect(err).toHaveTextContent("Simulation needs a licence.");
    expect(err).toHaveTextContent("Put licensing.dat beside vbs.exe.");
    licensed = true;
    await userEvent.click(screen.getByRole("button", { name: "Start simulation" }));
    expect(await screen.findByTestId("sim-state")).toHaveTextContent("Running");
    expect(screen.queryByTestId("vbs-error")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Smoke check" }));
    expect(await screen.findByTestId("vbs-note")).toHaveTextContent("Smoke check passed");
    await userEvent.click(screen.getByRole("button", { name: "Stop simulation" }));
    expect(await screen.findByTestId("sim-state")).toHaveTextContent("Stopped");
    expect(screen.getByTestId("sim-stats")).toHaveTextContent("framesSent 120");
    expect(screen.getByRole("button", { name: "Start simulation" })).toBeEnabled();
  });

  it("reads a validation report", () => {
    expect(reportOf({ validation: { errors: [{ code: "E1", message: "bad" }], warnings: ["w"] } })).toMatchObject({ ok: false, errors: 1, warnings: 1 });
    expect(reportOf({ ok: true, issues: [] })).toEqual({ ok: true, errors: 0, warnings: 0, items: [] });
  });
});
