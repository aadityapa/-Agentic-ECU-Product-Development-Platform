import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SetupWizard, type StepId } from "../Wizard/SetupWizard";
import { ecuSelectClient, type EcuSelection, type RequirementSignal } from "../../api/ecuSelectClient";
import { workspaceClient } from "../../api/workspaceClient";
import { baselinesClient, type BaselineState } from "../../api/baselinesClient";
import { documentClient } from "../../api/documentClient";
import { sysStagesClient } from "../../api/sysStagesClient";
import { testSpecClient } from "../../api/testSpecClient";
import { board, ecu, matchResult, req, workspaceOptions } from "./wizardFixtures";

// KARNEX, 2026-12-08: "Is the hardware board already fixed?" is saved with the project (boardMode), and the
// H/W Signals tab (duplicates merged into one) stays open after the project is created.

const catalog = [ecu(21, "BCM – Body Control Module", "Body")];
const sig = (id: string, name: string, kind: string): RequirementSignal => ({
  id, name, kind, device: "", option: "", details: "", pin: "", mcuPin: "", direction: "", document: "Matrix.xlsx", quote: "", source: "table",
} as RequirementSignal);

const selection = (over: Partial<EcuSelection> = {}): EcuSelection => ({
  projectId: "p1", ecuNo: 21, ecuName: "BCM – Body Control Module", category: "Body", requirement: req(),
  matches: [], recommendedVariantId: "low", variantId: "low", variantName: board.name, mcu: board.mcu,
  mcuOverride: false, mcuPackage: "", overridden: false, confirmedAt: "",
  hardware: {
    domain: "Body", functions: ["Central locking"], canChannels: [], linChannels: [], pins: [], peripherals: [], deviations: [],
    notConsidered: [], issues: [], networkNodes: [], crystalHz: 0, crystalSource: "",
    signals: [sig("s1", "HW_BrkSwF", "di"), sig("s2", "BRK_SW_F_IN", "di"), sig("s3", "HW_KillSw", "di")],
  },
  ...over,
} as EcuSelection);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(ecuSelectClient, "catalog").mockResolvedValue(catalog);
  vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board]);
  vi.spyOn(ecuSelectClient, "functionIo").mockImplementation(async (_no, fn) => ({ function: fn, inputs: [], outputs: [], provider: "built-in" }));
  vi.spyOn(ecuSelectClient, "suggestFunctions").mockResolvedValue({ ecuNo: 21, functions: [], provider: "built-in", model: null });
  vi.spyOn(ecuSelectClient, "match").mockImplementation(async (no, r) => matchResult(catalog.find((e) => e.no === no) ?? catalog[0], r!));
  vi.spyOn(workspaceClient, "options").mockResolvedValue(workspaceOptions);
});

const save = async (onReview?: () => Promise<void>) => {
  // H/W Signals: "Connector mapping" leads from merging the duplicates to the pins; every other step: Continue
  for (let i = 0; i < 10 && !screen.queryByRole("button", { name: "Save hardware" }); i += 1) {
    const b = screen.getByRole("button", { name: /^(Continue|Connector mapping)$/ });
    await waitFor(() => expect(b).toBeEnabled());
    await userEvent.click(b);
  }
  if (onReview) await onReview();
  await userEvent.click(screen.getByRole("button", { name: "Save hardware" }));
};

