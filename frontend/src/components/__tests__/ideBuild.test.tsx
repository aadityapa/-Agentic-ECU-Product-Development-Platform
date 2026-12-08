import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IdeWorkspacePage } from "../IdeBuild/IdeWorkspacePage";
import { RequiredModulesPanel } from "../IdeBuild/RequiredModulesPanel";
import { checkKStack, type IdeView, type ModulesView } from "../../api/ideClient";
import { onlyRequired } from "../../api/kstackAgent";
import type { Project } from "../../types/project";

afterEach(() => vi.unstubAllGlobals());

const project = { id: "p1", name: "Aurix_TC375_BCM" } as unknown as Project;

const modules: ModulesView = {
  modules: [
    { name: "Port", reasons: ["base module"], origin: "base", removed: false, where: "kstack", inBuild: true,
      license: { state: "licensed", daysLeft: null, message: "" }, static: { path: "C:/KStack/BSW/Port", shown: "$KSTACK_ROOT/BSW/Port", version: "2.4.1", ar: "4.4.0" },
      config: { path: "gen/Port", files: 4, at: "2026-12-07T07:42:00", shown: "gen/Port" }, versionCheck: { status: "ok", text: "Matches generator" } },
    { name: "Adc", reasons: ["analog input: HW_KL30_Volt"], origin: "signals", removed: false, where: "kstack", inBuild: true,
      license: { state: "evaluation", daysLeft: 12, message: "" }, static: { path: "", shown: "$KSTACK_ROOT/BSW/Adc", version: "2.4.0", ar: "4.4.0" },
      config: { path: "gen/Adc", files: 3, at: "", shown: "gen/Adc" }, versionCheck: { status: "warn", text: "Generator is 2.4.1" } },
    { name: "Wdg", reasons: ["added by you"], origin: "manual", removed: false, where: "not-licensed", inBuild: false, why: "not licensed",
      license: { state: "not-licensed", daysLeft: null, message: "" }, static: { path: "", shown: "", version: "", ar: "" },
      config: { path: "", files: 0, at: "", shown: "" }, versionCheck: { status: "unknown", text: "Static source not found" } },
    { name: "KLine", reasons: ["K-Line: KL_Diag"], origin: "signals", removed: false, where: "outside", inBuild: false, why: "needs a provider", provider: null },
  ],
  blockers: [{ module: "Wdg", kind: "license", text: "Wdg is not licensed: request a licence or remove it." },
    { module: "KLine", kind: "provider", text: "KLine is not in K-Stack: choose a vendor driver wrapper, a CDD stub or your own files." }],
  mismatches: [{ kind: "remove", module: "Wdg", text: "Wdg is in the build but no signal uses it.", action: "remove" }],
  license: { state: "online", text: "Online", checkedAt: "2026-12-07T07:40:00Z", graceUntil: "", graceHours: 72 },
  catalogRead: true, catalogAt: "", kstackModules: ["Adc", "Port", "Wdg"], kstackRoot: "C:/KStack", sdk: "iLLD",
};

