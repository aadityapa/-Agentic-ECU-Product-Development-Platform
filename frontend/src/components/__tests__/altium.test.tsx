import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AltiumPanel } from "../HwDesign/AltiumPanel";
import type { AltiumView } from "../../api/altiumClient";

afterEach(() => vi.unstubAllGlobals());

const API = "/api/projects/p1/altium";

const view = (over: Partial<AltiumView> = {}): AltiumView => ({
  gate: { ok: true, reasons: [], hosted: false, altium: { version: "24.1.2", path: "C:\\Program Files\\Altium\\AD24\\X2.EXE" } },
  folder: "D:\\ECU\\Truck VCU\\06_Hardware\\Altium", generated: null, plan: null, resultsReady: false, runs: [],
  steps: ["Open Altium Designer (Open in Altium opens the project).", "File › Run Script…, choose KarnexSchematic.pas, then RunKarnex.",
    "Wait for the message \"KARNEX: schematic generated\".", "Back in AI Studio: Read back."],
  ...over,
});
const generated = (over: Partial<AltiumView> = {}) => view({
  generated: { at: "2026-12-08T20:00:00", by: "Asha", scriptHash: "abcdef0123456789", designVersion: "0.1", docId: "HW-AS-VCU", mode: "new" },
  plan: { sheets: ["Power supply", "MCU core", "Inputs"], components: 48, nets: 12, placeholders: ["U1"], manual: ["N_HW_KL15_In: MCU side — connect by hand."] },
  ...over,
});

type Handler = (init?: RequestInit) => { status?: number; body: unknown };
function serve(routes: Record<string, Handler>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    calls.push({ key, body: init?.body });
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ detail: `no route ${key}` }), { status: 404 });
    const r = h(init);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }));
  return calls;
}

describe("Generate schematic in Altium", () => {
  it("says why it is blocked and links to the area that needs action", async () => {
    const opened: string[] = [];
    serve({ [`GET ${API}`]: () => ({ body: view({ gate: { ok: false, hosted: false, altium: { version: "", path: "" }, reasons: [
      { text: "Circuit design is not approved yet.", area: "circuit" },
      { text: "The EDA tool in Tool and Environment Setup is not Altium Designer.", area: "hwenv" }] } }) }) });
    render(<AltiumPanel projectId="p1" onOpenTab={(t) => opened.push(t)} />);
    const why = await screen.findByRole("status", { name: "Why it is blocked" });
    expect(within(why).getByText("Circuit design is not approved yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate schematic in Altium" })).toBeDisabled();
    await userEvent.click(within(why).getByRole("button", { name: "Open Tool and Environment Setup" }));
    expect(opened).toEqual(["hwenv"]);
  });

  it("generates, then asks before touching existing sheets", async () => {
    let n = 0;
    const calls = serve({
      [`GET ${API}`]: () => ({ body: view() }),
      [`POST ${API}/generate`]: (init) => {
        n += 1;
        const mode = JSON.parse(String(init?.body)).mode;
        if (n === 2 && !mode) return { status: 409, body: { detail: { message: "Sheets already exist", code: "sheets_exist", reasons: [{ text: "Sheets/03_Inputs.SchDoc", area: "" }] } } };
        return { body: { ...generated(), done: [mode === "keep" ? "Wrote Altium/KarnexSchematic.pas." : "Wrote Altium/Truck_VCU.PrjPcb."] } };
      },
    });
    render(<AltiumPanel projectId="p1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Generate schematic in Altium" }));
    expect(await screen.findByText("Wrote Altium/Truck_VCU.PrjPcb.")).toBeInTheDocument();
    expect(screen.getByText(/3 sheets · 48 parts · 12 nets/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "How to run it" })).toHaveTextContent("File › Run Script");
    await userEvent.click(screen.getByRole("button", { name: "Generate again" }));
    const ask = await screen.findByRole("alertdialog", { name: "Sheets already exist" });
    expect(ask).toHaveTextContent("Sheets/03_Inputs.SchDoc");
    await userEvent.click(within(ask).getByRole("button", { name: "Keep the sheets" }));
    expect(await screen.findByText("Wrote Altium/KarnexSchematic.pas.")).toBeInTheDocument();
    expect(calls.filter((c) => c.key === `POST ${API}/generate`).map((c) => JSON.parse(String(c.body)).mode)).toEqual(["", "", "keep"]);
  });

  it("runs the script in Altium and reads the results back", async () => {
    const calls = serve({
      [`GET ${API}`]: () => ({ body: generated({ resultsReady: true }) }),
      [`POST ${API}/run`]: () => ({ body: { started: true, command: "X2.EXE -RScriptingSystem:RunScript(...)" } }),
      [`POST ${API}/readback`]: () => ({ body: generated({ resultsReady: true, runs: [{ id: "ALT-01", at: "2026-12-08T20:10:00", by: "Asha", altiumVersion: "24.1.2",
        scriptHash: "abcdef01", designVersion: "0.1", source: "folder", result: {
          components: { planned: 48, placed: 40, missing: ["U1", "U2"], extra: [] },
          nets: [{ net: "N_HW_Horn", state: "missing", missingPins: ["J1-8", "R14-1"], extraPins: [] }, { net: "N_HW_KL15_In", state: "matched", missingPins: [], extraPins: [] }],
          matched: 11, planned: 12, extraNets: ["GND_X"], erc: [{ level: "error", kind: "Floating input pins", text: "Pin U3-2" }], errors: 1, warnings: 0,
          placeholders: ["U1"], noPin: [] } }] }) }),
    });
    render(<AltiumPanel projectId="p1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Run in Altium" }));
    expect(await screen.findByText(/Altium is starting and runs the script/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Read back" }));
    const rb = await screen.findByLabelText("Read back");
    expect(rb).toHaveTextContent("40 of 48 parts placed · 11 of 12 nets match · 1 ERC errors · 0 warnings");
    expect(within(screen.getByRole("table", { name: "Net differences" })).getByText("J1-8, R14-1")).toBeInTheDocument();
    expect(rb).toHaveTextContent("Nets only in Altium: GND_X");
    expect(within(screen.getByRole("list", { name: "ERC" })).getByText(/Floating input pins: Pin U3-2/)).toBeInTheDocument();
    expect(calls.map((c) => c.key)).toContain(`POST ${API}/readback`);
  });

  it("on the hosted site offers the download and an upload of the results, not Run in Altium", async () => {
    const calls = serve({
      [`GET ${API}`]: () => ({ body: generated({ gate: { ok: true, reasons: [], hosted: true, altium: { version: "", path: "" } } }) }),
      [`POST ${API}/readback`]: () => ({ body: generated() }),
    });
    render(<AltiumPanel projectId="p1" />);
    expect(await screen.findByRole("link", { name: "Download files" })).toHaveAttribute("href", `${API}/download`);
    expect(screen.queryByRole("button", { name: "Run in Altium" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read back" })).toBeDisabled();
    await userEvent.upload(screen.getByLabelText("Results from Altium"), new File(["NET\tN_X\tJ1-1 "], "karnex_netlist.txt"));
    await userEvent.click(screen.getByRole("button", { name: "Read back" }));
    const sent = calls.find((c) => c.key === `POST ${API}/readback`)?.body;
    expect(sent).toBeInstanceOf(FormData);
    expect((sent as FormData).getAll("files")).toHaveLength(1);
  });
});
