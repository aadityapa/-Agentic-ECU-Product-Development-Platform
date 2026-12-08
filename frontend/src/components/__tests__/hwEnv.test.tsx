import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HwEnvArea } from "../HwEnv/HwEnvArea";
import type { HwEnvView } from "../../api/hwEnvClient";
import type { Project } from "../../types/project";

afterEach(() => vi.unstubAllGlobals());

const project = { id: "p1", name: "Truck ABS" } as unknown as Project;
const ROOT = "D:\\ECU Projects\\Truck ABS";

const view = (over: Partial<HwEnvView> = {}): HwEnvView => ({
  projectName: "Truck ABS", created: true, hosted: false, root: ROOT,
  configured: { configured: false, at: "", by: "" }, generatedAt: "", benchAt: "",
  settings: {
    edaTool: "kicad", edaVersion: "", edaLicense: "unknown", edaProject: "", hwFolder: `${ROOT}\\06_Hardware`,
    symbolLib: "", footprintLib: "", modelLib: "", partsSource: "karnex_then_distributor",
    automotiveOnly: true, needFootprint3d: true, secondSource: false,
    outline: "preset", outlinePreset: "", outlineFile: "", width: "120", height: "80", thickness: "1.6", layers: "4",
    copper: "2 oz outer / 1 oz inner", holes: "4 × M3", connectors: [{ name: "X1", kind: "connector", edge: "left", note: "23 hardwired signals", source: "Hardware architecture" }],
    dfmProfile: "Automotive standard", ipcClass: "3", minTrack: "0.15", minGap: "0.15", minDrill: "0.3", hvClearance: "",
    exports: ["gerber", "odb", "ipc2581", "bom", "pnp", "step", "schpdf", "asmpdf"], exportFolder: `${ROOT}\\06_Hardware\\Outputs`,
    instruments: [{ role: "Power supply", model: "", connection: "", address: "", status: "not checked" },
      { role: "Oscilloscope", model: "", connection: "", address: "", status: "not checked" }],
    software: [{ id: "visa", name: "VISA library", version: "" }, { id: "python", name: "Python / PyVISA", version: "" }],
    bringup: [{ check: "Crystal oscillates at 20 MHz", limit: "± 50 ppm", instruments: "Oscilloscope", source: "hardware design" }],
  },
  folders: [{ name: "Schematic", exists: false }, { name: "PCB", exists: false }], hwFolderExists: false,
  choices: {
    edaTools: [{ id: "kicad", label: "KiCad", project: ".kicad_pro" }, { id: "altium", label: "Altium Designer", project: ".PrjPcb" },
      { id: "orcad", label: "OrCAD X / Allegro", project: ".opj" }, { id: "fusion", label: "Fusion Electronics (Eagle)", project: ".fsch" }],
    licenses: ["licensed", "evaluation", "free", "not licensed", "unknown"],
    partsSources: [{ id: "karnex", label: "Karnex approved parts only" }, { id: "karnex_then_distributor", label: "Karnex list, then distributor" }, { id: "free", label: "Any part (free choice)" }],
    exports: [{ id: "gerber", label: "Gerber X2 + drill" }, { id: "odb", label: "ODB++" }, { id: "ipc2581", label: "IPC-2581" }, { id: "bom", label: "BOM (.xlsx)" },
      { id: "pnp", label: "Pick-and-place (.csv)" }, { id: "step", label: "STEP 3D model" }, { id: "schpdf", label: "Schematic PDF" }, { id: "asmpdf", label: "Assembly drawing PDF" }],
    outlines: ["preset", "dxf", "step"], roles: ["Power supply", "Oscilloscope"],
  },
  scan: null,
  hil: { answered: true, hil: true, system: "Vector VT System", mapped: 12, unmapped: 2, tool: "VEH-SIM" },
  design: { made: true, board: "KARNEX Open ECU TC4D7-High", mcu: "TC4D7", docId: "HAS-001" },
  checks: [{ level: "warn", text: "06_Hardware has not been made yet: press Generate workspace." }],
  record: { id: "", fingerprint: "ab12cd34ef", short: "ab12cd34", text: "KiCad · 120 × 80 mm · 4 layers · IPC class 3", history: [] },
  ...over,
});