describe("board question and H/W Signals after creation", () => {
  it("lists the saved H/W signals, merges a duplicate and saves the merged list with the board answer", async () => {
    const onFinish = vi.fn().mockResolvedValue(undefined);
    render(<SetupWizard existing={{ name: "Truck BCM", selection: selection({ boardMode: "fixed" }) }} onFinish={onFinish} onCancel={vi.fn()} />);
    // a created project opens on its inputs and outputs: the H/W Signals tab is there, with the saved signals
    expect(await screen.findByRole("tab", { name: "H/W Signals (3)" })).toHaveAttribute("aria-selected", "true");
    const table = screen.getByRole("table", { name: "Hardware signals" });
    await userEvent.click(within(table).getByRole("button", { name: "Duplicates of HW_BrkSwF" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "BRK_SW_F_IN is the same wire as HW_BrkSwF" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Group of HW_BrkSwF" })).getByRole("button", { name: "Merge into HW_BrkSwF" }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Merge and remove 1 duplicate" }));
    expect(within(table).getByText("Merged: BRK_SW_F_IN removed")).toBeInTheDocument();
    // the Review of a created project asks the crystal and the MCU peripherals (no K-Stack and IDE step there)
    await save(async () => {
      expect(screen.getByText("Review the hardware")).toBeInTheDocument();
      expect(screen.getByLabelText("Crystal frequency in MHz")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "More SPI" }));
    });
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    const out = onFinish.mock.calls[0][0];
    expect(out.hardware.signals.map((s: RequirementSignal) => s.name)).toEqual(["HW_BrkSwF", "HW_KillSw"]);
    expect(out.hardware.peripherals.find((p: { name: string }) => p.name === "SPI")?.count).toBe(1);
    expect(out.hardware.boardMode).toBe("fixed");
  });

  it("a created project can say its board is not fixed: it keeps its board, Hardware Design decides", async () => {
    const onFinish = vi.fn().mockResolvedValue(undefined);
    render(<SetupWizard existing={{ name: "Truck BCM", selection: selection() }} onFinish={onFinish} onCancel={vi.fn()} />);
    await screen.findByRole("tab", { name: "H/W Signals (3)" });
    await userEvent.click(screen.getByRole("button", { name: /Hardware board/ }));
    // the saved board is shown locked; Edit opens every board field again
    const saved = await screen.findByRole("region", { name: "Saved hardware board" });
    expect(saved).toHaveTextContent(board.name);
    expect(saved).toHaveTextContent("Yes, the board is fixed");
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await userEvent.click(within(saved).getByRole("button", { name: "Edit" }));
    expect(await screen.findByText("Is the hardware board already fixed?")).toBeInTheDocument();
    expect(screen.getByText("Editing the saved board. Continue saves the change.")).toHaveAttribute("role", "status");
    // an older project without an answer: its board counts as fixed
    expect(screen.getByRole("radio", { name: /Yes, the board is fixed/ })).toBeChecked();
    // no crystal or MCU peripherals with the board: K-Stack inputs, on the Review of a created project
    expect(screen.queryByLabelText("Crystal frequency in MHz")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More SPI" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: /No, decide from the system specification/ }));
    expect(screen.getByText(/The project keeps its current board until then/)).toBeInTheDocument();
    await save();
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    const out = onFinish.mock.calls[0][0];
    expect(out.variantId).toBe("low");
    expect(out.hardware.boardMode).toBe("decide");
  });
});

describe("System architecture: Done instead of Continue (KARNEX, 2026-12-08)", () => {
  // a project saved before the stages: what it saved counts as finalized (HW Signals done), no baseline yet
  beforeEach(() => {
    vi.spyOn(documentClient, "list").mockResolvedValue([]);
    vi.spyOn(sysStagesClient, "get").mockRejectedValue(new Error("none"));
    vi.spyOn(sysStagesClient, "save").mockResolvedValue(undefined as never);
    vi.spyOn(baselinesClient, "get").mockResolvedValue({ baselines: [], milestones: [], draftChangedSinceLatest: null } as unknown as BaselineState);
  });

  it("in the project's areas, Done saves the System Engineering work and opens Baseline; there is no Continue", async () => {
    const onFinish = vi.fn().mockResolvedValue(undefined);
    const onDone = vi.fn();
    render(<SetupWizard existing={{ name: "Truck BCM", selection: selection(), projectId: "p1" }} onFinish={onFinish} onCancel={vi.fn()}
      onDone={onDone} inline={{ step: "fns", onStep: vi.fn() }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("baseline"));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish.mock.calls[0][0].hardware.functions).toEqual(["Central locking"]);
  });

  it("says which baseline the approved System architecture is in, and when new changes are in progress since", async () => {
    const bl = { id: "BL-001", label: "SYS-BL v1.0", status: "approved", approvedAt: "2026-12-08T10:00:00Z", createdAt: "2026-12-08T09:00:00Z" };
    const st = (changed: boolean) => ({ baselines: [bl], milestones: [],
      draftChangedSinceLatest: { since: "BL-001", label: "SYS-BL v1.0", added: 0, changed: changed ? 1 : 0, removed: 0, any: changed } } as unknown as BaselineState);
    vi.spyOn(baselinesClient, "get").mockResolvedValue(st(false));
    render(<SetupWizard existing={{ name: "Truck BCM", selection: selection(), projectId: "p1" }} onFinish={vi.fn().mockResolvedValue(undefined)}
      onCancel={vi.fn()} inline={{ step: "fns", onStep: vi.fn() }} />);
    // approved for what is on screen, frozen in SYS-BL v1.0 and unchanged since
    await waitFor(() => expect(screen.getByRole("status", { name: "Approval" }))
      .toHaveTextContent("System architecture approved · SYS-BL v1.0 · approved 2026-12-08"));
    // a feature added after the baseline: approved in SYS-BL v1.0, new changes in progress
    await userEvent.type(screen.getByPlaceholderText(/Add your own function/), "Wiper control{Enter}");
    await waitFor(() => expect(screen.getByRole("status", { name: "Approval" }))
      .toHaveTextContent("Approved in SYS-BL v1.0 (approved 2026-12-08) · new changes in progress. Press Done to approve them."));
    // Done saves them: approved, but not in a baseline yet
    vi.mocked(baselinesClient.get).mockResolvedValue(st(true));
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.getByRole("status", { name: "Approval" }))
      .toHaveTextContent("Approved in SYS-BL v1.0 · new changes approved, not in a baseline yet"));
    // the overview (and its PDF) says what it shows
    await userEvent.click(screen.getByRole("tab", { name: "System architecture overview" }));
    expect(screen.getAllByText(/Truck BCM · System architecture · Based on SYS-BL v1.0, with changes not yet in a baseline/).length).toBeGreaterThan(0);
  });
});

