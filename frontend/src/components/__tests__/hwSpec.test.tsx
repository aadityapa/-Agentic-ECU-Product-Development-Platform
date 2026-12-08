import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HwSpecPanel } from "../HwDesign/HwSpecPanel";
import { HwDesignArea } from "../HwDesign/HwDesignArea";
import type { HwSpecView, HwSpecItem } from "../../api/hwSpecClient";
import type { Project } from "../../types/project";

afterEach(() => vi.unstubAllGlobals());

const SPEC = "/api/projects/p1/hw-spec";
const item = (over: Partial<HwSpecItem>): HwSpecItem => ({
  id: "HW-REQ-PWR-001", kind: "requirement", topic: "FS_01 · Power Mode", standard: "", text: "On HW_KL15_In = 1 the VCU shall leave SLEEP.",
  source: "PWR-REQ-001", allocation: [{ signal: "HW_KL15_In", element: "HWE-04", elementName: "Digital inputs", interface: "IF-HW_KL15_In", pin: "X1.02", circuit: "", what: "Input" }],
  asil: "QM", type: "Functional", state: "", changed: false, decided: null, category: "document", key: "PWR:PWR-REQ-001", ...over,
});
const spec = (over: Partial<HwSpecView> = {}): HwSpecView => ({
  baselineLabel: "SYS-BL v1.0",
  items: [item({}), item({ id: "STD-EMC-01", kind: "standard", topic: "EMC emissions", standard: "CISPR 25", text: "Emission limits class.", source: "CISPR 25", allocation: [], asil: "" })],
  counts: { total: 2, requirements: 1, undecided: 2, accepted: 0, excluded: 0 }, frozen: false, version: "", frozenAt: "", frozenBy: "",
  changes: [], canFreeze: false, why: "Decide every item first.", asil: "QM", versions: [], ...over,
});

function serve(routes: Record<string, (init?: RequestInit) => unknown>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ detail: `no route ${key}` }), { status: 404 });
    return new Response(JSON.stringify(h(init)), { status: 200 });
  }));
  return calls;
}

