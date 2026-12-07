import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestEnvPage } from "../TestEnv/TestEnvPage";
import type { TestEnvView, TestTool } from "../../api/testEnvClient";
import type { Project } from "../../types/project";

afterEach(() => vi.unstubAllGlobals());

const project = { id: "p1", name: "Truck ABS" } as unknown as Project;

const canoe = (over: Partial<TestTool> = {}): TestTool => ({
  id: "canoe", label: "Vector CANoe", found: true, path: "C:/Vector CANoe 17/Exec64/CANoe64.exe", version: "17.3", rangeText: "15.0 – 18.99",
  status: "ok", license: { state: "unknown", text: "Checked by CANoe when it starts." }, driver: { label: "Vector XL Driver Library", found: true, path: "" },
  interfaces: [{ id: "vn1610", label: "Vector VN1610 (2 CAN FD)", ports: [{ id: "CAN 1", kinds: ["CAN", "CAN FD"] }] }], ...over,
});

const view = (over: Partial<TestEnvView> = {}): TestEnvView => ({
  settings: { tool: "canoe", interface: "vn1610", hil: null, hilSystem: "" },
  tools: [canoe(), { ...canoe(), id: "vehsim", label: "VEH-SIM", found: false, status: "missing", version: "", path: "" }],
  tool: canoe(), locked: false, lockReasons: [],
  ecus: [
    { key: "CAN0|ABS", name: "ABS", channel: "CAN0", kind: "CAN", databases: ["Vehicle_CAN.dbc"], dut: true, role: "real", sends: 1 },
    { key: "CAN0|ESC", name: "ESC", channel: "CAN0", kind: "CAN", databases: ["Vehicle_CAN.dbc"], dut: false, role: "simulate", sends: 1 },
  ],
  counts: { ecus: 2, simulated: 1, real: 1 },
  channels: { interface: "vn1610", interfaces: canoe().interfaces, noPort: [], channels: [
    { name: "CAN0", kind: "CAN", bitrate: 500000, dataBitrate: null, databases: ["Vehicle_CAN.dbc"], ecus: ["ABS", "ESC"], port: "CAN 1", how: "auto",
      options: ["CAN 1"], free: true, note: "" }] },
  project: { folder: "C:/store/Truck ABS/05_TestEnv/CANoe", exists: false, files: 0, at: "", blockers: [] },
  hil: { available: null, systems: [{ id: "vt", label: "Vector VT System", modules: [] }], mapping: null, note: "" },
  hosted: false, scannedAt: "", todo: "",
  ...over,
});

const mapping = {
  rows: [{ signal: "HW_BrakeSw", kind: "di", type: "Digital in", need: ["digital_stim"], pins: "X1.3", min: 0, max: null, unit: "V", load: null,
    options: [{ id: "VT2516/1", label: "VT2516 ch 1", type: "digital_stim" }], channel: "VT2516/1", channelType: "digital_stim",
    control: "HIL I/O: HW_BrakeSw (switch)", status: "mapped" as const }],
  mapped: 1, total: 1, system: "vt", systemLabel: "Vector VT System",
};

function serve(routes: Record<string, (body: unknown) => unknown>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url).split("?")[0]}`;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ key, body });
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ detail: `no route ${key}` }), { status: 404 });
    return new Response(JSON.stringify(h(body)), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}

describe("Test Environment & HIL tab", () => {
  it("shows the five steps and the tool's detection", async () => {
    serve({ "GET /api/projects/p1/test-env": () => view() });
    render(<TestEnvPage project={project} />);
    await screen.findByTestId("test-env");
    expect(screen.getByRole("heading", { name: "Test Environment & HIL" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").slice(0, 5).map((li) => li.textContent)).toEqual(
      ["✓Tool", "✓ECUs on the bench", "3Create project", "✓Channels", "5HIL"]);
    expect(screen.getByText("Supported", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create project" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Build CANoe configuration" })).toBeDisabled();   // no project yet
    expect(screen.getByText("ECU under test", { exact: false, selector: "span" })).toBeInTheDocument();
  });

  it("locks steps 2 to 5 when the tool is missing", async () => {
    const missing = canoe({ found: false, status: "missing", version: "", path: "" });
    serve({ "GET /api/projects/p1/test-env": () => view({ tool: missing, locked: true,
      lockReasons: ["Vector CANoe is not installed (or not found: use Set path)."] }) });
    render(<TestEnvPage project={project} />);
    await screen.findByTestId("test-env");
    expect(screen.getByText(/Locked: Vector CANoe is not installed/)).toBeInTheDocument();
    for (const n of [2, 3, 4, 5]) expect(screen.getByTestId(`step-${n}`)).toHaveAttribute("data-state", "locked");
    expect(screen.getByRole("button", { name: "Create project" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Yes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
  });

  it("HIL Yes shows the mapping, No hides it", async () => {
    let current = view();
    const calls = serve({
      "GET /api/projects/p1/test-env": () => current,
      "PUT /api/projects/p1/test-env": (b) => {
        const body = b as { hil?: boolean };
        current = body.hil
          ? view({ settings: { ...current.settings, hil: true, hilSystem: "vt" }, hil: { ...current.hil, available: true, mapping, note: "" } })
          : view({ settings: { ...current.settings, hil: false }, hil: { ...current.hil, available: false, mapping: null, note: "No HIL: the hardware tests stay \"needs a tester\"." } });
        return current;
      },
    });
    render(<TestEnvPage project={project} />);
    await screen.findByTestId("test-env");
    expect(screen.queryByTestId("hil-mapping")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(await screen.findByTestId("hil-mapping")).toBeInTheDocument();
    expect(screen.getByText("· 1 of 1 mapped")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "HIL channel for HW_BrakeSw" })).toHaveValue("VT2516/1");
    expect(screen.getByRole("link", { name: "Wiring sheet (.xlsx)" })).toHaveAttribute("href", "/api/projects/p1/test-env/hil/wiring-sheet?format=xlsx");
    await userEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(screen.queryByTestId("hil-mapping")).not.toBeInTheDocument());
    expect(screen.getByTestId("hil-none")).toHaveTextContent("needs a tester");
    expect(calls.filter((c) => c.key === "PUT /api/projects/p1/test-env").map((c) => c.body)).toEqual([{ hil: true }, { hil: false }]);
  });

  it("previews the files an update would change and marks the edited ones kept", async () => {
    serve({
      "GET /api/projects/p1/test-env": () => view({ project: { folder: "C:/x", exists: true, files: 12, at: "2026-12-07T08:00:00", blockers: [] } }),
      "POST /api/projects/p1/test-env/create": () => ({ preview: true, folder: "C:/x", summary: { changed: 1, kept: 1, same: 10 },
        files: [{ path: "bench.json", status: "changed" }, { path: "Nodes/ESC.can", status: "kept", why: "edited by you" }] }),
    });
    render(<TestEnvPage project={project} />);
    await screen.findByTestId("test-env");
    await userEvent.click(screen.getByRole("button", { name: "Show changes" }));
    expect(await screen.findByText("Nodes/ESC.can")).toBeInTheDocument();
    expect(screen.getByText(/edited by you/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update project" })).toBeEnabled();
  });
});
