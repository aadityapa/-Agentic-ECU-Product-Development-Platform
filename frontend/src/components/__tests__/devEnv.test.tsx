import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DevEnvArea } from "../DevEnv/DevEnvArea";
import { EnvGate } from "../DevEnv/EnvGate";
import type { DevEnvView } from "../../api/devEnvClient";
import type { Project } from "../../types/project";

afterEach(() => vi.unstubAllGlobals());

// a K-Stack agent without the scan (2.0.50.0 has no `tools-scan`)
vi.mock("../../api/pcTools", async (orig) => {
  const real = await orig<typeof import("../../api/pcTools")>();
  return { ...real, scanWithAgent: vi.fn(async () => { throw new real.PcScanError("old-agent", "The K-Stack agent on this PC (2.0.50.0) cannot check the PC yet."); }) };
});

const project = { id: "p1", name: "BCM_Front" } as unknown as Project;

const view = (over: Partial<DevEnvView> = {}): DevEnvView => ({
  projectName: "BCM_Front", created: true, hosted: false,
  configured: { configured: true, at: "2026-12-08T13:05:00", by: "Asha", how: "here" },
  project: { root: "D:\\ECU Projects\\BCM_Front", folders: [
    { key: "userData", name: "01_User_Data", purpose: "Files you supply: DBC files, documents", path: "D:\\ECU Projects\\BCM_Front\\01_User_Data", exists: true, elsewhere: false },
    { key: "kstack", name: "02_KStack", purpose: "K-Stack project, module configuration, inputs", path: "D:\\ECU Projects\\BCM_Front\\02_KStack", exists: true, elsewhere: false },
    { key: "workspace", name: "03_Workspace", purpose: "IDE project for the chosen platform", path: "D:\\ECU Projects\\BCM_Front\\03_Workspace", exists: true, elsewhere: false },
    { key: "aiData", name: "04_AI_Data", purpose: "What the assistant decided and generated", path: "D:\\ECU Projects\\BCM_Front\\04_AI_Data", exists: false, elsewhere: false },
  ] },
  kstack: { exe: "", version: "", targetDevice: "S32K144", devicePackage: "", kpaPath: "D:\\ECU Projects\\BCM_Front\\02_KStack\\BCM_Front.kpa",
    folder: "D:\\ECU Projects\\BCM_Front\\02_KStack", installFolder: "" },
  mcu: "S32K144",
  settings: { ide: "s32ds", toolchain: "arm-gcc", configuration: "Debug", ideVersion: "3.5", compilerVersion: "10.2.0", sipPath: "",
    workspaceFolder: "D:\\ECU Projects\\BCM_Front\\03_Workspace" },
  installed: {
    ide: { id: "s32ds", label: "S32 Design Studio", found: true, path: "C:/NXP/S32DS.3.5/eclipse/s32ds.exe", version: "3.5", source: "registry", supported: { min: "3.5" }, rangeText: "3.5 or later", status: "ok" },
    compiler: { id: "arm-gcc", label: "ARM GCC", found: true, path: "C:/NXP/gcc/bin/arm-none-eabi-gcc.exe", version: "10.2.0", source: "inside the IDE", supported: { min: "10.2" }, rangeText: "10.2 or later", status: "ok" },
  },
  ides: [
    { id: "aurix", label: "AURIX Studio", rangeText: "1.9 – 1.10", toolchains: [{ id: "tasking", label: "TASKING VX", rangeText: "6.3r1 or later" }, { id: "aurix-gcc", label: "AURIX GCC", rangeText: "11.3 or later" }] },
    { id: "s32ds", label: "S32 Design Studio", rangeText: "3.5 or later", toolchains: [{ id: "arm-gcc", label: "ARM GCC", rangeText: "10.2 or later" }] },
    { id: "cmake", label: "CMake only", rangeText: "3.20 or later", toolchains: [{ id: "arm-gcc", label: "ARM GCC", rangeText: "10.2 or later" }, { id: "tasking", label: "TASKING VX", rangeText: "6.3r1 or later" }] },
  ],
  installations: { at: "", computer: "PC", hosted: false, todo: "", ides: [
    { id: "s32ds", label: "S32 Design Studio", found: true, path: "C:/NXP/S32DS.3.5/eclipse/s32ds.exe", version: "3.5", source: "registry", supported: { min: "3.5" }, rangeText: "3.5 or later", status: "ok",
      toolchains: [{ id: "arm-gcc", label: "ARM GCC", found: true, path: "C:/NXP/gcc/bin/arm-none-eabi-gcc.exe", version: "10.2.0", source: "inside the IDE", supported: {}, rangeText: "10.2 or later", status: "ok" }] },
    { id: "aurix", label: "AURIX Studio", found: false, path: "", version: "", source: "", supported: { min: "1.9", max: "1.10" }, rangeText: "1.9 – 1.10", status: "missing",
      toolchains: [{ id: "tasking", label: "TASKING VX", found: false, path: "", version: "", source: "", supported: {}, rangeText: "6.3r1 or later", status: "missing" }] }] },
  workspaceAt: "",
  checks: [
    { level: "warn", text: "Missing in the project folder: 04_AI_Data. Apply to project makes them again." },
    { level: "warn", text: "No K-Stack program chosen: K-Stack cannot be opened or run from the studio." },
    { level: "ok", text: "S32 Design Studio 3.5 is installed and supported (3.5 or later)." },
  ],
  record: { id: "ENV-01", fingerprint: "7f3a12c2aa", short: "7f3a12c2", text: "S32 Design Studio 3.5 · ARM GCC 10.2.0",
    history: [{ id: "ENV-01", at: "2026-12-08T13:05:00", by: "Asha", fingerprint: "7f3a12c2aa",
      changes: [{ field: "compilerVersion", label: "Compiler version", old: "9.2.0", new: "10.2.0" }] }] },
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

const base = { "GET /api/projects/p1/dev-env": () => view(),
  "GET /api/workspace/options": () => ({ defaultLocation: "D:\\ECU Projects", folders: [], kstack: [], platforms: [], canBrowse: false, hosted: false }) };

describe("Development Environment Setup", () => {
  it("shows the project directory, K-Stack, the IDE workspace, the compiler, the checks and the record", async () => {
    serve(base);
    render(<DevEnvArea project={project} />);
    await screen.findByTestId("dev-env");
    expect(screen.getByRole("heading", { name: "Development Environment Setup" })).toBeInTheDocument();
    for (const h of ["1 · Project directory", "2 · K-Stack", "3 · IDE workspace", "4 · Compiler", "Found on this PC", "Environment check", "Environment record"])
      expect(screen.getByRole("heading", { name: h })).toBeInTheDocument();
    const tree = screen.getByLabelText("Project folders");
    expect(within(tree).getByText("02_KStack")).toBeInTheDocument();
    expect(within(tree).getByText("missing")).toBeInTheDocument();
    expect(screen.getByDisplayValue("D:\\ECU Projects\\BCM_Front\\02_KStack\\BCM_Front.kpa")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "S32 Design Studio" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Compiler path")).toHaveValue("C:/NXP/gcc/bin/arm-none-eabi-gcc.exe");
    expect(screen.getByText("No K-Stack program chosen: K-Stack cannot be opened or run from the studio.")).toBeInTheDocument();
    expect(screen.getByText("2 to look at")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Environment history" })).toHaveTextContent("Compiler version 10.2.0 (was 9.2.0)");
    expect(screen.getByText("ENV-01 · 7f3a12c2")).toBeInTheDocument();
    // AURIX is not installed: it can be located by hand
    expect(screen.getByRole("button", { name: "Set path" })).toBeInTheDocument();
    // set once: shown read-only, with Change environment
    expect(screen.getByRole("status", { name: "Environment state" })).toHaveTextContent("Configured");
    expect(screen.getByRole("status", { name: "Environment state" })).toHaveTextContent("by Asha · ENV-01");
    expect(screen.getByLabelText("K-Stack version")).toBeDisabled();
    expect(screen.getByRole("button", { name: "AURIX Studio" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Change environment" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Save environment" })).toBeNull();
  });

  it("saves only what changed; another IDE takes its own compiler", async () => {
    const calls = serve({ ...base, "PUT /api/projects/p1/dev-env": () => view({ settings: { ...view().settings, ide: "aurix", toolchain: "tasking" },
      record: { ...view().record, id: "ENV-02" } }) });
    const user = userEvent.setup();
    render(<DevEnvArea project={project} />);
    await user.click(await screen.findByRole("button", { name: "Change environment" }));
    expect(screen.getByRole("button", { name: "Save environment" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "AURIX Studio" }));
    expect(screen.getByRole("combobox", { name: "Compiler" })).toHaveValue("tasking");
    await user.type(screen.getByLabelText("K-Stack version"), "2.0.50");
    expect(screen.getByText("3 changes not saved yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save environment" }));
    await waitFor(() => expect(calls.find((c) => c.key === "PUT /api/projects/p1/dev-env")?.body)
      .toEqual({ ide: "aurix", toolchain: "tasking", kstackVersion: "2.0.50" }));
    expect(await screen.findByText(/Saved as ENV-02/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change environment" })).toBeInTheDocument();     // read-only again
  });

  it("applies the environment to the project", async () => {
    const calls = serve({ ...base, "POST /api/projects/p1/dev-env/apply": () => ({ ...view({ workspaceAt: "2026-12-08T13:20:00" }),
      steps: ["K-Stack project and project files written.", "Include paths: 12 written to .cproject"] }) });
    const user = userEvent.setup();
    render(<DevEnvArea project={project} />);
    await user.click(await screen.findByRole("button", { name: "Apply to project" }));
    expect(await screen.findByText("Include paths: 12 written to .cproject")).toBeInTheDocument();
    expect(calls.some((c) => c.key === "PUT /api/projects/p1/dev-env")).toBe(false);
  });

  it("makes the project folder when there is none", async () => {
    const none = view({ created: false, project: { root: "", folders: [] }, kstack: { ...view().kstack, kpaPath: "", folder: "" } });
    const calls = serve({ ...base, "GET /api/projects/p1/dev-env": () => none, "POST /api/projects/p1/dev-env/folder": () => view() });
    const user = userEvent.setup();
    render(<DevEnvArea project={project} />);
    expect(await screen.findByRole("button", { name: "Apply to project" })).toBeDisabled();
    const where = screen.getByLabelText("Where the project folder goes");
    await waitFor(() => expect(where).toHaveValue("D:\\ECU Projects"));
    await user.click(screen.getByLabelText("In another folder"));
    await user.type(screen.getByRole("textbox", { name: "Workspace folder" }), "D:\\WS");
    await user.click(screen.getByRole("button", { name: "Create project folder" }));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/projects/p1/dev-env/folder")?.body)
      .toEqual({ location: "D:\\ECU Projects", workspaceLocation: "D:\\WS" }));
    expect(await screen.findByText(/Project folder made/)).toBeInTheDocument();
  });

  it("checks this PC and takes the K-Stack it found", async () => {
    const calls = serve({ ...base, "GET /api/projects/p1/dev-env": () => view({ configured: { configured: false, at: "", by: "", how: "" } }),
      "POST /api/ide/installations/scan": () => view().installations,
      "POST /api/workspace/scan-tools": () => ({ defaultLocation: "", folders: [], platforms: [], canBrowse: false, hosted: false,
        kstack: [{ id: "k0", label: "KSTACK Configurator", path: "C:\\KSTACK 2.0.50\\KstackConfigurator.exe", found: true, vendors: [], note: "" }],
        scanned: { computer: "PC", at: "2026-12-08T13:12:00", tools: [{ kind: "kstack", id: "kstack", label: "K-Stack", path: "C:\\KSTACK 2.0.50\\KstackConfigurator.exe", version: "" }] } }),
    });
    const user = userEvent.setup();
    render(<DevEnvArea project={project} />);
    await user.click(await screen.findByRole("button", { name: "Check this PC" }));
    expect(await screen.findByDisplayValue("C:\\KSTACK 2.0.50\\KstackConfigurator.exe")).toBeInTheDocument();
    expect(screen.getByLabelText("K-Stack version")).toHaveValue("2.0.50");
    expect(calls.some((c) => c.key === "POST /api/ide/installations/scan")).toBe(true);
  });

  it("on the hosted site with an agent that cannot scan, checks the PC through Check-this-PC.bat and its result file", async () => {
    serve({ ...base, "GET /api/projects/p1/dev-env": () => view({ hosted: true, configured: { configured: false, at: "", by: "", how: "" } }) });
    const user = userEvent.setup();
    render(<DevEnvArea project={project} />);
    // the server is not this PC: before a check, the tiles and the version boxes say so instead of "not installed here"
    expect(await screen.findByTestId("ide-pc-note")).toHaveTextContent("Not checked on this PC yet");
    expect(screen.getAllByText("not checked on this PC yet")).toHaveLength(2);
    expect(screen.queryByText("not installed here")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Check this PC" }));
    const box = await screen.findByRole("group", { name: "Check this PC without the agent" });
    expect(box).toHaveTextContent("The K-Stack agent on this PC (2.0.50.0) cannot check the PC yet.");
    expect(within(box).getByRole("link", { name: "Download Check-this-PC.bat" })).toHaveAttribute("href", "/api/workspace/check-this-pc.bat");
    const json = JSON.stringify({ computer: "KARNEX-PC", at: "2026-12-08T20:40:00", complete: true,
      tools: [{ kind: "kstack", id: "kstack", label: "K-Stack", path: "C:\\KSTACK 2.0.50\\KstackConfigurator.exe", version: "2.0.50.0" },
        { kind: "platform", id: "s32ds", label: "S32 Design Studio", path: "C:\\NXP\\S32DS.3.6\\eclipse\\s32ds.exe", version: "" }] });
    await user.upload(within(box).getByLabelText("Result file"), new File([json], "ECU-Tools.json", { type: "application/json" }));
    expect(await screen.findByDisplayValue("C:\\KSTACK 2.0.50\\KstackConfigurator.exe")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Check this PC without the agent" })).not.toBeInTheDocument();
    // each section says whether its tool is installed, with the version found
    expect(screen.getByRole("status", { name: "IDE on this PC" })).toHaveTextContent("S32 Design Studio is installed · version 3.6");
    expect(screen.getByRole("status", { name: "Compiler on this PC" })).toHaveTextContent("ARM GCC was not found on this PC.");
    // next to the project's versions: what this PC has (KARNEX, 2026-12-09)
    expect(screen.getByTestId("tc-pc-note")).toHaveTextContent("Not installed on this PC");
    expect(screen.getByText("not installed on this PC")).toBeInTheDocument();
    expect(screen.getByText("installed on this PC 3.6")).toBeInTheDocument();
    expect(screen.getByTestId("ide-pc-note")).toHaveTextContent("This PC has version 3.6");
    await user.click(within(screen.getByRole("status", { name: "IDE on this PC" })).getByRole("button", { name: "Use version 3.6" }));
    expect(screen.getByDisplayValue("3.6")).toBeInTheDocument();
    expect(screen.getByTestId("ide-pc-note")).toHaveTextContent("Installed on this PC (3.6)");
    expect(screen.getAllByText(/KARNEX-PC/).length).toBeGreaterThan(0);
  });

  it("says per section whether the chosen IDE and compiler are installed on this PC (PC app)", async () => {
    const calls = serve({ ...base, "POST /api/ide/installations/scan": () => view().installations,
      "POST /api/workspace/scan-tools": () => ({ defaultLocation: "", folders: [], platforms: [], canBrowse: false, hosted: false, kstack: [] }) });
    const user = userEvent.setup();
    render(<DevEnvArea project={project} />);
    expect(await screen.findByRole("status", { name: "IDE on this PC" })).toHaveTextContent("S32 Design Studio is installed · version 3.5 · C:/NXP/S32DS.3.5/eclipse/s32ds.exe");
    expect(screen.getByRole("status", { name: "Compiler on this PC" })).toHaveTextContent("ARM GCC is installed · version 10.2.0");
    await user.click(within(screen.getByRole("status", { name: "Compiler on this PC" })).getByRole("button", { name: "Check if installed" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/ide/installations/scan")).toBe(true));
  });

  it("records the version of the K-Stack the agent connects to when none is stated", async () => {
    let saved = "";
    const calls = serve({ ...base,
      "GET /api/projects/p1/dev-env": () => view({ hosted: true, kstack: { ...view().kstack, version: saved } }),
      "PUT /api/projects/p1/dev-env": (init) => { saved = JSON.parse(String(init?.body)).kstackVersion; return view({ hosted: true, kstack: { ...view().kstack, version: saved } }); },
      "GET http://127.0.0.1:5085/api/hello": () => ({ product: "KStack Local Agent", version: "2.0.50.0", api: 1, paired: false, licensed: true }) });
    render(<DevEnvArea project={project} />);
    await waitFor(() => expect(calls.find((c) => c.key === "PUT /api/projects/p1/dev-env")?.body).toEqual({ kstackVersion: "2.0.50.0" }));
    expect(await screen.findByDisplayValue("2.0.50.0")).toBeInTheDocument();
    expect(screen.getByText(/optional on this site/)).toBeInTheDocument();
  });

  it("is set up once: a project not configured confirms it, then it is read-only", async () => {
    const todo = view({ configured: { configured: false, at: "", by: "", how: "" }, record: { ...view().record, id: "", history: [] } });
    const calls = serve({ ...base, "GET /api/projects/p1/dev-env": () => todo, "POST /api/projects/p1/dev-env/confirm": () => view() });
    const user = userEvent.setup();
    render(<DevEnvArea project={project} />);
    expect(await screen.findByRole("status", { name: "Environment state" })).toHaveTextContent("Not configured yet.");
    expect(screen.getByLabelText("K-Stack version")).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save and mark configured" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/projects/p1/dev-env/confirm")).toBe(true));
    expect(calls.some((c) => c.key === "PUT /api/projects/p1/dev-env")).toBe(false);
    expect(await screen.findByText(/IDE & Workspace and Build are open/)).toBeInTheDocument();
    expect(screen.getByLabelText("K-Stack version")).toBeDisabled();
  });

  it("IDE & Workspace and Build wait until the environment is configured", async () => {
    let configured = false;
    serve({ "GET /api/projects/p1/dev-env/status": () => ({ configured, at: "", by: "", how: "", id: "", text: "" }) });
    const opened: string[] = [];
    const { unmount } = render(<EnvGate projectId="p1" open={(t) => opened.push(t)}><p>IDE page</p></EnvGate>);
    expect(await screen.findByTestId("env-gate")).toHaveTextContent("Set up the development environment first");
    expect(screen.queryByText("IDE page")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Set up development environment" }));
    expect(opened).toEqual(["devenv"]);
    unmount();
    configured = true;
    render(<EnvGate projectId="p1" open={() => undefined}><p>IDE page</p></EnvGate>);
    expect(await screen.findByText("IDE page")).toBeInTheDocument();
  });

  it("does not hold the screen back when the server cannot say", async () => {
    serve({});
    render(<EnvGate projectId="p1" open={() => undefined}><p>Build page</p></EnvGate>);
    expect(await screen.findByText("Build page")).toBeInTheDocument();
  });
});