describe("a set-up kept before the board was the engineer's own pick (KARNEX, 2026-12-09)", () => {
  // BYD_VCU on the AWS site: Project setup showed "Yes, the board is fixed · VCU board", and Specifications, Analysis
  // and Sync said "This needs Hardware board to be filled in first": the kept set-up had no pick (the board followed
  // the match), and a fixed board without a pick held back every later step
  beforeEach(() => {
    vi.spyOn(documentClient, "list").mockResolvedValue([]);
    vi.spyOn(sysStagesClient, "get").mockRejectedValue(new Error("none"));
    vi.spyOn(sysStagesClient, "save").mockResolvedValue(undefined as never);
    vi.spyOn(baselinesClient, "get").mockResolvedValue({ baselines: [], milestones: [], draftChangedSinceLatest: null } as unknown as BaselineState);
  });
  const kept = (over: Record<string, unknown> = {}) => ({
    step: 5, name: "BYD_VCU", domain: "Body", ecuNo: 21, req: req(), choice: null, laterPick: false, boardAnswer: "fixed",
    confirmed: false, doneSteps: ["name", "domain", "ecu", "board"], ...over,
  });

  it("takes the board it showed as the engineer's pick, and the later steps open", async () => {
    const onReady = vi.fn();
    const onKeep = vi.fn().mockResolvedValue("p1");
    const { unmount } = render(<SetupWizard resume={{ projectId: "p1", name: "BYD_VCU", draft: kept() }} onKeep={onKeep} onFinish={vi.fn()}
      onCancel={vi.fn()} inline={{ step: "analyse", onStep: vi.fn(), onReady }} />);
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith(expect.objectContaining({ board: true })));
    expect(screen.queryByText(/to be filled in first/)).not.toBeInTheDocument();
    // kept with the pick, marked so it is read as the engineer's own from now on
    await waitFor(() => expect(onKeep).toHaveBeenLastCalledWith(expect.objectContaining({ choice: "low", boardV: 2 }), expect.anything(), "BYD_VCU"), { timeout: 4000 });
    unmount();
    // on the board step: the same board, ticked
    render(<SetupWizard resume={{ projectId: "p1", name: "BYD_VCU", draft: kept() }} onKeep={onKeep} onFinish={vi.fn()}
      onCancel={vi.fn()} inline={{ step: "board", onStep: vi.fn() }} />);
    await waitFor(() => expect(screen.getByRole("region", { name: "Saved hardware board" })).toHaveTextContent(board.name));
    const saved = screen.getByRole("region", { name: "Saved hardware board" });
    expect(saved).toHaveTextContent("Yes, the board is fixed");
    await userEvent.click(within(saved).getByRole("button", { name: "Edit" }));
    expect(within(await screen.findByRole("radiogroup", { name: "Karnex board" })).getByRole("radio", { name: /Low variant/ })).toBeChecked();
  });

  it("a fixed board still to be picked asks on its own step only: Specifications, Analysis and Sync stay open", async () => {
    const onReady = vi.fn();
    render(<SetupWizard resume={{ projectId: "p1", name: "BYD_VCU", draft: kept({ boardV: 2, doneSteps: ["name", "domain", "ecu"] }) }}
      onKeep={vi.fn().mockResolvedValue("p1")} onFinish={vi.fn()} onCancel={vi.fn()} inline={{ step: "sync", onStep: vi.fn(), onReady }} />);
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith(expect.objectContaining({ board: true })));
    expect(screen.queryByText(/to be filled in first/)).not.toBeInTheDocument();
  });
});