type Handler = (init?: RequestInit) => unknown;
function serve(routes: Record<string, Handler>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url).split("?")[0]}`;
    let body: unknown = init?.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { /* text */ } }
    calls.push({ key, body });
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ detail: `no route ${key}` }), { status: 404, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify(h(init)), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}

const API = "/api/projects/p1/hw-env";

describe("Tool and Environment Setup", () => {
  it("shows the design environment with its five sections and the right column", async () => {
    serve({ [`GET ${API}`]: () => view() });
    render(<HwEnvArea project={project} />);
    await screen.findByTestId("hw-env");
    expect(screen.getByRole("heading", { name: "Tool and Environment Setup" })).toBeInTheDocument();
    for (const h of ["1 · EDA tool", "2 · Libraries and parts", "3 · Form factor", "4 · Design rules and manufacturer", "5 · Export pack",
      "Found on this PC", "Environment check", "Environment record"])
      expect(screen.getByRole("heading", { name: h })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "KiCad" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Hardware project folder")).toHaveValue(`${ROOT}\\06_Hardware`);
    expect(screen.getByLabelText("Name 1")).toHaveValue("X1");
    expect(screen.getByRole("img", { name: "Board outline 120 × 80 mm" })).toBeInTheDocument();
    expect(screen.getByText("Not checked yet: press Check this PC.")).toBeInTheDocument();
    expect(screen.getByText(/Not configured yet/)).toBeInTheDocument();
  });

  it("saves only what changed and shows the record entry", async () => {
    const calls = serve({
      [`GET ${API}`]: () => view(),
      [`PUT ${API}`]: () => view({
        configured: { configured: true, at: "2026-12-08T19:10:00", by: "Asha" },
        settings: { ...view().settings, edaTool: "altium", automotiveOnly: false },
        record: { id: "HWENV-01", fingerprint: "ff", short: "ff00ff00", text: "Altium Designer", history: [{ id: "HWENV-01", at: "2026-12-08T19:10:00", by: "Asha", fingerprint: "ff",
          changes: [{ field: "edaTool", label: "EDA tool", old: "KiCad", new: "Altium Designer" }] }] },
      }),
    });
    render(<HwEnvArea project={project} />);
    await screen.findByTestId("hw-env");
    expect(screen.getByRole("button", { name: "Save environment" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Altium Designer" }));
    await userEvent.click(screen.getByLabelText(/Automotive grade only/));
    expect(screen.getByText("2 changes not saved yet.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save environment" }));
    expect(await screen.findByText("Saved as HWENV-01.")).toBeInTheDocument();
    expect(calls.find((c) => c.key === `PUT ${API}`)?.body).toEqual({ edaTool: "altium", automotiveOnly: false });
    const hist = screen.getByLabelText("Environment history");
    expect(within(hist).getByText(/EDA tool Altium Designer \(was KiCad\)/)).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Environment state" })).toHaveTextContent("by Asha");
  });

  it("Generate workspace saves the design changes first and lists what it wrote", async () => {
    const calls = serve({
      [`GET ${API}`]: () => view(),
      [`PUT ${API}`]: () => view(),
      [`POST ${API}/generate`]: () => view({ hwFolderExists: true, steps: ["Wrote 06_Hardware/README.md.", "Kept (changed by you): hw_environment.json."] }),
    });
    render(<HwEnvArea project={project} />);
    await screen.findByTestId("hw-env");
    await userEvent.clear(screen.getByLabelText("Width (mm)"));
    await userEvent.type(screen.getByLabelText("Width (mm)"), "100");
    await userEvent.click(screen.getByRole("button", { name: "Generate workspace" }));
    expect(await screen.findByText("Wrote 06_Hardware/README.md.")).toBeInTheDocument();
    expect(screen.getByText(/Kept \(changed by you\)/)).toBeInTheDocument();
    const keys = calls.map((c) => c.key);
    expect(keys.indexOf(`PUT ${API}`)).toBeLessThan(keys.indexOf(`POST ${API}/generate`));
    expect(calls.find((c) => c.key === `PUT ${API}`)?.body).toEqual({ width: "100" });
  });

  it("the test environment edits the bench and applies it; HIL is read from V&V", async () => {
    const opened: string[] = [];
    const calls = serve({
      [`GET ${API}`]: () => view(),
      [`PUT ${API}/bench`]: () => view({ benchAt: "2026-12-08T19:20:00", record: { ...view().record, id: "HWENV-02" } }),
    });
    render(<HwEnvArea project={project} onOpenTab={(t) => opened.push(t)} />);
    await screen.findByTestId("hw-env");
    await userEvent.click(screen.getByRole("tab", { name: "Test environment" }));
    for (const h of ["1 · Bench instruments", "2 · Test software and drivers", "3 · Board bring-up checks", "4 · HIL"])
      expect(screen.getByRole("heading", { name: h })).toBeInTheDocument();
    expect(screen.getByLabelText("Check 1")).toHaveValue("Crystal oscillates at 20 MHz");
    expect(screen.getByText(/Vector VT System · 12 signals mapped, 2 left unmapped · VEH-SIM/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Model Power supply"), "Keysight E36313A");
    await userEvent.click(screen.getByRole("button", { name: "Remove Oscilloscope" }));
    await userEvent.click(screen.getByRole("button", { name: "Add check" }));
    await userEvent.click(screen.getByRole("button", { name: "Apply to bench" }));
    expect(await screen.findByText("Applied to the bench (HWENV-02).")).toBeInTheDocument();
    const b = calls.find((c) => c.key === `PUT ${API}/bench`)?.body as { instruments: { role: string; model: string }[]; bringup: unknown[] };
    expect(b.instruments).toEqual([expect.objectContaining({ role: "Power supply", model: "Keysight E36313A" })]);
    expect(b.bringup).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "open Test environment" }));
    expect(opened).toEqual(["testenv"]);
  });

  it("Check this PC shows what was found, PyVISA and the VISA resources", async () => {
    serve({
      [`GET ${API}`]: () => view(),
      [`POST ${API}/check-pc`]: () => view({ scan: { at: "2026-12-08T19:30:00", hosted: false, python: { python: "3.11.9", pyvisa: "1.14.1", resources: ["USB0::0x2A8D::INSTR"] },
        tools: [{ id: "kicad", kind: "eda", label: "KiCad", status: "found", version: "8.0", path: "C:\\Program Files\\KiCad\\8.0\\bin\\kicad.exe", source: "install folder" },
          { id: "altium", kind: "eda", label: "Altium Designer", status: "missing", version: "", path: "", source: "" }] } }),
    });
    render(<HwEnvArea project={project} />);
    await screen.findByTestId("hw-env");
    await userEvent.click(screen.getByRole("button", { name: "Check this PC" }));
    expect(await screen.findByText("Checked this PC: 1 of 2 tools found.")).toBeInTheDocument();
    const card = screen.getByRole("region", { name: "Found on this PC" });
    expect(within(card).getByText("8.0")).toBeInTheDocument();
    expect(within(card).getByText("not found")).toBeInTheDocument();
    expect(within(card).getByText(/PyVISA 1.14.1 · VISA: USB0::0x2A8D::INSTR/)).toBeInTheDocument();
  });

  it("shows Altium's installed version and its licence in Found on this PC and the EDA tool card", async () => {
    serve({
      [`GET ${API}`]: () => view({ settings: { ...view().settings, edaTool: "altium" } }),
      [`POST ${API}/check-pc`]: () => view({ settings: { ...view().settings, edaTool: "altium" }, scan: { at: "2026-12-08T19:40:00", hosted: false, python: {},
        tools: [{ id: "altium", kind: "eda", label: "Altium Designer", status: "found", version: "24.1.2", path: "C:\Program Files\Altium\AD24\X2.EXE", source: "registry",
          license: { state: "licensed", type: "standalone", expiry: "2027-03-31", files: ["C:\ProgramData\Altium\Licenses\site.alf"], text: "Licensed (standalone), valid until 2027-03-31: site.alf." } }] } }),
    });
    render(<HwEnvArea project={project} />);
    await screen.findByTestId("hw-env");
    await userEvent.click(screen.getByRole("button", { name: "Check this PC" }));
    const card = await screen.findByRole("region", { name: "Found on this PC" });
    expect(within(card).getByText("Licensed · standalone · until 2027-03-31")).toBeInTheDocument();
    expect(screen.getByLabelText("Found on this PC for the EDA tool")).toHaveTextContent("Found on this PC: Altium Designer 24.1.2 · Licensed · standalone · until 2027-03-31");
  });

  it("an Altium without a licence file says Altium manages it and asks to confirm", async () => {
    serve({ [`GET ${API}`]: () => view({ settings: { ...view().settings, edaTool: "altium" }, scan: { at: "2026-12-08T19:40:00", hosted: false, python: {},
      tools: [{ id: "altium", kind: "eda", label: "Altium Designer", status: "found", version: "24", path: "", source: "install folder",
        license: { state: "managed by Altium", type: "on-demand / server", expiry: "", files: [], text: "No licence file on this PC." } }] } }) });
    render(<HwEnvArea project={project} />);
    await screen.findByTestId("hw-env");
    expect(screen.getByLabelText("Found on this PC for the EDA tool")).toHaveTextContent("Licence managed by Altium (on-demand / server). Confirm the licence above.");
  });

  it("without a project folder Generate workspace waits and points to Development Environment Setup", async () => {
    const opened: string[] = [];
    serve({ [`GET ${API}`]: () => view({ created: false, root: "", settings: { ...view().settings, hwFolder: "" } }) });
    render(<HwEnvArea project={project} onOpenTab={(t) => opened.push(t)} />);
    await screen.findByTestId("hw-env");
    expect(screen.getByRole("button", { name: "Generate workspace" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Development Environment Setup" }));
    expect(opened).toEqual(["devenv"]);
  });
});