describe("Hardware specification", () => {
  it("lists the HW requirements with their allocation and the standards; Freeze waits until every item is decided", async () => {
    serve({ [`GET ${SPEC}`]: () => spec() });
    render(<HwSpecPanel projectId="p1" />);
    const req = await screen.findByRole("row", { name: "HW-REQ-PWR-001" });
    expect(req).toHaveTextContent("System requirement · PWR-REQ-001");
    expect(req).toHaveTextContent("HWE-04 · IF-HW_KL15_In · pin X1.02");
    // the actions are at the end of the row
    const cells = within(req).getAllByRole("cell");
    expect(within(cells[cells.length - 1]).getAllByRole("button").map((b) => b.textContent)).toEqual(["Accept", "Edit", "Exclude", "Question"]);
    expect(screen.getByRole("row", { name: "STD-EMC-01" })).toHaveTextContent("Standard · CISPR 25");
    expect(screen.getByRole("button", { name: "Freeze" })).toBeDisabled();
    expect(screen.getByLabelText("Why Freeze is not possible")).toHaveTextContent("Decide every item first.");
    await userEvent.click(screen.getByRole("button", { name: /^Standards/ }));
    expect(screen.queryByRole("row", { name: "HW-REQ-PWR-001" })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Specification state" })).toHaveTextContent("Draft: 2 of 2 items to review");
  });

  it("excludes with a reason, edits, and freezes v1.0", async () => {
    const calls = serve({
      [`GET ${SPEC}`]: () => spec(),
      [`POST ${SPEC}/decide`]: () => spec({ canFreeze: true, why: "", counts: { total: 2, requirements: 1, undecided: 0, accepted: 1, excluded: 1 } }),
      [`POST ${SPEC}/freeze`]: () => spec({ frozen: true, version: "1.0", frozenAt: "2026-12-08T15:00:00", frozenBy: "Asha", canFreeze: false }),
    });
    const opened: string[] = [];
    render(<HwSpecPanel projectId="p1" onOpenTab={(t) => opened.push(t)} />);
    const std = await screen.findByRole("row", { name: "STD-EMC-01" });
    await userEvent.click(within(std).getByRole("button", { name: "Exclude" }));
    await userEvent.type(within(std).getByLabelText("Why STD-EMC-01 is excluded"), "Covered by OEM spec");
    await userEvent.click(within(std).getAllByRole("button", { name: "Exclude" })[0]);          // the one beside the reason
    const req = screen.getByRole("row", { name: "HW-REQ-PWR-001" });
    await userEvent.click(within(req).getByRole("button", { name: "Edit" }));
    const box = within(req).getByLabelText("Text of HW-REQ-PWR-001");
    await userEvent.clear(box);
    await userEvent.type(box, "KL15 input wake-capable, 6-16 V.");
    await userEvent.click(within(req).getByRole("button", { name: "Save" }));
    await userEvent.click(await screen.findByRole("button", { name: "Freeze" }));
    expect(await screen.findByText(/Frozen/)).toHaveTextContent("Frozen v1.0");
    const bodies = calls.filter((c) => c.key === `POST ${SPEC}/decide`).map((c) => c.body);
    expect(bodies).toEqual([
      { ids: ["STD-EMC-01"], state: "excluded", text: "", reason: "Covered by OEM spec" },
      { ids: ["HW-REQ-PWR-001"], state: "edited", text: "KL15 input wake-capable, 6-16 V.", reason: "" },
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Open Hardware architecture" }));
    expect(opened).toEqual(["hwarch"]);
  });
});

const project = { id: "p1", name: "VCU" } as unknown as Project;
const design = {
  projectId: "p1", docId: "HW-AS-VCU", generatedAt: "", basedOn: "signals", ecu: "VCU", boardMode: "board", board: "Open ECU", mcu: "TC4D7",
  asilTarget: "QM", asilStated: false, requirements: [], elements: [{ id: "HWE-01", name: "Power supply", responsibility: "KL30 entry", count: 1, asil: "QM", requirements: [], group: "power" }],
  interfaces: [], modes: [], mcuStudy: { criteria: [], candidates: [], chosen: "", rationale: "" }, decisions: [], budgets: [], safety: [], trace: [],
  circuits: [], sheets: [], nets: [], erc: [], pcb: [], layout: [], layoutRules: [], bom: [], assumptions: [],
  stages: { arch: { status: "draft", version: "0.1", approvedAt: "", approvedBy: "", comment: "" } }, review: [], reviewProvider: "", reviewedAt: "",
};

describe("Hardware architecture after the specification", () => {
  it("is locked until the specification is frozen, with a way to it", async () => {
    const opened: string[] = [];
    serve({ "GET /api/projects/p1/hw-design": () => ({ design: null, ready: true, boardFixed: true, board: "Open ECU", reason: "", archOpen: false,
      archWhy: "Freeze the hardware specification first (System specification analysis): the architecture is made from it." }) });
    render(<HwDesignArea project={project} areaId="hwarch" onOpenTab={(t) => opened.push(t)} />);
    const lock = await screen.findByRole("status", { name: "Hardware architecture is locked" });
    expect(lock).toHaveTextContent("Freeze the hardware specification first");
    expect(screen.queryByRole("button", { name: /Design with AI/ })).not.toBeInTheDocument();
    await userEvent.click(within(lock).getByRole("button", { name: "Open System specification analysis" }));
    expect(opened).toEqual(["hwspec"]);
  });

  it("shows the frozen specification's requirements, asks a decision per point, and approves only when all are decided", async () => {
    const pts = (d: unknown) => ({ points: [{ id: "HWE-01", section: "Elements", text: "Power supply: KL30 entry", kind: "item", decision: d }], undecided: d ? 0 : 1, decided: d ? 1 : 0 });
    const calls = serve({
      "GET /api/projects/p1/hw-design": () => ({ design, ready: true, boardFixed: true, board: "Open ECU", reason: "", archOpen: true, archPoints: pts(null),
        spec: { version: "1.0", at: "2026-12-08T15:00:00", by: "Asha", current: true,
          requirements: [{ id: "HW-REQ-PWR-001", kind: "requirement", topic: "", standard: "", text: "KL15 wake input", source: "PWR-REQ-001", asil: "QM", state: "accepted",
            allocation: [{ element: "HWE-04", interface: "IF-HW_KL15_In", pin: "", what: "" }] }],
          standards: [{ id: "STD-EMC-01", kind: "standard", topic: "EMC", standard: "CISPR 25", text: "", source: "", asil: "", state: "accepted", allocation: [] }] } }),
      "POST /api/projects/p1/hw-design/decide": () => pts({ decision: "accept", reason: "", by: "Asha", at: "" }),
    });
    render(<HwDesignArea project={project} areaId="hwarch" />);
    expect(await screen.findByRole("table", { name: "Hardware requirements" })).toHaveTextContent("HW-REQ-PWR-001");
    expect(screen.getByText(/From the hardware specification/)).toHaveTextContent("v1.0");
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("status", { name: "Architecture decisions" })).toHaveTextContent("1 of 1 points of the architecture still to decide");
    await userEvent.click(screen.getByRole("button", { name: /Static architecture/ }));
    const p = screen.getByRole("listitem", { name: "HWE-01" });
    await userEvent.click(within(p).getByRole("button", { name: "Accept" }));
    expect(await screen.findByText("Accepted")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(calls.find((c) => c.key === "POST /api/projects/p1/hw-design/decide")?.body).toEqual({ ids: ["HWE-01"], decision: "accept", reason: "" });
  });
});