describe("steps outside System Engineering wait for the ECU only (KARNEX, 2026-12-09)", () => {
  // V&V → Test specification said "This needs Hardware board to be filled in first": in a project's areas the
  // Test specification, K-Stack and IDE and Build steps no longer wait for the System Engineering steps
  beforeEach(() => {
    vi.spyOn(documentClient, "list").mockResolvedValue([]);
    vi.spyOn(sysStagesClient, "get").mockRejectedValue(new Error("none"));
    vi.spyOn(sysStagesClient, "save").mockResolvedValue(undefined as never);
    vi.spyOn(baselinesClient, "get").mockResolvedValue({ baselines: [], milestones: [], draftChangedSinceLatest: null } as unknown as BaselineState);
    vi.spyOn(testSpecClient, "load").mockReturnValue(new Promise(() => undefined));
  });
  // a project being set up whose features are not chosen yet (System architecture not done)
  const draft = { step: 5, name: "BYD_VCU", domain: "Body", ecuNo: 21, req: req(), choice: "low", laterPick: false, boardAnswer: "fixed",
    confirmed: false, doneSteps: ["name", "domain", "ecu", "board"], boardV: 2 };

  it("opens Test specification while System Engineering is still open; Review still waits for it", async () => {
    const { unmount } = render(<SetupWizard resume={{ projectId: "p1", name: "BYD_VCU", draft }} onKeep={vi.fn().mockResolvedValue("p1")}
      onFinish={vi.fn()} onCancel={vi.fn()} inline={{ step: "tests", onStep: vi.fn() }} />);
    expect(await screen.findByText("Test specification and test scripts")).toBeInTheDocument();
    expect(screen.queryByText(/to be filled in first/)).not.toBeInTheDocument();
    unmount();
    // Review creates the project from the whole set-up: it keeps the order
    render(<SetupWizard resume={{ projectId: "p1", name: "BYD_VCU", draft }} onKeep={vi.fn().mockResolvedValue("p1")}
      onFinish={vi.fn()} onCancel={vi.fn()} inline={{ step: "review", onStep: vi.fn() }} />);
    expect(await screen.findByText(/to be filled in first/)).toHaveTextContent("This needs Features to be filled in first.");
    expect(screen.queryByText(/This needs Hardware board/)).not.toBeInTheDocument();
  });
});

describe("Project setup and Collect system specifications show no viewer (KARNEX, 2026-12-09)", () => {
  // "in Project configuration, Why it showing Right side window with TAB functions, Flow Diagram and Flow charts";
  // "Why do we need it here under the Collect System Specification. We wanted here only the specification … list and
  // network details"
  beforeEach(() => {
    vi.spyOn(documentClient, "list").mockResolvedValue([]);
    vi.spyOn(sysStagesClient, "get").mockRejectedValue(new Error("none"));
    vi.spyOn(sysStagesClient, "save").mockResolvedValue(undefined as never);
    vi.spyOn(baselinesClient, "get").mockResolvedValue({ baselines: [], milestones: [], draftChangedSinceLatest: null } as unknown as BaselineState);
  });
  const draft = { step: 3, name: "BYD_VCU", domain: "Body", ecuNo: 21, req: req(), choice: "low", laterPick: false, boardAnswer: "fixed",
    confirmed: false, doneSteps: ["name", "domain", "ecu", "board"], boardV: 2, fns: [{ text: "Central locking", on: true, src: "own" }] };
  const show = (step: StepId, area: string) => render(<SetupWizard resume={{ projectId: "p1", name: "BYD_VCU", draft }} onKeep={vi.fn().mockResolvedValue("p1")}
    onFinish={vi.fn()} onCancel={vi.fn()} inline={{ step, onStep: vi.fn(), area }} />);

  it("keeps the functions, flow diagram and flow chart to the later System Engineering stages", async () => {
    const first = show("fns", "sysarch");
    // System architecture: the function views beside the features
    expect(await screen.findByRole("button", { name: "Hide viewer" })).toBeInTheDocument();
    first.unmount();
    // Project setup and Collect system specifications (its Hardware board and Specifications): full width, no viewer
    for (const area of ["setup", "specs"]) {
      const one = show("board", area);
      await screen.findByRole("region", { name: "Saved hardware board" });
      expect(screen.queryByRole("button", { name: /Hide viewer|Show viewer/ })).not.toBeInTheDocument();
      expect(screen.queryByText("Flow diagram")).not.toBeInTheDocument();
      one.unmount();
    }
    show("reqs", "specs");
    expect(await screen.findByText("System specifications")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Hide viewer|Show viewer/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Flow diagram")).not.toBeInTheDocument();
  });
});