const view = (over: Partial<IdeView> = {}): IdeView => ({
  settings: { ide: "aurix", toolchain: "tasking", configuration: "Debug", folder: "03_Workspace\\Aurix_TC375_BCM", copyStatic: false, autoInclude: true },
  ides: [{ id: "aurix", label: "AURIX Studio", toolchains: [{ id: "tasking", label: "TASKING VX" }, { id: "aurix-gcc", label: "AURIX GCC" }] },
    { id: "s32ds", label: "S32 Design Studio", toolchains: [{ id: "arm-gcc", label: "ARM GCC" }] }],
  mcu: "TC375 · LQFP-176", projectName: "Aurix_TC375_BCM",
  workspace: { state: "Up to date", at: "2026-12-07T07:44:00", from: "template", exists: true },
  includes: { paths: [{ path: "include", kind: "auto", new: false, origin: "pinplan" }, { path: "gen/Cdd", kind: "auto", new: true, origin: "kstack" },
    { path: "gen/Wdg", kind: "auto", new: true, origin: "kstack" }], pending: ["gen/Cdd", "gen/Wdg"], kstackNew: ["gen/Cdd", "gen/Wdg"],
  duplicates: {}, defines: [], autoInclude: true, inSync: false },
  modules,
  ready: { items: [{ label: "AURIX Studio 1.10.6", state: "ok", detail: "supported version" }, { label: "Include paths in sync", state: "warn", detail: "2 missing" }],
    blockers: ["Wdg is not licensed: request a licence or remove it."], canBuild: false },
  installations: { at: "", computer: "PC", hosted: false, todo: "", ides: [
    { id: "aurix", label: "AURIX Studio", found: true, path: "", version: "1.10.6", source: "registry", supported: { min: "1.9", max: "1.10" }, rangeText: "1.9 – 1.10", status: "ok",
      toolchains: [{ id: "tasking", label: "TASKING VX", found: true, path: "", version: "6.3r1", source: "registry", supported: {}, rangeText: "6.3r1 or later", status: "ok" }] },
    { id: "mplab", label: "MPLAB X", found: false, path: "", version: "", source: "", supported: { min: "6.20" }, rangeText: "6.20 or later", status: "missing",
      toolchains: [{ id: "xc32", label: "XC32", found: false, path: "", version: "", source: "", supported: {}, rangeText: "4.30 or later", status: "missing" }] }] },
  build: { running: false, current: "", last: { id: "b1", at: "2026-12-07T07:50:12", status: "passed", configuration: "Debug", toolchain: "TASKING VX", ide: "AURIX Studio",
    clean: false, seconds: 41, errors: 0, warnings: 1, outputs: ["BCM.elf", "BCM.hex"], outputDir: "TriCore Debug (TASKING)" },
  history: [{ id: "b1", at: "2026-12-07T07:50:12", status: "passed", configuration: "Debug", toolchain: "TASKING VX", ide: "AURIX Studio", clean: false, seconds: 41,
    errors: 0, warnings: 1, outputs: [], outputDir: "" }] },
  hosted: false,
  ...over,
});

const files = {
  root: "C:/w/BCM", genRel: "gen", name: "Aurix_TC375_BCM", truncated: false,
  nodes: [
    { path: "gen", name: "gen", type: "dir", origin: "kstack", excluded: false, protected: true, movable: false, depth: 0, linked: false },
    { path: "src", name: "src", type: "dir", origin: "user", excluded: false, protected: false, movable: false, depth: 0, linked: false },
    { path: "src/app", name: "app", type: "dir", origin: "user", excluded: false, protected: false, movable: true, depth: 1, linked: false },
    { path: "src/app/main.c", name: "main.c", type: "file", origin: "user", excluded: false, protected: false, movable: true, depth: 2, linked: false },
    { path: "swc", name: "swc", type: "dir", origin: "swc", excluded: false, protected: false, movable: false, depth: 0, linked: false },
    { path: "tools", name: "tools", type: "dir", origin: "user", excluded: false, protected: false, movable: false, depth: 0, linked: false },
    { path: "tools/test_stub.c", name: "test_stub.c", type: "file", origin: "user", excluded: true, protected: false, movable: false, depth: 1, linked: false },
  ],
};

const result = {
  id: "b1", at: "2026-12-07T07:50:12", status: "passed", configuration: "Debug", toolchain: "TASKING VX", ide: "AURIX Studio", clean: false,
  seconds: 41, errors: 0, warnings: 1, outputs: ["BCM.elf"], outputDir: "TriCore Debug (TASKING)", running: false,
  problems: [{ severity: "warning", file: "gen/Adc/Adc_PBcfg.c", line: 214, message: "variable not used", code: "526", source: "K-Stack" },
    { severity: "warning", file: "swc/MirrorFold_SWC.c", line: 88, message: "Condition is always true.", code: "", source: "SWC" }],
  memory: [{ name: "Program flash", used: 312 * 1024, total: 6 * 1024 * 1024 }],
  log: ["> make -j8 -C Debug all", "gen/Adc/Adc_PBcfg.c:214: W526 variable not used", "Build finished: 0 errors, 1 warnings"],
};

