import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { ProjectSetupFields, emptyChoice } from "../Wizard/ProjectSetupFields";
import { KStackAgent } from "../../api/kstackAgent";
import { PcScanError, scanWithAgent } from "../../api/pcTools";
import { workspaceClient, type ProjectSetupChoice, type WorkspaceOptions } from "../../api/workspaceClient";
import { workspaceOptions } from "./wizardFixtures";

// The KStack agent's answer to GET /api/tools/scan (what Scan-ECU-Tools.ps1 prints).
const SCAN = { computer: "PC-7", at: "2026-12-07T10:00:00", complete: true, tools: [
  { kind: "kstack", id: "kstack", label: "K-Stack", path: "D:\\Tools\\KSTACK 2.0.50\\KStackConfigurator.exe", version: "2.0.50" },
  { kind: "platform", id: "aurix", label: "AURIX Development Studio", path: "C:\\Infineon\\AURIX-Studio-1.10.40\\AURIX-Studio.exe", version: "" },
  { kind: "compiler", id: "TASKING", label: "TASKING", path: "C:\\Tasking\\ctc_v6.3r1\\bin\\cctc.exe", version: "" },
] };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A fake agent at 127.0.0.1:5085: hello, and the scan (held until `release` when given). */
function agentFetch(opts: { running?: boolean; scan?: "ok" | "missing"; hold?: Promise<void> } = {}) {
  const calls: string[] = [];
  const f = vi.fn(async (url: string) => {
    calls.push(url);
    if (!url.startsWith("http://127.0.0.1:5085")) throw new Error(`unexpected ${url}`);
    if (opts.running === false) throw new TypeError("Failed to fetch");
    if (url.endsWith("/api/hello")) return json({ product: "KStack", version: "2.0.50", api: 1, paired: true, licensed: true, features: ["bsw", "tools-scan"] });
    if (url.endsWith("/api/tools/scan")) {
      if (opts.scan === "missing") return json({ error: "Not found" }, 404);
      await opts.hold;
      return json(SCAN);
    }
    throw new Error(`unexpected ${url}`);
  });
  vi.stubGlobal("fetch", f);
  return calls;
}

const hosted: WorkspaceOptions = { ...workspaceOptions, hosted: true, kstack: [] };

function Fields({ options = hosted }: { options?: WorkspaceOptions }) {
  const [choice, setChoice] = useState<ProjectSetupChoice>({ ...emptyChoice, platformId: "aurix" });
  const [opts, setOpts] = useState<WorkspaceOptions>(options);
  return <ProjectSetupFields name="Truck BCM" choice={choice} onChoice={setChoice} options={opts} onOptions={setOpts} section="tools" />;
}

beforeEach(() => { vi.restoreAllMocks(); window.localStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Check this PC: one click, the K-Stack agent scans the PC", () => {
  it("scanWithAgent asks the agent and reads its list", async () => {
    const calls = agentFetch();
    const s = await scanWithAgent(new KStackAgent());
    expect(calls).toEqual(["http://127.0.0.1:5085/api/hello", "http://127.0.0.1:5085/api/tools/scan"]);
    expect(s.computer).toBe("PC-7");
    expect(s.tools.map((t) => t.kind)).toEqual(["kstack", "platform", "compiler"]);
  });

  it("says why when the agent is not running or cannot scan yet", async () => {
    agentFetch({ running: false });
    await expect(scanWithAgent(new KStackAgent())).rejects.toMatchObject({ reason: "no-agent" });
    agentFetch({ scan: "missing" });
    const e = await scanWithAgent(new KStackAgent()).catch((x) => x);
    expect(e).toBeInstanceOf(PcScanError);
    expect(e.reason).toBe("old-agent");
  });

  it("scans in the background with one click and fills the lists; nothing to download or upload", async () => {
    let release = () => {};
    agentFetch({ hold: new Promise<void>((r) => { release = r; }) });
    const backend = vi.spyOn(workspaceClient, "options");
    render(<Fields />);
    expect(screen.queryByText(/Download the checker|ecu-tools\.json|Allow a folder/)).toBeNull();
    expect(screen.queryByLabelText("The list the checker wrote")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Check this PC" }));
    const busy = await screen.findByRole("button", { name: /Scanning this PC/ });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    release();

    await waitFor(() => expect(screen.getByRole("button", { name: "Check this PC" })).toBeEnabled());
    const group = screen.getByRole("group", { name: "Check this PC" });
    expect(within(group).getByText(/Checked PC-7 .*1 K-Stack, 1 IDE, 1 compiler/)).toBeInTheDocument();
    // the K-Stack it found is offered and chosen
    const kstack = screen.getByLabelText("Which K-Stack version is used?") as HTMLSelectElement;
    expect(within(kstack).getByRole("option", { name: /KSTACK 2\.0\.50/ })).toBeInTheDocument();
    expect(kstack.value).toBe("D:\\Tools\\KSTACK 2.0.50\\KStackConfigurator.exe");
    expect(backend).not.toHaveBeenCalled();
    // the browser of this PC keeps the list for the next visit
    expect(window.localStorage.getItem("karnexPcTools")).toContain("PC-7");
  });

  it("tells the engineer in one line to start the agent when it does not answer", async () => {
    agentFetch({ running: false });
    render(<Fields />);
    await userEvent.click(screen.getByRole("button", { name: "Check this PC" }));
    const line = await screen.findByRole("alert");
    expect(line).toHaveTextContent(/The KStack Local Agent is not running on this PC: start it .*setup-kstack-agent\.bat.*then click Check this PC again/);
    expect(within(line).getByRole("button", { name: "start it" })).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("asks for an agent update when the agent has no scan yet", async () => {
    agentFetch({ scan: "missing" });
    render(<Fields />);
    await userEvent.click(screen.getByRole("button", { name: "Check this PC" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/cannot check the PC yet: update it with tools\\setup-kstack-agent\.bat/);
  });

  it("the PC app scans itself through the backend", async () => {
    const scanned = { ...workspaceOptions, scanned: SCAN } as WorkspaceOptions;
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      if (url === "/api/workspace/scan-tools") return json(scanned);
      throw new Error(`unexpected ${url}`);
    }));
    render(<Fields options={{ ...workspaceOptions, hosted: false }} />);
    await userEvent.click(screen.getByRole("button", { name: "Check this PC" }));
    expect(await screen.findByText(/Checked PC-7/)).toBeInTheDocument();
    expect(urls).toEqual(["/api/workspace/scan-tools"]);       // the agent is not asked
  });
});