type Handler = (init?: RequestInit) => unknown;
function serve(routes: Record<string, Handler>) {
  const calls: { key: string; body: unknown }[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^http:\/\/127\.0\.0\.1:5085/, "AGENT");
    const key = `${init?.method ?? "GET"} ${path.split("?")[0]}`;
    let body: unknown = init?.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { /* text */ } }
    calls.push({ key, body });
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ detail: `no route ${key}` }), { status: 404, headers: { "Content-Type": "application/json" } });
    const out = h(init);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", f);
  return calls;
}

describe("IDE Workspace & Build tab", () => {
  it("shows the mock-up's sections from the server's view", async () => {
    serve({
      "GET /api/projects/p1/ide": () => view(),
      "GET /api/projects/p1/ide/files": () => files,
      "POST /api/projects/p1/ide/license": () => modules,
      "GET /api/projects/p1/ide/build/b1": () => result,
    });
    render(<IdeWorkspacePage project={project} />);
    await screen.findByTestId("ide-workspace");
    expect(screen.getByRole("heading", { name: "IDE Workspace & Build" })).toBeInTheDocument();
    // header: K-Stack not running, licence server from the last check
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(screen.getByText(/Online · checked/)).toBeInTheDocument();
    // actions and settings
    expect(screen.getByRole("button", { name: "Open in AURIX Studio" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Build" })).toBeDisabled();
    // the IDE and compiler are shown here and changed in Development Environment Setup
    expect(screen.getByRole("group", { name: "IDE and compiler" })).toHaveTextContent("AURIX Studio 1.10.6 · TASKING VX");
    expect(screen.getByRole("button", { name: "Change in Development Environment Setup" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("03_Workspace\\Aurix_TC375_BCM")).toBeInTheDocument();
    // tiles, banner
    expect(screen.getByText("2 new folders")).toBeInTheDocument();
    expect(screen.getByText("K-Stack added 2 folders since the workspace was made.")).toBeInTheDocument();
    // BSW modules
    const bsw = screen.getByRole("heading", { name: "BSW modules" }).closest(".ideb__card") as HTMLElement;
    expect(within(bsw).getByText("$KSTACK_ROOT/BSW/Port · 2.4.1")).toBeInTheDocument();
    expect(within(bsw).getByText("Evaluation · 12 days left")).toBeInTheDocument();
    expect(within(bsw).getByText("Generator is 2.4.1")).toBeInTheDocument();
    expect(within(bsw).getByText("Not licensed")).toBeInTheDocument();
    expect(within(bsw).queryByText("KLine")).toBeNull();               // outside K-Stack: in Required modules only
    // files with their origin tags; excluded file marked
    const tree = screen.getByRole("tree", { name: "Project files" });
    expect(within(tree).getByText("K-Stack")).toBeInTheDocument();
    expect(within(tree).getByText("Excluded")).toBeInTheDocument();
    // ready to build: the blocker is named
    expect(screen.getByRole("list", { name: "Why the build is blocked" })).toHaveTextContent("Wdg is not licensed");
    // what is installed moved to Development Environment Setup
    expect(screen.queryByRole("heading", { name: "Found on this PC" })).toBeNull();
    // last build: log, problems with their source, memory, history
    expect(await screen.findByText("Variable not used".toLowerCase())).toBeInTheDocument();
    expect(screen.getByTestId("build-log")).toHaveTextContent("Build finished: 0 errors, 1 warnings");
    expect(screen.getByRole("button", { name: "Open in Review" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask Agent" })).toBeInTheDocument();
    expect(screen.getByText("312 KB / 6.0 MB · 5%")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Build history" })).toHaveTextContent("Passed · 1 W");
  });

  it("writes new K-Stack folders to the include paths and sends the IDE choice to Development Environment Setup", async () => {
    const calls = serve({
      "GET /api/projects/p1/ide": () => view(),
      "GET /api/projects/p1/ide/files": () => files,
      "POST /api/projects/p1/ide/license": () => modules,
      "GET /api/projects/p1/ide/build/b1": () => result,
      "POST /api/projects/p1/ide/includes/sync": () => ({ ...view().includes, pending: [], kstackNew: [], inSync: true }),
      "PUT /api/projects/p1/ide/settings": () => view({ settings: { ...view().settings, ide: "s32ds", toolchain: "arm-gcc" } }),
    });
    const user = userEvent.setup();
    const opened: string[] = [];
    render(<IdeWorkspacePage project={project} onOpenTab={(t) => opened.push(t)} />);
    await user.click(await screen.findByRole("button", { name: "Add to include paths" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/projects/p1/ide/includes/sync")).toBe(true));
    await user.click(screen.getByRole("button", { name: "Change in Development Environment Setup" }));
    expect(opened).toEqual(["devenv"]);
    expect(screen.queryByRole("button", { name: "S32 Design Studio" })).toBeNull();
  });

  it("builds: checks licences first, then follows the log and shows the problems", async () => {
    let built = false;
    const ready = view({ ready: { items: [], blockers: [], canBuild: true }, build: { running: false, current: "", last: null, history: [] } });
    const calls = serve({
      "GET /api/projects/p1/ide": () => (built ? { ...ready, build: { ...ready.build, last: result, history: [result] } } : ready),
      "GET /api/projects/p1/ide/files": () => files,
      "POST /api/projects/p1/ide/license": () => modules,
      "POST /api/projects/p1/ide/build": () => { built = true; return { id: "b2", status: "running", commands: [] }; },
      "GET /api/projects/p1/ide/build/b2": () => ({ ...result, id: "b2", status: "failed", errors: 1,
        problems: [{ severity: "error", file: "src/app/main.c", line: 40, message: "expected ';'", code: "", source: "App" }],
        log: ["> cctc main.c", "src/app/main.c:40:1: error: expected ';'"] }),
    });
    const user = userEvent.setup();
    render(<IdeWorkspacePage project={project} />);
    await user.click(await screen.findByRole("button", { name: "Build" }));
    expect(await screen.findByText("expected ';'")).toBeInTheDocument();
    const keys = calls.map((c) => c.key);
    expect(keys.lastIndexOf("POST /api/projects/p1/ide/license")).toBeLessThan(keys.indexOf("POST /api/projects/p1/ide/build"));
    expect(calls.find((c) => c.key === "POST /api/projects/p1/ide/build")?.body).toEqual({ configuration: "Debug" });
    expect(screen.getByTestId("build-log")).toHaveTextContent("src/app/main.c:40:1: error: expected ';'");
    await user.click(screen.getByRole("button", { name: /Errors 1/ }));
    expect(screen.getByText("main.c:40")).toBeInTheDocument();
  });

  it("moves a file of src/app and excludes another from the build", async () => {
    const calls = serve({
      "GET /api/projects/p1/ide": () => view(),
      "GET /api/projects/p1/ide/files": () => files,
      "POST /api/projects/p1/ide/license": () => modules,
      "GET /api/projects/p1/ide/build/b1": () => result,
      "POST /api/projects/p1/ide/files/move": () => files,
      "POST /api/projects/p1/ide/files/exclude": () => files,
    });
    const user = userEvent.setup();
    render(<IdeWorkspacePage project={project} />);
    const tree = await screen.findByRole("tree", { name: "Project files" });
    await user.click(within(tree).getByText("main.c"));
    await user.click(screen.getByRole("button", { name: "Move / rename" }));
    const dlg = screen.getByRole("dialog", { name: "Move / rename" });
    const input = within(dlg).getByRole("textbox");
    await user.clear(input);
    await user.type(input, "src/app/core/main.c");
    await user.click(within(dlg).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/projects/p1/ide/files/move")?.body)
      .toEqual({ src: "src/app/main.c", dst: "src/app/core/main.c" }));
    await user.click(within(tree).getByRole("treeitem", { name: /^[▸▾] gen\/ K-Stack$/ }));
    expect(screen.getByRole("button", { name: "Move / rename" })).toBeDisabled();       // generated: protected
    await user.click(within(tree).getByText("test_stub.c"));
    await user.click(screen.getByRole("button", { name: "Include in build" }));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/projects/p1/ide/files/exclude")?.body)
      .toEqual({ path: "tools/test_stub.c", excluded: false }));
  });
});

describe("Required modules", () => {
  it("shows why each module is needed and sets a provider for one outside K-Stack", async () => {
    const calls = serve({
      "GET /api/projects/p1/ide/modules": () => modules,
      "PUT /api/projects/p1/ide/modules/KLine/provider": () => ({ ...modules, blockers: modules.blockers.slice(0, 1),
        modules: modules.modules.map((m) => (m.name === "KLine" ? { ...m, inBuild: true, provider: { kind: "cdd", folder: "drivers/cdd_kline" } } : m)) }),
      "PUT /api/projects/p1/ide/modules": () => modules,
    });
    const user = userEvent.setup();
    render(<RequiredModulesPanel projectId="p1" wizard />);
    expect(await screen.findByText("analog input: HW_KL30_Volt")).toBeInTheDocument();
    expect(screen.getByText("Outside K-Stack")).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Provider for KLine" }), "cdd");
    await waitFor(() => expect(calls.find((c) => c.key === "PUT /api/projects/p1/ide/modules/KLine/provider")?.body).toEqual({ kind: "cdd" }));
    expect(await screen.findByText("Custom")).toBeInTheDocument();
    expect(screen.getByText("drivers/cdd_kline")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Remove Wdg" })[0]);
    await waitFor(() => expect(calls.find((c) => c.key === "PUT /api/projects/p1/ide/modules")?.body).toEqual({ remove: ["Wdg"] }));
    expect(screen.queryByRole("button", { name: "Remove Port" })).toBeNull();          // base modules stay
    await user.type(screen.getByRole("textbox", { name: "Module to add" }), "Gpt");
    await user.click(screen.getByRole("button", { name: "Add module" }));
    await waitFor(() => expect(calls.filter((c) => c.key === "PUT /api/projects/p1/ide/modules").map((c) => c.body)).toContainEqual({ add: ["Gpt"] }));
  });
});

describe("K-Stack check and the push", () => {
  it("reports K-Stack's licence and module catalogue, or 'not reached' without K-Stack", async () => {
    const calls = serve({ "POST /api/projects/p1/ide/license": () => modules, "POST /api/projects/p1/ide/catalog": () => modules });
    const agent = {
      detect: async () => ({ product: "KStack", version: "2.0.50", api: 1, paired: true, licensed: true }),
      get: async <T,>(path: string) => (path === "/api/license" ? { valid: true, status: "Licensed" }
        : path === "/api/modules/catalog" ? [{ layer: "MCAL", modules: ["Port", "Adc"] }] : { modules: [{ name: "Adc", generation: "family" }] }) as T,
    };
    const r = await checkKStack("p1", agent, "TC375");
    expect(r.status).toEqual({ connected: true, version: "2.0.50", text: "Connected" });
    expect(calls.find((c) => c.key === "POST /api/projects/p1/ide/license")?.body).toEqual({ reached: true, product: { valid: true, status: "Licensed" } });
    expect(calls.find((c) => c.key === "POST /api/projects/p1/ide/catalog")?.body).toEqual({
      part: "TC375", catalog: [{ layer: "MCAL", modules: ["Port", "Adc"] }], deviceModules: [{ name: "Adc", generation: "family" }], generator: "2.0.50" });
    const none = await checkKStack("p1", { detect: async () => null, get: async () => { throw new Error("no"); } });
    expect(none.status.connected).toBe(false);
    expect(calls.filter((c) => c.key === "POST /api/projects/p1/ide/license").pop()?.body).toEqual({ reached: false });
  });

  it("generates only the hardware drivers the signals need", () => {
    const all = ["Mcu", "Port", "Dio", "Adc", "Wdg", "Gpt", "IoHwAb", "Can", "CanIf", "Com", "EcuM", "Rte"];
    expect(onlyRequired(all, null)).toEqual({ modules: all, left: [] });
    const r = onlyRequired(all, ["Mcu", "Port", "Dio", "Adc", "IoHwAb", "Can", "CanIf", "Com"]);
    expect(r.left).toEqual(["Wdg", "Gpt"]);
    expect(r.modules).toEqual(["Mcu", "Port", "Dio", "Adc", "IoHwAb", "Can", "CanIf", "Com", "EcuM", "Rte"]);
  });
});
