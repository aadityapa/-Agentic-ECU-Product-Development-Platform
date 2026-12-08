import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SetupWizard } from "../Wizard/SetupWizard";
import { ecuSelectClient } from "../../api/ecuSelectClient";
import { workspaceClient } from "../../api/workspaceClient";
import { board, ecu, matchResult, vm, workspace, workspaceOptions } from "./wizardFixtures";

const catalog = [ecu(21, "BCM – Body Control Module", "Body"), ecu(11, "ABS ECU", "Braking")];

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(ecuSelectClient, "catalog").mockResolvedValue(catalog);
  vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board]);
  vi.spyOn(ecuSelectClient, "functionIo").mockImplementation(async (_no, fn) => ({ function: fn, inputs: [], outputs: [], provider: "built-in" }));
  vi.spyOn(ecuSelectClient, "suggestFunctions").mockResolvedValue({
    ecuNo: 21, functions: ["Central locking", "Wiper control"], provider: "built-in", model: null,
  });
  vi.spyOn(ecuSelectClient, "match").mockImplementation(async (no, r, own) =>
    matchResult(catalog.find((e) => e.no === no) ?? ecu(0, own?.name ?? "Own", own?.domain ?? "Own"), r!));
  vi.spyOn(workspaceClient, "options").mockResolvedValue(workspaceOptions);
  vi.spyOn(workspaceClient, "check").mockImplementation(async (location, name) => ({
    ok: location.length > 2, projectDir: `${location}\\${name}`, exists: false,
    message: location.length > 2 ? "The folder will be created." : "Use a full path, for example D:\\ECU Projects.",
  }));
  vi.spyOn(workspaceClient, "suggestDomain").mockResolvedValue({ name: "", suggestions: [], provider: "built-in" });
});

// Continue is enabled once the step's answers (and the folder check) are in. On H/W Signals it reads "Connector mapping".
const cont = async (asTicked = false) => {
  // on the Features step nothing is ticked for the engineer: these tests take every function
  if (!asTicked && screen.queryByText(/^What should the .* do\?$/)) {
    await screen.findAllByRole("checkbox", { name: /^Include / });
    for (const c of screen.getAllByRole("checkbox", { name: /^Include / })) if (!(c as HTMLInputElement).checked) await userEvent.click(c);
  }
  const b = screen.getByRole("button", { name: /^(Continue|Connector mapping)$/ });
  await waitFor(() => expect(b).toBeEnabled());
  await userEvent.click(b);
};
// Collect system specifications: its Analysis button (always opens the Analysis stage)
const analysisBtn = async () => {
  const b = screen.getByRole("button", { name: "Analysis" });
  await waitFor(() => expect(b).toBeEnabled());
  await userEvent.click(b);
};
// on Collect system specifications: add the documents, press Analysis, then Sync All, and land on the synced Sync stage
const analyse = async (files: File[]) => {
  await userEvent.upload(screen.getByLabelText("Add requirement documents"), files, { applyAccept: false });
  await analysisBtn();
  const sync = await screen.findByRole("button", { name: "Sync All" });
  await waitFor(() => expect(sync).toBeEnabled(), { timeout: 8000 });
  await userEvent.click(sync);
  // the sync starts by itself
  await waitFor(() => expect(screen.getByRole("status", { name: "Sync status" })).toHaveTextContent(/Synced/), { timeout: 8000 });
  // Continue waits for the issues the sync raised: these tests skip them
  const skip = screen.queryByRole("button", { name: /^Skip all \d+ open$/ });
  if (skip) await userEvent.click(skip);
};
// from Collect system specifications without documents: Analysis and Sync have nothing to do, then H/W Signals
const throughSpecs = async () => { await analysisBtn(); await cont(); await cont(); };
// on the board question: "Yes, the board is fixed" and the board itself. Nothing is picked for the engineer (the
// requirements are not known yet), so these tests pick the Low variant (KARNEX, 2026-12-08 20:36)
const fixBoard = async (name: RegExp = /Low variant/) => {
  await userEvent.click(await screen.findByRole("radio", { name: /Yes, the board is fixed/ }));
  const boards = await screen.findByRole("radiogroup", { name: "Karnex board" });
  await userEvent.click(within(boards).getByRole("radio", { name }));
};
// from the ECU list: the board question (a fixed board), Collect (no documents), Analysis, Sync, then H/W Signals
const toIo = async () => { await cont(); await fixBoard(); await cont(); await throughSpecs(); };
// from H/W Signals: connector mapping (every proposed pin confirmed), then the features (System architecture)
const toFns = async () => {
  await cont();
  const all = screen.queryByRole("button", { name: /^Confirm all \d+$/ });
  if (all) await userEvent.click(all);
  await cont();
};
// from the synced Sync stage: H/W Signals, connector mapping, then the features
const syncToFns = async () => { await cont(); await toFns(); };
// from the ECU list: the board question ("Is the hardware board already fixed?")
const toBoard = async () => { await cont(); };

describe("SetupWizard", () => {
  it("asks for the name first and will not continue without one", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText("What is this project called?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Project name"), "Truck BCM");
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  });

  it("asks where the project and the workspace are stored", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "Truck BCM");
    const where = await screen.findByLabelText("Where should the project be stored?");
    expect(where).toHaveValue("D:\\ECU Projects");
    // the four folders that will be created
    const tree = await screen.findByLabelText("Folders that will be created");
    for (const f of ["01_User_Data", "02_KStack", "03_Workspace", "04_AI_Data"])
      expect(within(tree).getByText(f)).toBeInTheDocument();
    expect(within(tree).getByText(/D:\\ECU Projects\\Truck BCM/)).toBeInTheDocument();
    expect(screen.getByText("Where is the workspace stored?")).toBeInTheDocument();
    // K-Stack and the IDE are asked later, once the Open ECU is configured
    expect(screen.queryByLabelText("Which K-Stack version is used?")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Which workspace platform?")).not.toBeInTheDocument();
    // a bad folder blocks the step
    await userEvent.clear(where);
    await userEvent.type(where, "x");
    expect(await screen.findByRole("alert")).toHaveTextContent("Use a full path");
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("suggests the domain from the project name and starts on it", async () => {
    vi.spyOn(workspaceClient, "suggestDomain").mockResolvedValue({
      name: "Truck ABS", provider: "built-in",
      suggestions: [{ domain: "Braking", score: 8, reason: '"abs" in the name', ecuNos: [11] }],
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "Truck ABS");
    await cont();
    expect(await screen.findByText("Suggested for “Truck ABS”")).toBeInTheDocument();
    expect(workspaceClient.suggestDomain).toHaveBeenCalledWith("Truck ABS");
    await waitFor(() => expect(screen.getByRole("radio", { name: /Braking/ })).toBeChecked());
    // any other domain can still be picked
    await userEvent.click(screen.getByRole("radio", { name: /Body/ }));
    expect(screen.getByRole("radio", { name: /Body/ })).toBeChecked();
  });

  it("takes a domain and an ECU the engineer adds themselves", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "Tipper");
    await cont();
    await userEvent.type(await screen.findByLabelText("Add your own domain"), "Hydraulics");
    await userEvent.click(screen.getByRole("button", { name: "Add domain" }));
    expect(screen.getByRole("radio", { name: /Hydraulics.*Your own domain/ })).toBeChecked();
    await cont();
    expect(screen.getByText("Describe the ECU in Hydraulics")).toBeInTheDocument();
    expect(screen.queryByLabelText("Search ECUs")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("ECU name"), "Tipper control unit");
    await userEvent.click(screen.getByRole("button", { name: "Use this ECU" }));
    expect(ecuSelectClient.suggestFunctions).toHaveBeenCalledWith(
      0, expect.objectContaining({ name: "Tipper control unit", domain: "Hydraulics" }));
    await cont();
    expect(screen.getByText("Is the hardware board already fixed?")).toBeInTheDocument();
    await cont();
    // Collect system specifications: the file list, and the networks under it
    expect(screen.getByText("System specifications")).toBeInTheDocument();
    expect(screen.getByText("Which networks does it connect to?")).toBeInTheDocument();
    await throughSpecs();
    expect(screen.getByText("How many inputs and outputs?")).toBeInTheDocument();
    await waitFor(() => expect(ecuSelectClient.match).toHaveBeenLastCalledWith(
      0, expect.objectContaining({ can: 1, di: 0 }), expect.objectContaining({ name: "Tipper control unit" })));
  });

  it("walks name, domain, ECU, board, requirements, functions, I/O, networks, pins and creates the project", async () => {
    const made = { ...workspace, generateConfigured: true };
    const onFinish = vi.fn().mockResolvedValue({ projectId: "p1", workspace: made, warning: null });
    const onDone = vi.fn();
    const open = vi.spyOn(workspaceClient, "open").mockResolvedValue({ ok: true, message: "K-Stack is starting with this project.", command: [] });
    const generateCode = vi.spyOn(workspaceClient, "generateCode").mockResolvedValue({ ...made, genFiles: 12, lastGenerate: {
      ok: true, configured: true, command: [], returncode: 0, generated: 12, message: "K-Stack generated 12 files.", at: "2026-12-07T10:00:00" } as never });
    vi.spyOn(workspaceClient, "get").mockResolvedValue(workspace);
    render(<SetupWizard onFinish={onFinish} onCancel={vi.fn()} onDone={onDone} />);

    await userEvent.type(screen.getByLabelText("Project name"), "Truck BCM");
    await cont();

    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();

    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    // the ECU list is a screen of its own: no functions or boards on it
    expect(screen.queryByLabelText("Add a function")).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Karnex board" })).not.toBeInTheDocument();
    await cont();

    // then "Is the hardware board already fixed?": the requirements are not known yet, so nothing is picked for the
    // engineer; "Yes" lists the boards plainly and waits for a pick (KARNEX, 2026-12-08 20:36)
    expect(screen.getByText("Is the hardware board already fixed?")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /No, decide from the system specification/ })).toBeChecked();
    await userEvent.click(screen.getByRole("radio", { name: /Yes, the board is fixed/ }));
    const boards = await screen.findByRole("radiogroup", { name: "Karnex board" });
    for (const r of within(boards).getAllByRole("radio")) expect(r).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.getByText("Pick the board first, or answer No")).toBeInTheDocument();
    await userEvent.click(within(boards).getByRole("radio", { name: /Low variant/ }));
    expect(within(boards).getByRole("radio", { name: /Low variant/ })).toBeChecked();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();     // the first pick is not asked about
    // the crystal and the MCU peripherals are K-Stack inputs: not asked with the board (KARNEX, 2026-12-08)
    expect(screen.queryByLabelText("Crystal frequency in MHz")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More SPI" })).not.toBeInTheDocument();
    await cont();

    // then Collect system specifications: no documents here; the networks are filled in under the file list
    expect(screen.getByText("System specifications")).toBeInTheDocument();
    expect(screen.getByText("Which networks does it connect to?")).toBeInTheDocument();
    const can1 = screen.getByRole("group", { name: "CAN 0" });
    await userEvent.clear(within(can1).getByLabelText("Name"));
    await userEvent.type(within(can1).getByLabelText("Name"), "Body CAN");
    // each CAN bus takes its own database file, inside its own box
    if (!screen.queryByRole("group", { name: "CAN 1" })) await userEvent.click(screen.getByRole("button", { name: "More CAN buses" }));
    const can2 = screen.getByRole("group", { name: "CAN 1" });
    await userEvent.upload(within(can1).getByLabelText("DBC or KDBC file for CAN 0"), new File(["BU_: BCM"], "Body_CAN.dbc"));
    await userEvent.upload(within(can2).getByLabelText("DBC or KDBC file for CAN 1"), new File(["BU_: BCM"], "Old.dbc"));
    // adding again on the same bus replaces its file
    await userEvent.upload(within(can2).getByLabelText("DBC or KDBC file for CAN 1"), new File(["BU_: BCM"], "Comfort_CAN.kdbc"));
    expect(within(can1).getByText("Body_CAN.dbc")).toBeInTheDocument();
    expect(within(can2).getByText("Comfort_CAN.kdbc")).toBeInTheDocument();
    expect(screen.queryByText("Old.dbc")).not.toBeInTheDocument();
    expect(within(can2).getByRole("button", { name: "Replace" })).toBeInTheDocument();
    // CDD for diagnostics, and an LDF for the LIN bus
    await userEvent.upload(screen.getByLabelText("Add CDD files"), new File(["<CANDELA/>"], "BCM_Diag.cdd"));
    expect(screen.getByText("BCM_Diag.cdd")).toBeInTheDocument();
    await userEvent.upload(screen.getByLabelText("Add CDD files"), new File(["KDD"], "Brake_Diag.kdd"));
    expect(screen.getByText("Brake_Diag.kdd")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add another CDD or KDD file" })).toBeInTheDocument();
    // each diagnostic file says which CAN bus it is for
    expect(screen.getByLabelText("CAN bus for BCM_Diag.cdd")).toHaveValue("CAN0");
    await userEvent.selectOptions(screen.getByLabelText("CAN bus for Brake_Diag.kdd"), "CAN1");
    expect(within(screen.getByLabelText("CAN bus for Brake_Diag.kdd")).getByRole("option", { name: "Not tied to a bus" })).toBeInTheDocument();
    const lin0 = screen.getByRole("group", { name: "LIN 0" });
    await userEvent.upload(within(lin0).getByLabelText("LDF file for LIN 0"), new File(["LIN_description_file;"], "Wiper.ldf"));
    expect(within(lin0).getByText("Wiper.ldf")).toBeInTheDocument();
    // any other file is taken too
    await userEvent.upload(screen.getByLabelText("Add other files"), new File(["<AUTOSAR/>"], "System.arxml"));
    expect(screen.getByText("System.arxml")).toBeInTheDocument();

    // Analysis and Sync have nothing to do without documents
    await throughSpecs();
    // then the inputs and outputs, against the fixed board
    expect(screen.getByText("How many inputs and outputs?")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Karnex board" })).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Boards that fit" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More Digital inputs" }));
    await waitFor(() => expect(ecuSelectClient.match).toHaveBeenLastCalledWith(21, expect.objectContaining({ di: 3 }), null));
    await cont(); // Connector mapping

    expect(screen.getByText("What is wired to each pin?")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Karnex board" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change the board" })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Signal name for IP-1"), "Door ajar");
    await cont();

    // then System architecture: the features; the engineer can drop a suggestion and add their own
    expect(screen.getByText("What should the BCM do?")).toBeInTheDocument();
    expect(await screen.findByDisplayValue("Central locking")).toBeInTheDocument();
    expect(screen.getByText(/Built-in suggestion/)).toBeInTheDocument();
    // nothing is ticked for the engineer, so the wizard waits for a choice
    expect(screen.getByLabelText("Include Central locking")).not.toBeChecked();
    expect(screen.getByLabelText("Include Wiper control")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    await userEvent.click(screen.getByLabelText("Include Central locking"));
    await userEvent.type(screen.getByLabelText("Add a function"), "Horn control{enter}");
    await cont(true);
    // K-Stack and IDE, asked once the Open ECU is configured: the platform
    // starts on the one that suits the board's MCU (Renesas here)
    expect(screen.getByText("Which K-Stack and IDE for this Open ECU?")).toBeInTheDocument();
    // the HSIS doesn't state the crystal, so the engineer is asked for it
    await userEvent.type(screen.getByLabelText("Crystal frequency in MHz"), "20");
    // MCU peripherals: counts for the listed ones, and one typed in by hand
    await userEvent.click(screen.getByRole("button", { name: "More SPI" }));
    await userEvent.click(screen.getByRole("button", { name: "More SPI" }));
    await userEvent.click(screen.getByRole("button", { name: "More FTM timers" }));
    expect(screen.queryByLabelText("Security module")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Show all peripherals \(1 more\)/ }));
    expect(screen.getByLabelText("Security module")).toHaveValue("0");
    await userEvent.type(screen.getByLabelText("Add a peripheral"), "SENT receiver{enter}");
    expect(screen.getByText("Added by you")).toBeInTheDocument();
    // typing a listed name raises that peripheral instead of duplicating it
    await userEvent.type(screen.getByLabelText("Add a peripheral"), "i2c{enter}");
    expect(screen.getByLabelText("I2C")).toHaveValue("1");
    await userEvent.click(screen.getByRole("button", { name: "More SPI" }));
    expect(screen.getByText("1 more than the MCU has")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Fewer SPI" }));
    expect(screen.getByText(/uses the Renesas RH850\/F1K/)).toBeInTheDocument();
    expect(screen.getByLabelText("Which K-Stack version is used?")).toHaveValue(workspaceOptions.kstack[0].path);
    // tool-chain details: the target device comes from the board, the rest is typed
    expect((screen.getByLabelText("Target device") as HTMLInputElement).value).toMatch(/RH850/);
    // versions are offered for the chosen platform and compiler; "Other…" takes anything else
    const platform0 = screen.getByLabelText("Which workspace platform?");
    await waitFor(() => expect(platform0).toHaveValue("e2studio"));
    const wsVersion = screen.getByLabelText("Workspace version");
    expect(within(wsVersion).getByRole("option", { name: "2024-10" })).toBeInTheDocument();
    await userEvent.selectOptions(wsVersion, "2024-10");
    expect(screen.getByLabelText("Compiler version")).toHaveDisplayValue("Choose the compiler first");
    await userEvent.selectOptions(screen.getByLabelText("Compiler"), "CC-RH");
    await userEvent.selectOptions(screen.getByLabelText("Compiler version"), "V2.06.00");
    await userEvent.selectOptions(screen.getByLabelText("Compiler version"), "Other…");
    await userEvent.type(screen.getByLabelText("Compiler version, typed"), "V2.08.00");
    expect(screen.getByLabelText("Compiler version, typed")).toHaveValue("V2.08.00");
    expect(screen.getByLabelText("Workspace location")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("SIP package path"), "D:/SIP");
    const platform = screen.getByLabelText("Which workspace platform?");
    await waitFor(() => expect(platform).toHaveValue("e2studio"));
    expect(within(platform).getByRole("option", { name: /e2 studio - recommended/ })).toBeInTheDocument();
    await userEvent.selectOptions(platform, "aurix");
    expect(screen.getByText(/AURIX Development Studio was not found on this computer/)).toBeInTheDocument();
    await cont();
    await cont(); // the Tests step

    expect(screen.getByText("D:\\ECU Projects\\Truck BCM")).toBeInTheDocument();
    expect(screen.getByText("AURIX Development Studio")).toBeInTheDocument();
    expect(screen.getByText("Body_CAN.dbc on CAN0; Comfort_CAN.kdbc on CAN1")).toBeInTheDocument();
    expect(screen.getByText("Wiper.ldf on LIN0")).toBeInTheDocument();
    expect(screen.getByText("BCM_Diag.cdd on CAN0; Brake_Diag.kdd on CAN1")).toBeInTheDocument();
    expect(screen.getByText("2 × SPI; 1 × I2C; 1 × FTM timers; 1 × SENT receiver")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    const result = onFinish.mock.calls[0][0];
    expect(result).toMatchObject({ name: "Truck BCM", ecuNo: 21, variantId: "low" });
    expect(result.requirement.di).toBe(3);
    expect(result.hardware.functions).toEqual(["Central locking", "Horn control"]);
    expect(result.hardware.crystalHz).toBe(20e6);
    expect(result.hardware.crystalSource).toBe("engineer");
    expect(result.hardware.boardMode).toBe("fixed");
    expect(result.hardware.canChannels[0].name).toBe("Body CAN");
    expect(result.hardware.pins).toContainEqual(
      expect.objectContaining({ connector: "J1", pin: "A1", label: "Door ajar", kind: "di" }),
    );
    expect(result.hardware.peripherals.map((p: { name: string; count: number; custom: boolean }) => [p.name, p.count, p.custom])).toEqual([
      ["SPI", 2, false], ["I2C", 1, false], ["FTM timers", 1, false], ["SENT receiver", 1, true],
    ]);
    expect(result.custom).toBeNull();
    expect(result.setup).toMatchObject({
      location: "D:\\ECU Projects", kstackExe: workspaceOptions.kstack[0].path, platformId: "aurix",
    });
    expect(result.dbc.map((d: { file: File; channel: string }) => [d.file.name, d.channel])).toEqual([
      ["Body_CAN.dbc", "CAN0"], ["Comfort_CAN.kdbc", "CAN1"], ["Wiper.ldf", "LIN0"], ["BCM_Diag.cdd", "CAN0"], ["Brake_Diag.kdd", "CAN1"], ["System.arxml", ""],
    ]);

    // created; the summary of what was made is the result of generating the code from K-Stack
    expect(await screen.findByText("Truck BCM was created")).toBeInTheDocument();
    expect(screen.queryByText("K-Stack project")).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(/Generate the code from K-Stack: the summary of the project/);
    await userEvent.click(screen.getByRole("button", { name: "Generate code" }));
    expect(generateCode).toHaveBeenCalledWith("p1");
    expect(await screen.findByText("Truck BCM is ready")).toBeInTheDocument();
    const summary = screen.getByRole("region", { name: "Project summary" });
    expect(within(summary).getByText("K-Stack project")).toBeInTheDocument();
    expect(within(summary).getByText("Pin mapping (Port module)")).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open in K-Stack" }));
    expect(open).toHaveBeenCalledWith("p1", "kstack");
    expect(await screen.findByText("K-Stack is starting with this project.")).toBeInTheDocument();

    // after creating: back to the networks, a database taken out and one added; the update follows the wizard
    expect(result.keepFiles).toBeUndefined();                                    // a new project: nothing to take out
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    for (let i = 0; i < 8; i += 1) await userEvent.click(screen.getByRole("button", { name: "Back" })); // back to Collect
    expect(screen.getByText("Which networks does it connect to?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove Comfort_CAN.kdbc" }));
    await userEvent.upload(within(screen.getByRole("group", { name: "CAN 1" })).getByLabelText("DBC or KDBC file for CAN 1"), new File(["BU_: BCM"], "Chassis_CAN.dbc"));
    await analysisBtn(); await cont(); await cont(); await cont(); await cont(); await cont(true); await cont(); await cont(); // and the Tests step
    await userEvent.click(screen.getByRole("button", { name: "Update project" }));
    await waitFor(() => expect(onFinish).toHaveBeenCalledTimes(2));
    const again = onFinish.mock.calls[1][0];
    expect(again.projectId).toBe("p1");
    expect(again.dbc.map((d: { file: File }) => d.file.name)).toContain("Chassis_CAN.dbc");
    expect(again.keepFiles).toEqual(["Body_CAN.dbc", "Chassis_CAN.dbc", "Wiper.ldf", "BCM_Diag.cdd", "Brake_Diag.kdd", "System.arxml"]);
    // step 14: the IDE Workspace & Build screen; the wizard never leaves for the Dashboard by itself
    // (an updated project is "created" again until its code is generated again)
    expect(await screen.findByText("Truck BCM was created")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").filter((li) => li.closest(".wiz__steps"))).toHaveLength(14);
    expect(screen.queryByRole("button", { name: "Go to the project" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Continue to IDE Workspace & Build" }));
    expect(screen.getByRole("button", { name: /IDE Workspace & Build/, current: "step" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "IDE Workspace & Build" })).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    // Back shows what was created again, and step 14 is one click away
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("Truck BCM was created")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^14\s*IDE Workspace & Build$/ }));   // the step in the header
    await userEvent.click(await screen.findByRole("button", { name: "Go to Dashboard" }));
    expect(onDone).toHaveBeenCalledWith("dashboard");
  });

  it("finds an ECU by search from the domain step and jumps to it", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.type(await screen.findByLabelText("Search domains and ECUs"), "abs");
    // only the matching domain is left, with its match count
    expect(screen.queryByRole("radio", { name: /Body/ })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Braking.*1 matching ECU/ })).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("list", { name: "Matching ECUs" })).getByText("ABS ECU"));
    expect(screen.getByText("Which ECU?")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /ABS ECU/ })).toBeChecked();
  });

  it("says so when a search matches nothing", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.type(await screen.findByLabelText("Search domains and ECUs"), "zzz");
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
  });

  it("searches other domains from the ECU step", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.type(screen.getByLabelText("Search ECUs"), "abs");
    expect(screen.getByText(/No ECU in this domain matches/)).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("list", { name: "ECUs in other domains" })).getByText("ABS ECU"));
    expect(screen.getByRole("radio", { name: /ABS ECU/ })).toBeChecked();
    expect(screen.queryByRole("list", { name: "ECUs in other domains" })).not.toBeInTheDocument();
  });

  it("asks for a restart instead of going blank when the backend is an older version", async () => {
    // an old backend serves boards without connector pinouts
    const { connectors: _omit, ...oldBoard } = board;
    vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([oldBoard as typeof board]);
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    expect(await screen.findByText("The backend needs a restart.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("draws the board once an ECU is picked", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    // nothing to show yet: no viewer beside the form, the step takes the full width
    expect(screen.queryByLabelText("Live hardware view")).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    // an ECU but no function ticked and no board yet: still no viewer
    expect(screen.queryByLabelText("Live hardware view")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Pin map" })).not.toBeInTheDocument();
    await toIo();
    expect((await screen.findAllByText("Fits")).length).toBeGreaterThan(0);
    // from the inputs and outputs on, 3D is the default view; the test browser has no WebGL, so it says so
    expect(await screen.findByText(/3D view cannot be drawn/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Block diagram" }));
    const diagram = screen.getByRole("img", { name: /Block diagram of the .*Low variant/ });
    expect(within(diagram).getByText("Microcontroller")).toBeInTheDocument();
    expect(within(diagram).getByText("Input protection")).toBeInTheDocument();
    expect(within(diagram).getByLabelText(/CAN transceiver: \d+ of \d+ used/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Board" }));
    expect(screen.getByRole("img", { name: /Low variant circuit board/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Pin map" }));
    expect(screen.getByRole("img", { name: /ECU housing and connectors/ })).toBeInTheDocument();
  });

  it("analyses the requirement documents, syncs them, lists the issues and chooses the board from them", async () => {
    const all = {
      documents: [{ name: "spec.txt", ok: true, chars: 400, error: "" }, { name: "scan.png", ok: false, chars: 0, error: "No text was found in the file." }],
      requirement: { can: 2, hsOut: 7 },
      evidence: [
        { key: "hsOut" as const, label: "high-side outputs", value: 7, quote: "seven high-side outputs drive the lamps", document: "spec.txt", assumed: false },
        { key: "can" as const, label: "CAN channels", value: 2, quote: "The ECU has 2 CAN channels", document: "spec.txt", assumed: false },
      ],
      applications: [{ name: "Exterior lighting", inputs: ["Light switch"], outputs: ["Low beam"], note: "Confirm the lamp wattage.", document: "spec.txt" }],
      functions: ["Lamp outage detection", "central locking"],
      provider: "openai:gpt-test",
    };
    // asked file by file first, then for all of them together
    const scan = vi.spyOn(ecuSelectClient, "scanRequirements").mockImplementation(async (files) =>
      ({ ...all, documents: all.documents.filter((d) => files.some((f) => f.name === d.name)) }));
    const onFinish = vi.fn().mockResolvedValue({ workspace: null, warning: null });
    render(<SetupWizard onFinish={onFinish} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    // the documents are no longer asked for on the domain step
    expect(screen.queryByLabelText("Add requirement documents")).not.toBeInTheDocument();
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)

    const files = [new File(["a"], "spec.txt", { type: "text/plain" }), new File(["b"], "scan.png", { type: "image/png" })];
    expect(screen.getByText("System specifications")).toBeInTheDocument();
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), files, { applyAccept: false });
    const list = screen.getByRole("list", { name: "Specification files" });
    expect(within(list).getAllByText("New")).toHaveLength(2);
    // Analysis analyses the new files and opens the Analysis stage, which shows only the files with their status
    await analysisBtn();
    const status = await screen.findByRole("list", { name: "Analysis status" }, { timeout: 8000 });
    expect(scan).toHaveBeenCalledWith([files[0]], expect.any(String), true, expect.any(Function));
    expect(scan).toHaveBeenCalledWith([files[1]], expect.any(String), true, expect.any(Function));
    expect(scan).toHaveBeenLastCalledWith(files, expect.any(String));
    expect(within(status).getByText("No text was found in the file.")).toBeInTheDocument();
    expect(within(status).getByText(/Found 1 application, 7 high-side outputs, 2 CAN channels/)).toBeInTheDocument();
    expect(within(status).getAllByText("Not synced")).toHaveLength(2);
    // the result is not in the setup before the sync
    expect(ecuSelectClient.match).not.toHaveBeenCalledWith(21, expect.objectContaining({ hsOut: 7 }), null);

    // Sync All opens the Sync stage and runs its animation
    await userEvent.click(screen.getByRole("button", { name: "Sync All" }));
    const items = screen.getByRole("list", { name: "Items to sync" });
    expect(within(items).getByText(/^spec\.txt:/)).toBeInTheDocument();
    expect(within(items).getByText(/^2 functions from the documents:/)).toBeInTheDocument();
    expect(document.querySelectorAll(".reqs__card").length).toBeLessThanOrEqual(1);    // one file on screen at a time
    expect(await screen.findByText("Ambiguities and errors (2)", {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Sync status" })).toHaveTextContent("Synced · 2 issues open");
    await waitFor(() => expect(ecuSelectClient.match).toHaveBeenLastCalledWith(21, expect.objectContaining({ can: 2, hsOut: 7 }), null));
    // Continue waits for every issue to be answered or skipped
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.getByText("Answer or skip the 2 open issues first")).toBeInTheDocument();

    // the issues: an unreadable file and the open point of an application
    const issues = screen.getByRole("list", { name: "Issues" });
    expect(within(issues).getByText("scan.png could not be read")).toBeInTheDocument();
    expect(within(issues).getByText("Open point for Exterior lighting")).toBeInTheDocument();
    // filter by feature, answer the issue, then find it under Answered
    await userEvent.selectOptions(screen.getByLabelText("Feature"), "Exterior lighting");
    expect(within(issues).queryByText("scan.png could not be read")).not.toBeInTheDocument();
    expect(screen.getByText(/Showing 1 of 2 issues, 2 open/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Your response to: Open point for Exterior lighting"), "55 W per lamp");
    await userEvent.click(screen.getByRole("button", { name: "Save response" }));
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await userEvent.selectOptions(screen.getByLabelText("Status"), "answered");
    expect(within(issues).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await userEvent.selectOptions(screen.getByLabelText("File"), "scan.png");
    await userEvent.click(screen.getByRole("button", { name: "Skip: scan.png could not be read" }));
    expect(screen.queryByRole("button", { name: /Skip all/ })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Sync status" })).toHaveTextContent(/Done · 100%/);

    // then H/W Signals, the connector mapping, and the features: those of the documents were added once
    await cont();
    expect(screen.getByText("How many inputs and outputs?")).toBeInTheDocument();
    await toFns();
    expect(screen.getByDisplayValue("Lamp outage detection")).toBeInTheDocument();
    expect(screen.getAllByDisplayValue(/central locking/i)).toHaveLength(1);
    // the board question, asked before the documents, does not hold them against the boards: the engineer's pick
    // stays, with no recommendation and no shortfall (KARNEX, 2026-12-08 20:36)
    await userEvent.click(screen.getByRole("button", { name: /^4\s*Hardware board$/ }));
    await userEvent.click(within(await screen.findByRole("region", { name: "Saved hardware board" })).getByRole("button", { name: "Edit" }));
    const picked = await screen.findByRole("radiogroup", { name: "Karnex board" });
    expect(within(picked).getByRole("radio", { name: /Low variant/ })).toBeChecked();
    expect(picked).not.toHaveTextContent(/recommended|closest|needs \d/);
    expect(screen.queryByText(/Using 2 counts from your requirement documents/)).not.toBeInTheDocument();

    // back on Collect system specifications every file is still listed, with its state; setting one obsolete
    // sends Analysis back to Pending, and Sync after it
    await userEvent.click(screen.getByRole("button", { name: /^5\s*Specifications$/ }));
    const again = screen.getByRole("list", { name: "Specification files" });
    expect(within(again).getByText("Analysed")).toBeInTheDocument();
    expect(within(again).getByText("Could not be read")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove spec.txt" })).not.toBeInTheDocument();   // analysed: obsolete, not removed
    await userEvent.click(within(again).getAllByRole("button", { name: "Obsolete" })[1]);
    expect(within(again).getByText("Obsolete", { selector: ".spec__status" })).toBeInTheDocument();
    scan.mockClear();
    await analysisBtn();
    // only what changed is read again: spec.txt keeps its result, the files together are checked once more
    await waitFor(() => expect(scan).toHaveBeenLastCalledWith([files[0]], expect.any(String)));
    expect(scan).not.toHaveBeenCalledWith([files[0]], expect.any(String), true, expect.any(Function));
    expect(await screen.findByText(/\(1 obsolete left out\)/, {}, { timeout: 8000 })).toBeInTheDocument();
    // the Sync stage shows the state it is in, without running the animation
    await userEvent.click(screen.getByRole("button", { name: /^7\s*Sync$/ }));
    expect(screen.queryByRole("list", { name: "Items to sync" })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Sync status" })).toHaveTextContent("New analysis results · sync again");
    await userEvent.click(within(screen.getByRole("status", { name: "Sync status" })).getByRole("button", { name: "Sync All" }));
    expect(await screen.findByText("Ambiguities and errors (1)", {}, { timeout: 8000 })).toBeInTheDocument();
    // the response given before is kept on the issue the new sync finds again
    expect(screen.getByLabelText("Your response to: Open point for Exterior lighting")).toHaveValue("55 W per lamp");
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    await cont();
  });

  it("lets the board be decided after the networks", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await toBoard();

    // "Is the hardware board already fixed?": not answered counts as No; no board is picked for the engineer
    const later = await screen.findByRole("radio", { name: /No, decide from the system specification/ });
    expect(later).toBeChecked();
    expect(screen.queryByRole("radiogroup", { name: "Karnex board" })).not.toBeInTheDocument();
    expect(screen.getByText(/Hardware Design → Hardware architecture picks/)).toBeInTheDocument();
    await cont(); await throughSpecs();    // Collect (no documents), Analysis, Sync, then H/W Signals

    // no board yet: every board's fit is shown, no board-specific limits or peripherals
    const fit = await screen.findByRole("status", { name: "Boards that fit" });
    expect(within(fit).getByText(/Low variant/)).toBeInTheDocument();
    expect(within(fit).getByText("Karnex high")).toBeInTheDocument();
    expect(screen.queryByText(/on this board/)).not.toBeInTheDocument();
    expect(screen.getByText(/asked on the K-Stack and IDE step/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More SPI" })).not.toBeInTheDocument();
    expect(screen.getByText("Best fit so far, not confirmed")).toBeInTheDocument();
    await cont();   // Connector mapping

    // before the pins the board has to be confirmed
    expect(screen.getByText("Which board?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    const confirm = screen.getByRole("radiogroup", { name: "Confirm the Karnex board" });
    expect(within(confirm).getByRole("radio", { name: /Low variant \(best fit\)/ })).toBeChecked();
    expect(within(confirm).getByRole("radio", { name: /Karnex high/ })).not.toBeChecked();
    expect(screen.getByText(/The board was not fixed: Hardware Design → Hardware architecture can pick/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use this board" }));
    expect(await screen.findByText("What is wired to each pin?")).toBeInTheDocument();
    expect(screen.getByText(/Board: .*Low variant/)).toBeInTheDocument();
    expect(screen.queryByText("Best fit so far, not confirmed")).not.toBeInTheDocument();
    // the peripherals are asked on the K-Stack and IDE step, not on the pins
    expect(screen.queryByRole("button", { name: "More SPI" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    // and the choice can be reopened
    await userEvent.click(screen.getByRole("button", { name: "Change the board" }));
    expect(screen.getByText("Which board?")).toBeInTheDocument();
  });

  it("lists the boards plainly before the requirements are known and asks before switching from one to another", async () => {
    // even when the typical needs of the ECU are not covered by any board, the board step holds nothing against them
    vi.spyOn(ecuSelectClient, "match").mockImplementation(async (no, r) => {
      const m = matchResult(catalog.find((e) => e.no === no)!, r!);
      return { ...m, matches: m.matches.map((x) => ({ ...x, status: "partial" as const, gaps: ["Analog (PWM) outputs: needs 5, board has 4"] })) };
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await toBoard();
    await userEvent.click(await screen.findByRole("radio", { name: /Yes, the board is fixed/ }));
    const boards = await screen.findByRole("radiogroup", { name: "Karnex board" });
    // a plain list: no recommendation, no shortfall, no red board, no proposal from requirements
    expect(boards).not.toHaveTextContent(/recommended|closest|does not cover|needs 5/);
    expect(within(boards).getByRole("radio", { name: /Low variant/ }).closest("label")).toHaveTextContent(
      "MCU Renesas RH850/F1K (100-pin). 3 digital inputs, 1 analog inputs, 2 high-side outputs, 2 H-bridge outputs, 2 PWM outputs, 1 CAN, 1 LIN.");
    expect(screen.queryByRole("group", { name: "Board from your requirements" })).not.toBeInTheDocument();
    expect(screen.getByText(/no board is recommended here/)).toBeInTheDocument();

    // the first pick is taken as it is
    await userEvent.click(within(boards).getByRole("radio", { name: /Low variant/ }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(document.querySelector(".is-gap")).toBeNull();
    // from one board to another: asked first; Cancel keeps the board
    await userEvent.click(within(boards).getByRole("radio", { name: /Karnex high/ }));
    let ask = screen.getByRole("alertdialog", { name: "Change the hardware board" });
    expect(ask).toHaveTextContent("Change the board from Karnex Open ECU — Low variant to Karnex high. Are you sure?");
    await userEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(within(boards).getByRole("radio", { name: /Low variant/ })).toBeChecked();
    expect(within(boards).getByRole("radio", { name: /Karnex high/ })).not.toBeChecked();
    // and the change is made when confirmed, either way
    await userEvent.click(within(boards).getByRole("radio", { name: /Karnex high/ }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Change to Karnex high" }));
    expect(within(boards).getByRole("radio", { name: /Karnex high/ })).toBeChecked();
    await userEvent.click(within(boards).getByRole("radio", { name: /Low variant/ }));
    ask = screen.getByRole("alertdialog", { name: "Change the hardware board" });
    expect(ask).toHaveTextContent("Change the board from Karnex high to Karnex Open ECU — Low variant.");
    await userEvent.click(within(ask).getByRole("button", { name: /^Change to .*Low variant$/ }));
    expect(within(boards).getByRole("radio", { name: /Low variant/ })).toBeChecked();
    await cont();
    // going back without changing anything keeps that board
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    await userEvent.click(within(await screen.findByRole("region", { name: "Saved hardware board" })).getByRole("button", { name: "Edit" }));
    expect(within(await screen.findByRole("radiogroup", { name: "Karnex board" })).getByRole("radio", { name: /Low variant/ })).toBeChecked();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await cont(); await throughSpecs();    // Collect (no documents), Analysis, Sync, then H/W Signals
    // on the inputs and outputs, once the requirements are known, the chosen board's limits are shown
    expect(screen.getByText("How many inputs and outputs?")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Boards that fit" })).not.toBeInTheDocument();
    expect(screen.getAllByText(/on this board/).length).toBeGreaterThan(0);
  });

  it("proposes a board from the requirements on Connector mapping, once they are known, when no board covers them", async () => {
    vi.spyOn(ecuSelectClient, "match").mockImplementation(async (no, r) => {
      const m = matchResult(catalog.find((e) => e.no === no)!, r!);
      return { ...m, matches: m.matches.map((x) => ({ ...x, status: "partial" as const, gaps: ["Wheel-speed sensor inputs: needs 4, board has 0"] })) };
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await cont(); await throughSpecs();    // the board not fixed (No), then H/W Signals
    await cont();                                        // Connector mapping: the board is confirmed first
    expect(await screen.findByText("Which board?")).toBeInTheDocument();
    const made = { ...board, id: "hsis_x_board", name: "X board", custom: true };
    const design = vi.spyOn(ecuSelectClient, "designBoard").mockResolvedValue({ variant: made, pins: 64, replaces: false, fileName: "X_board_HSIS.docx", document: btoa("doc") });
    vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board, made]);
    URL.createObjectURL = vi.fn(() => "blob:x");
    const card = screen.getByRole("group", { name: "Board from your requirements" });
    await userEvent.click(within(card).getByRole("button", { name: "Create a board and HSIS document from my requirements" }));
    expect(design.mock.calls[0][0]).toMatchObject({ name: "X board", gaps: ["Wheel-speed sensor inputs: needs 4, board has 0"] });
    expect(await within(card).findByRole("status")).toHaveTextContent("X board was created (64 connector pins) and added to the list.");
    expect(within(card).getByRole("link", { name: "Download X_board_HSIS.docx" })).toBeInTheDocument();
  });

  it("adds a board from an HSIS document and offers it straight away", async () => {
    const mine = { ...board, id: "hsis_trailer", name: "TRAILER EBS ECU", custom: true, mcu: "MCU not named in the HSIS (100 pins)", mcuAssumed: true };
    const read = vi.spyOn(ecuSelectClient, "importHsis").mockImplementation(async (_f, o) => ({
      variant: { ...mine, mcu: o.mcu || mine.mcu, name: o.name || mine.name }, saved: o.save, replaces: false, pins: 24, mcuPins: 100,
      unknown: ["Mystery_Net"], summary: [],
    }));
    const del = vi.spyOn(ecuSelectClient, "deleteVariant").mockResolvedValue();
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await toBoard();
    await userEvent.click(await screen.findByRole("radio", { name: /Yes, the board is fixed/ }));
    await screen.findByRole("radiogroup", { name: "Karnex board" });

    const file = new File(["x"], "Trailer_HSIS.docx");
    // "Add a new hardware board": the HSIS document, and the schematic kept with the board
    await userEvent.click(screen.getByRole("button", { name: "Add a new hardware board" }));
    const card = screen.getByRole("region", { name: "Add a new hardware board" });
    expect(within(card).getByRole("button", { name: "Choose the HSIS document" })).toBeInTheDocument();
    const sch = new File(["%PDF"], "Trailer_Schematic.pdf", { type: "application/pdf" });
    await userEvent.upload(screen.getByLabelText("Schematic"), sch, { applyAccept: false });
    expect(within(card).getByText(/Trailer_Schematic\.pdf/)).toBeInTheDocument();
    await userEvent.upload(screen.getByLabelText("HSIS document"), file, { applyAccept: false });
    // the document is only read first: what was found is shown
    const found = await screen.findByRole("group", { name: "Board read from the HSIS document" });
    expect(read).toHaveBeenLastCalledWith(file, { save: false });
    expect(within(found).getByDisplayValue("TRAILER EBS ECU")).toBeInTheDocument();
    expect(within(found).getByText(/24 pins/)).toBeInTheDocument();
    expect(within(found).getByText(/Mystery_Net/)).toBeInTheDocument();
    expect(within(found).getByText(/Trailer_Schematic\.pdf/)).toBeInTheDocument();   // the schematic stays picked
    await userEvent.type(within(found).getByPlaceholderText("For example S32K144"), "S32K146");

    // adding stores it, reloads the boards and matches again with the new one selected
    vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board, { ...mine, mcu: "S32K146" }]);
    vi.spyOn(ecuSelectClient, "match").mockImplementation(async (no, r) => {
      const m = matchResult(catalog.find((e) => e.no === no)!, r!);
      return { ...m, matches: [...m.matches, vm("hsis_trailer", { variantName: "TRAILER EBS ECU" })] };
    });
    await userEvent.click(within(found).getByRole("button", { name: "Add this board" }));
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(file, { save: true, name: "TRAILER EBS ECU", mcu: "S32K146", schematic: sch }));
    const boards = await screen.findByRole("radiogroup", { name: "Karnex board" });
    const added = await within(boards).findByRole("radio", { name: /TRAILER EBS ECU/ });
    await waitFor(() => expect(added).toBeChecked());
    expect(within(boards).getByText("from your HSIS")).toBeInTheDocument();
    // and it can be removed again
    await userEvent.click(within(boards).getByRole("button", { name: "Remove this board" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("hsis_trailer"));
  });

  it("says why a document cannot be read as an HSIS", async () => {
    vi.spyOn(ecuSelectClient, "importHsis").mockRejectedValue(new Error("No connector table was found."));
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await toBoard();
    await userEvent.click(await screen.findByRole("radio", { name: /Yes, the board is fixed/ }));
    await screen.findByRole("radiogroup", { name: "Karnex board" });
    await userEvent.upload(screen.getByLabelText("HSIS document"), new File(["x"], "notes.docx"), { applyAccept: false });
    expect(await screen.findByText("No connector table was found.")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Board read from the HSIS document" })).not.toBeInTheDocument();
  });

  it("says which file is being analysed, waits for the AI check and shows the full report", async () => {
    const quick = {
      documents: [{ name: "spec.txt", ok: true, chars: 400, error: "" }], requirement: { can: 1 }, functions: [], provider: "keyword search",
      evidence: [{ key: "can" as const, label: "CAN channels", value: 1, quote: "CAN is used", document: "spec.txt", assumed: true }],
    };
    let finish: (v: typeof quick) => void = () => undefined;
    vi.spyOn(ecuSelectClient, "scanRequirements").mockImplementation((_f, _n, fast) =>
      fast ? Promise.resolve(quick) : new Promise((res) => { finish = res; }));
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    expect(screen.getByText("System specifications")).toBeInTheDocument();
    // nothing is analysed until the engineer asks for it: Analysis is the way on
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), new File(["a"], "spec.txt"), { applyAccept: false });
    expect(ecuSelectClient.scanRequirements).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    await analysisBtn();
    // the file is done, the AI check is the one running now
    const list = await screen.findByRole("list", { name: "Files being analysed" });
    await waitFor(() => expect(within(list).getByText(/Found 1 CAN channel\./)).toBeInTheDocument());
    await waitFor(() => expect(within(list).getByText("AI check across all documents").closest("li")).toHaveAttribute("aria-current", "true"));
    expect(screen.getByRole("button", { name: "Stop analysis" })).toBeInTheDocument();
    finish({ ...quick, provider: "openai:gpt-test", requirement: { can: 2 },
      evidence: [{ key: "can", label: "CAN channels", value: 2, quote: "two CAN buses", document: "spec.txt", assumed: false }] });
    // the Analysis stage then shows only the files with their status
    expect(await screen.findByText("Analysis of the specifications", {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByText(/1 file analysed/)).toBeInTheDocument();
    expect(screen.queryByText("two CAN buses")).not.toBeInTheDocument();
    // what was found is shown with the sync that takes it over
    await userEvent.click(screen.getByRole("button", { name: "Sync All" }));
    await userEvent.click(await screen.findByRole("button", { name: "Show what the sync took over" }, { timeout: 8000 }));
    expect(screen.getByText(/checked by the AI/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show the full analysis report" }));
    expect(within(screen.getByLabelText("Full analysis report")).getByText("two CAN buses")).toBeInTheDocument();
  });

  it("proposes a pin for every named signal and asks the engineer to confirm or change it", async () => {
    const s = (id: string, name: string, kind: string, extra = {}) => ({
      id, name, kind, device: "", option: "", details: "", pin: "", mcuPin: "", direction: "", document: "loads.xlsx",
      quote: "sheet Loads, row 4", source: "table", ...extra,
    });
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "loads.xlsx", ok: true, chars: 400, error: "" }],
      requirement: { di: 2, hsOut: 1 }, functions: [], provider: "keyword search",
      evidence: [{ key: "di", label: "digital inputs", value: 2, quote: "2 named", document: "loads.xlsx", assumed: false }],
      signals: [
        s("s1", "Door switch", "di", { pin: "J1.A3", option: "Active low" }),
        s("s2", "Hood switch", "di"),
        s("s3", "Rear fog lamp", "hsOut", { option: "Lamp" }),
      ],
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "loads.xlsx")]);
    await cont();                       // H/W Signals (inputs and outputs)
    await cont();                       // Connector mapping

    const section = await screen.findByLabelText("Signals from your documents");
    const door = within(section).getByRole("combobox", { name: "Pin for Door switch" }) as HTMLSelectElement;
    expect(door.value).toBe("di:IP-3");                                   // the pin the sheet names
    expect(within(section).getByText("loads.xlsx, sheet Loads, row 4 asks for J1.A3, IP-3 on this board")).toBeInTheDocument();
    expect((within(section).getByRole("combobox", { name: "Pin for Hood switch" }) as HTMLSelectElement).value).toBe("di:IP-1");
    // the pin table below carries the signal names
    expect(screen.getByLabelText("Signal name for IP-3")).toHaveValue("Door switch");
    expect(screen.getByLabelText("Signal name for OUT_1")).toHaveValue("Rear fog lamp");
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.getByText(/Decide the 3 open signals above to continue/)).toBeInTheDocument();

    // the engineer moves the hood switch and confirms the rest in one go
    await userEvent.selectOptions(within(section).getByRole("combobox", { name: "Pin for Hood switch" }), "di:IP-2");
    expect(screen.getByLabelText("Signal name for IP-2")).toHaveValue("Hood switch");
    expect(screen.queryByLabelText("Signal name for IP-1")).not.toBeInTheDocument();
    expect(within(section).getAllByText("Confirmed")).toHaveLength(1);
    await userEvent.click(within(section).getByRole("button", { name: "Confirm all 2" }));
    expect(within(section).getAllByText("Confirmed")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("leaves a signal out with Do not consider", async () => {
    const s = (id: string, name: string, kind: string) => ({
      id, name, kind, device: "", option: "", details: "", pin: "", mcuPin: "", direction: "", document: "loads.xlsx",
      quote: "sheet Loads, row 4", source: "table",
    });
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "loads.xlsx", ok: true, chars: 400, error: "" }], requirement: { ai: 1, di: 1 }, functions: [],
      provider: "keyword search", evidence: [], signals: [s("s1", "Oil pressure", "ai"), s("s2", "Door switch", "di")],
    });
    const onFinish = vi.fn().mockResolvedValue({ workspace: null, warning: null });
    render(<SetupWizard onFinish={onFinish} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "loads.xlsx")]);
    await cont();                       // H/W Signals (inputs and outputs)
    await cont();                       // Connector mapping
    const section = await screen.findByLabelText("Signals from your documents");
    await userEvent.click(within(section).getByRole("button", { name: "Do not consider Door switch" }));
    expect(within(section).getByText("Not considered")).toBeInTheDocument();
    expect(within(section).getByRole("combobox", { name: "Pin for Door switch" })).toBeDisabled();
    // taken back, then left out again
    await userEvent.click(within(section).getByRole("button", { name: "Consider Door switch again" }));
    expect(within(section).queryByText("Not considered")).not.toBeInTheDocument();
    await userEvent.click(within(section).getByRole("button", { name: "Do not consider Door switch" }));
    await userEvent.click(within(section).getByRole("button", { name: "Confirm Oil pressure" }));
    await cont(); await cont(); await cont();   // Features, K-Stack and IDE
    await cont(); // the Tests step
    expect(screen.getByLabelText("Signals not considered")).toHaveTextContent("Door switch");
    await userEvent.click(screen.getByRole("button", { name: /Create project/ }));
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    expect(onFinish.mock.calls[0][0].hardware.notConsidered).toEqual(["Door switch"]);
  });

  it("offers only the pins the HSIS allows, from the list and from the connector, and keeps names typed while mapping", async () => {
    const s = (id: string, name: string, kind: string) => ({
      id, name, kind, device: "", option: "", details: "", pin: "", mcuPin: "", direction: "", document: "loads.xlsx",
      quote: "sheet Loads, row 4", source: "table",
    });
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "loads.xlsx", ok: true, chars: 400, error: "" }], requirement: { ai: 1, di: 1 }, functions: [],
      provider: "keyword search", evidence: [], signals: [{ ...s("s1", "Oil pressure", "ai"), pin: "X9.05" }, s("s2", "Door switch", "di")],
    });
    const onFinish = vi.fn().mockResolvedValue({ workspace: null, warning: null });
    render(<SetupWizard onFinish={onFinish} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "loads.xlsx")]);
    await cont();                       // H/W Signals (inputs and outputs)
    await cont();                       // Connector mapping
    const section = await screen.findByLabelText("Signals from your documents");
    const oil = within(section).getByRole("combobox", { name: "Pin for Oil pressure" }) as HTMLSelectElement;
    expect(oil.value).toBe("ai:AN_IN_1");
    // a pin of another harness is said once above the list, and the totals are summed up
    expect(screen.getByRole("note")).toHaveTextContent(/name a pin of connector X9 \(X9\.05\), which .* does not have/);
    expect(screen.getByRole("status", { name: "Pin mapping summary" })).toHaveTextContent(/4 of 4 placed.*0 not placed.*0 of 2 decided/);
    expect(within(screen.getByRole("region", { name: "Not placed" })).getByText("Every signal has a pin.")).toBeInTheDocument();
    // a digital input cannot take an analog signal: shown, but not offered
    expect(within(oil).getByRole("option", { name: /IP-2 \(not allowed by the HSIS\)/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Use anyway/ })).not.toBeInTheDocument();
    // on the connector beside the list: a click on a pin of another function says why, and changes nothing
    const conn = screen.getByRole("complementary", { name: "Connectors" });
    await userEvent.click(within(section).getByRole("combobox", { name: "Pin for Oil pressure" }).closest("tr")!);
    await userEvent.click(within(conn).getByRole("button", { name: /^J1\.A2 IP-2/ }));
    expect(within(conn).getByRole("alert")).toHaveTextContent(/J1\.A2 \(IP-2\) cannot take it\. The document calls it an analog input, which needs an ADC/);
    expect(oil.value).toBe("ai:AN_IN_1");
    await userEvent.click(within(conn).getByRole("button", { name: /^J1\.A15 GND/ }));
    expect(within(conn).getByRole("alert")).toHaveTextContent("J1.A15 (GND) is a ground pin: no signal can be mapped to it.");
    // the door switch moves to IP-3 with a click on the connector
    await userEvent.click(within(section).getByRole("combobox", { name: "Pin for Door switch" }).closest("tr")!);
    await userEvent.click(within(conn).getByRole("button", { name: /^J1\.A3 IP-3/ }));
    expect((within(section).getByRole("combobox", { name: "Pin for Door switch" }) as HTMLSelectElement).value).toBe("di:IP-3");
    // renamed while mapping: the pin and the saved setup carry the new name
    await userEvent.clear(within(section).getByLabelText("Name of Door switch"));
    await userEvent.type(within(section).getByLabelText("Name of Door switch"), "HW_DoorSw");
    expect(within(conn).getByRole("button", { name: /^J1\.A3 IP-3, HW_DoorSw/ })).toBeInTheDocument();
    // the CAN bus of the Networks step is mapped too, to a CAN transceiver only
    const bus = within(section).getByRole("combobox", { name: "Pin for CAN 0" }) as HTMLSelectElement;
    expect(bus.value).toBe("can:CAN0");
    expect(within(bus).getByRole("option", { name: /IP-1 \(not allowed by the HSIS\)/ })).toBeDisabled();
    await userEvent.click(within(section).getByRole("button", { name: "Confirm Oil pressure" }));
    await cont(); await cont(); await cont();   // Features, K-Stack and IDE
    await cont(); // the Tests step
    await userEvent.click(screen.getByRole("button", { name: /Create project/ }));
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    const hw = onFinish.mock.calls[0][0].hardware;
    expect(hw.deviations).toEqual([]);
    expect(hw.pins).toContainEqual(expect.objectContaining({ pin: "A3", label: "HW_DoorSw", kind: "di" }));
  });
});

describe("H/W Signals", () => {
  it("merges the duplicates after a confirmation, counts the pins, and lets the engineer go on when the board is short", async () => {
    const s = (id: string, name: string, kind: string, document = "VCU_2W_Signal_Matrix.xlsx", source = "table") => ({
      id, name, kind, device: "", option: "", details: "", pin: "", mcuPin: "", direction: "", document, quote: "Hardwired_IO", source,
    });
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "VCU_2W_Signal_Matrix.xlsx", ok: true, chars: 400, error: "" }], requirement: { di: 4 }, functions: [],
      provider: "keyword search", evidence: [],
      signals: [s("s1", "HW_BrkSwF", "di"), s("s2", "FrontBrakeSwitch", "di", "Features.docx", "ai"), s("s3", "HW_BrkSwR", "di"),
        s("s4", "HW_KillSw", "di"), s("s5", "HW_SeatOccSw", "di"), s("s6", "HW_APS1_Volt", "ai"), s("s7", "HW_APS2_Volt", "ai")],
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "VCU");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "VCU_2W_Signal_Matrix.xlsx")]);
    await cont();                       // H/W Signals

    expect(screen.getByRole("tab", { name: "H/W Signals (7)" })).toHaveAttribute("aria-selected", "true");
    const table = screen.getByRole("table", { name: "Hardware signals" });
    expect(within(table).getByText("Looks like the same wire as FrontBrakeSwitch")).toBeInTheDocument();
    expect(within(table).queryByText(/Looks like the same wire as HW_APS2_Volt/)).not.toBeInTheDocument();   // two sensors, not one
    expect(within(table).getByText(/A numbered pair with HW_APS2_Volt: usually a redundant sensor/)).toBeInTheDocument();
    // the board was fixed on the board question: the pins needed are compared with it
    expect(await screen.findByText("Against Karnex Open ECU — Low variant.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connector mapping" })).toBeEnabled();

    await userEvent.click(within(table).getByRole("button", { name: "Duplicates of HW_BrkSwF" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "FrontBrakeSwitch is the same wire as HW_BrkSwF" }));
    expect(screen.queryByRole("checkbox", { name: "HW_APS1_Volt is the same wire as HW_BrkSwF" })).toBeInTheDocument();
    const group = screen.getByRole("group", { name: "Group of HW_BrkSwF" });
    await userEvent.click(within(group).getByRole("button", { name: "Merge into HW_BrkSwF" }));
    // nothing is removed before the engineer confirms
    const dialog = screen.getByRole("alertdialog", { name: "Merge duplicate signals" });
    expect(within(dialog).getByText("FrontBrakeSwitch")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(table).queryByText(/^Merged:/)).not.toBeInTheDocument();
    // marked and not merged: going on would keep the duplicate, so Connector mapping waits
    expect(screen.getByRole("button", { name: "Connector mapping" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /1 marked group is not merged/ })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "Clear the marks of HW_BrkSwF" })).toBeInTheDocument();
    expect(screen.getByText(/signals after the merge/).closest("p")).toHaveTextContent("7 signals after the merge");
    await userEvent.click(within(group).getByRole("button", { name: "Merge into HW_BrkSwF" }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Merge and remove 1 duplicate" }));
    expect(within(table).getByText("Merged: FrontBrakeSwitch removed")).toBeInTheDocument();
    expect(screen.getByText(/signals after the merge/).closest("p")).toHaveTextContent("6 signals after the merge");

    // the counts follow the merged list
    await userEvent.click(screen.getByRole("button", { name: "Set the counts to these" }));
    expect(screen.getByRole("tab", { name: "Counts" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("How many inputs and outputs?")).toBeInTheDocument();
    await cont();                       // Connector mapping

    // on the pins: more signals than pins; those without a pin are a warning, not a stop
    const section = await screen.findByLabelText("Signals from your documents");
    expect(within(section).getByRole("alert")).toHaveTextContent(/2 signals have no pin on Karnex Open ECU — Low variant: HW_SeatOccSw, HW_APS2_Volt\. You can go on/);
    expect(within(section).queryByLabelText("Name of FrontBrakeSwitch")).not.toBeInTheDocument();
    await userEvent.click(within(section).getByRole("button", { name: /^Confirm all/ }));
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });
});

describe("requirement issues", () => {
  it("files a document inside a package under the package", async () => {
    const { buildIssues } = await import("../Wizard/requirementIssues");
    const list = buildIssues({
      documents: [{ name: "Pkg.zip › docs › blob.bin", ok: false, chars: 0, error: "Unsupported file type: .bin" }],
      requirement: {}, evidence: [], functions: [], provider: "keyword search",
    });
    expect(list.map((i) => [i.file, i.title])).toEqual([["Pkg.zip", "Pkg.zip › docs › blob.bin could not be read"]]);
  });
});

describe("skipped files", () => {
  it("lists files without text as one check, not as errors", async () => {
    const { buildIssues } = await import("../Wizard/requirementIssues");
    const list = buildIssues({
      documents: [
        { name: "Pkg.zip › build › main.o", ok: false, skipped: true, chars: 0, error: "Skipped: .o is a compiled program" },
        { name: "Pkg.zip › build › app.elf", ok: false, skipped: true, chars: 0, error: "Skipped: .elf is a compiled program" },
        { name: "Pkg.zip › spec.docx", ok: true, chars: 10, error: "" },
      ],
      requirement: { can: 1 }, functions: [], provider: "keyword search",
      evidence: [{ key: "can", label: "CAN channels", value: 1, quote: "", document: "spec.docx", assumed: false }],
    });
    expect(list.map((i) => [i.severity, i.file, i.title])).toEqual([["check", "Pkg.zip", "2 files in Pkg.zip hold no text and were skipped"]]);
  });
});

describe("network nodes", () => {
  const matrix = {
    document: "VCU_2W_Signal_Matrix.xlsx", where: "CAN_Messages", kind: "matrix" as const, bus: "CAN",
    nodes: ["VCU", "MCU", "Cluster"],
    nodeList: [{ name: "VCU", tx: 2, rx: 1 }, { name: "MCU", tx: 1, rx: 1 }, { name: "Cluster", tx: 0, rx: 2 }],
    signals: [
      { name: "TorqueRequest", message: "VCU_Cmd", sender: "VCU", receivers: ["MCU"] },
      { name: "ReadyLamp", message: "VCU_Cmd", sender: "VCU", receivers: ["Cluster"] },
      { name: "MotorSpeed", message: "MCU_Fb", sender: "MCU", receivers: ["VCU", "Cluster"] },
    ],
    suggested: "",
  };

  it("asks which node is this ECU before the sync, and maps its Tx and Rx signals", async () => {
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "VCU_2W_Signal_Matrix.xlsx", ok: true, chars: 400, error: "" }],
      requirement: {}, evidence: [], functions: [], provider: "keyword search", networks: [matrix],
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), new File(["a"], "VCU_2W_Signal_Matrix.xlsx"), { applyAccept: false });
    await analysisBtn();
    // part of the analysis: which node this ECU is on each network
    const q = await screen.findByRole("region", { name: "Network nodes" }, { timeout: 8000 });
    // no node looked like this ECU: the sync waits for the answer
    expect(within(q).getByText(/1 file needs an answer/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync All" })).toBeDisabled();
    expect(screen.getByText("Choose the node of this ECU on each network first")).toBeInTheDocument();
    const pick = within(q).getByLabelText("This ECU in VCU_2W_Signal_Matrix.xlsx (CAN_Messages)");
    expect(within(pick).getByRole("option", { name: "VCU (sends 2, receives 1)" })).toBeInTheDocument();
    await userEvent.selectOptions(pick, "VCU");
    expect(within(q).getByText("Tx 2")).toBeInTheDocument();
    expect(within(q).getByText("Rx 1")).toBeInTheDocument();
    // not on this network is an answer too
    await userEvent.selectOptions(pick, "-");
    expect(within(q).getByText("not used")).toBeInTheDocument();
    await userEvent.selectOptions(pick, "VCU");
    await userEvent.click(screen.getByRole("button", { name: "Sync All" }));
    await waitFor(() => expect(screen.getByRole("status", { name: "Sync status" })).toHaveTextContent(/Synced/), { timeout: 8000 });
  });

  it("shows the documents' functions in one card and the AI's suggestions in another", async () => {
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "spec.docx", ok: true, chars: 400, error: "" }], requirement: {}, evidence: [], provider: "openai:gpt-test",
      functions: ["Lamp outage detection", "Central locking"],
      applications: [{ name: "Torque arbitration", inputs: ["Throttle"], outputs: ["Torque request"], note: "", document: "spec.docx" }],
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "spec.docx")]);
    await syncToFns();
    const docs = screen.getByRole("region", { name: "Functions from your requirement documents" });
    const ai = screen.getByRole("region", { name: "AI suggestions" });
    // the documents' functions and applications; the AI's "Central locking" is not repeated there
    expect(within(docs).getByDisplayValue("Lamp outage detection")).toBeInTheDocument();
    expect(within(docs).getByDisplayValue("Torque arbitration")).toBeInTheDocument();
    expect(within(docs).getByDisplayValue("Central locking")).toBeInTheDocument();
    expect(within(ai).getByDisplayValue("Wiper control")).toBeInTheDocument();
    expect(within(ai).queryByDisplayValue("Central locking")).not.toBeInTheDocument();
    // an own function goes with the documents' ones; the documents' can be unticked all at once
    await userEvent.type(within(docs).getByLabelText("Add a function"), "Horn control{enter}");
    expect(within(docs).getByText("added by you")).toBeInTheDocument();
    // nothing is ticked by default; the documents' functions can be ticked all at once
    expect(within(docs).getByLabelText("Include Torque arbitration")).not.toBeChecked();
    await userEvent.click(within(docs).getByRole("button", { name: "Tick all functions from the documents" }));
    expect(within(docs).getByLabelText("Include Torque arbitration")).toBeChecked();
    expect(within(ai).getByLabelText("Include Wiper control")).not.toBeChecked();
  });

  it("lets the reviewer correct a function: the change is checked, confirmed, shown everywhere and written to the AI Studio documents", async () => {
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "FS.docx", ok: true, chars: 400, error: "" }], requirement: {}, evidence: [], provider: "keyword search", functions: [],
      applications: [
        { name: "Power window", inputs: ["Window switch", "BCM_Lock"], outputs: ["Window motor"], inputVia: ["hw", "can"], outputVia: ["hw"],
          inputInfo: ["Switch on the door", ""], outputInfo: [""], note: "", document: "FS.docx" },
        { name: "Central locking", inputs: ["BCM_Lock"], outputs: ["Lock motor"], inputVia: ["can"], outputVia: ["hw"], note: "", document: "FS.docx" }],
    });
    const docs = vi.spyOn(ecuSelectClient, "updatedDocuments").mockResolvedValue([
      { name: "BCM_FS_REV_01_Power_window.docx", basedOn: "FS.docx", note: "Reviewed feature specification: 2 change(s) by the reviewer.", content: btoa("x") }]);
    URL.createObjectURL = vi.fn(() => "blob:x");
    const onFinish = vi.fn();
    render(<SetupWizard onFinish={onFinish} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "FS.docx")]);
    await syncToFns();
    await userEvent.click(screen.getByLabelText("Include Power window"));
    await userEvent.click(screen.getByLabelText("Include Central locking"));
    await userEvent.click(screen.getByRole("tab", { name: "Functions" }));
    // click an input in the diagram: the editor opens on that function
    await userEvent.click(within(screen.getByLabelText("Port diagram of Power window")).getByRole("button", { name: "Edit BCM_Lock" }));
    const ed = screen.getByRole("dialog", { name: "Edit Power window" });
    expect(within(ed).getByRole("button", { name: "Check and save…" })).toBeDisabled();
    // rename the CAN input (Central locking reads it too) and add a wired input without a name
    const name = within(ed).getByLabelText("Input 2 name");
    await userEvent.clear(name);
    await userEvent.type(name, "BCM_LockReq");
    await userEvent.click(within(ed).getByRole("button", { name: "Add input" }));
    await userEvent.click(within(ed).getByRole("button", { name: "Check and save…" }));
    // nothing is saved yet: the change, its impact and what is wrong are shown first
    expect(within(ed).getByRole("region", { name: "What changes" })).toHaveTextContent("Input BCM_Lock renamed to BCM_LockReq.");
    expect(within(ed).getByRole("region", { name: "Impact on the system" })).toHaveTextContent("BCM_Lock is also used by Central locking");
    expect(within(ed).getByRole("alert", { name: "Must be corrected" })).toHaveTextContent("An input has no name.");
    expect(within(ed).getByRole("button", { name: "Confirm and save" })).toBeDisabled();
    expect(within(screen.getByLabelText("Port diagram of Power window")).queryByText("BCM_LockReq")).not.toBeInTheDocument();
    // correct it, check again: a warning has to be acknowledged before saving
    await userEvent.click(within(ed).getByRole("button", { name: "Back to editing" }));
    await userEvent.type(within(ed).getByLabelText("Input 3 name"), "Child lock switch");
    await userEvent.click(within(ed).getByRole("button", { name: "Check and save…" }));
    const save = within(ed).getByRole("button", { name: "Confirm and save" });
    if (within(ed).queryByRole("alert", { name: "Warnings" })) {
      expect(save).toBeDisabled();
      await userEvent.click(within(ed).getByLabelText(/I have checked this/));
    }
    await userEvent.click(save);
    // saved: the diagram shows it at once, and a message says what to do with the documents
    expect(screen.queryByRole("dialog", { name: "Edit Power window" })).not.toBeInTheDocument();
    const ports = within(screen.getByLabelText("Port diagram of Power window"));
    expect(ports.getByText("BCM_LockReq")).toBeInTheDocument();
    expect(ports.getByRole("list", { name: "Require ports: Hardwired" })).toHaveTextContent("Child lock switch");
    expect(screen.getByText(/Saved 2 changes to Power window\..*update the AI Studio documents \(your original documents are not changed\)/)).toBeInTheDocument();
    // it can be edited again, any number of times
    await userEvent.click(ports.getByRole("button", { name: "Edit Child lock switch" }));
    const again = screen.getByRole("dialog", { name: "Edit Power window" });
    await userEvent.click(within(again).getByRole("button", { name: "Remove input Window switch" }));
    await userEvent.click(within(again).getByRole("button", { name: "Check and save…" }));
    await userEvent.click(within(again).getByRole("button", { name: "Confirm and save" }));
    const card = screen.getByRole("region", { name: "Reviewer changes" });
    expect(within(card).getByRole("status")).toHaveTextContent("3 changes saved in 1 function.");
    expect(within(card).getByRole("status")).toHaveTextContent("The AI Studio documents do not include them yet.");
    // the documents AI Studio writes get the corrections; the originals are only sent along to be copied
    await userEvent.click(within(card).getByRole("button", { name: "Update the AI Studio documents now" }));
    const sent = docs.mock.calls[0][2][0];
    expect(docs.mock.calls[0][0].map((f: File) => f.name)).toEqual(["FS.docx"]);
    expect(sent).toMatchObject({ function: "Power window", edited: true, document: "FS.docx" });
    expect(sent.inputs.map((x: { name: string; source: string }) => [x.name, x.source])).toEqual([["BCM_LockReq", "changed"], ["Child lock switch", "reviewer"]]);
    expect((sent.removed ?? []).map((x: { name: string }) => x.name)).toEqual(["Window switch"]);
    expect(sent.log).toHaveLength(3);
    expect(await within(card).findByRole("link", { name: "BCM_FS_REV_01_Power_window.docx" })).toBeInTheDocument();
    expect(within(card).getByRole("status")).toHaveTextContent("The AI Studio documents below include them.");
    // the details of a signal (bit position, length …) are editable too, and a wrong one is warned about
    await userEvent.click(within(screen.getByLabelText("Port diagram of Power window")).getByRole("button", { name: "Edit BCM_LockReq" }));
    const det = screen.getByRole("dialog", { name: "Edit Power window" });
    const box = within(det).getByRole("group", { name: "Details of Input 1" });          // opened on the clicked signal
    await userEvent.click(within(box).getByRole("button", { name: "Start bit" }));
    await userEvent.type(within(box).getByLabelText("Input 1 Start bit"), "60");
    await userEvent.click(within(box).getByRole("button", { name: "Length (bits)" }));
    await userEvent.type(within(box).getByLabelText("Input 1 Length (bits)"), "8");
    await userEvent.click(within(det).getByRole("button", { name: "Add requirement" }));
    await userEvent.type(within(det).getByLabelText("Requirement 1"), "Only with ignition on");
    await userEvent.click(within(det).getByRole("button", { name: "Check and save…" }));
    const changes = within(det).getByRole("region", { name: "What changes" });
    expect(changes).toHaveTextContent("Input BCM_LockReq: Start bit set to 60.");
    expect(changes).toHaveTextContent("Input BCM_LockReq: Length (bits) set to 8.");
    expect(changes).toHaveTextContent("Requirement added: Only with ignition on");
    expect(within(det).getByRole("alert", { name: "Warnings" })).toHaveTextContent("start bit 60 with length 8 does not fit in an 8-byte message");
    await userEvent.click(within(det).getByLabelText(/I have checked this/));
    await userEvent.click(within(det).getByRole("button", { name: "Confirm and save" }));
    // a requirement can also be typed straight on the page, for a function or for the whole ECU
    const extra = screen.getByRole("region", { name: "Additional requirements" });
    expect(within(extra).getByRole("list", { name: "Requirements you added" })).toHaveTextContent("Power window: Only with ignition on");
    await userEvent.type(within(extra).getByLabelText("Requirement text"), "Supply 9 to 16 V");
    await userEvent.click(within(extra).getByRole("button", { name: "Add requirement" }));
    expect(within(extra).getByRole("list", { name: "Requirements you added" })).toHaveTextContent("Whole ECU: Supply 9 to 16 V");
    await userEvent.click(within(screen.getByRole("region", { name: "Reviewer changes" })).getByRole("button", { name: /Update the AI Studio documents/ }));
    const last = docs.mock.calls[docs.mock.calls.length - 1];
    expect(last[3]).toEqual(["Supply 9 to 16 V"]);
    expect(last[2][0].requirements).toEqual(["Only with ignition on"]);
    expect(last[2][0].inputs[0].info).toContain("Start bit: 60 | Length (bits): 8");
    // undo gives the function back as the analysis found it
    await userEvent.click(within(screen.getByRole("region", { name: "Reviewer changes" })).getByRole("button", { name: "Undo these corrections" }));
    expect(within(screen.getByLabelText("Port diagram of Power window")).getByText("BCM_Lock")).toBeInTheDocument();
  });

  it("attaches the network files of the requirement documents to the buses and asks only for a confirmation", async () => {
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "VCU_Body_CAN.dbc", ok: true, chars: 400, error: "" }], requirement: { can: 2, lin: 1 }, evidence: [], provider: "keyword search",
      functions: [], applications: [],
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    // added on Collect system specifications: the networks under the file list take them straight away
    await userEvent.upload(screen.getByLabelText("Add requirement documents"),
      [new File(["a"], "VCU_Body_CAN.dbc"), new File(["b"], "VCU_Diagnostic_CAN.dbc"), new File(["c"], "VCU_LIN1.ldf"), new File(["d"], "VCU_UDS.kdd")], { applyAccept: false });
    expect(screen.getByText("Which networks does it connect to?")).toBeInTheDocument();
    const note = await screen.findByRole("group", { name: "Networks from your requirement documents" });
    expect(note).toHaveTextContent("2 CAN databases, 1 LIN description, 1 diagnostic file");
    // each bus is named after its file, carries the file, and the diagnostic bus is marked as such
    const can0 = screen.getByRole("group", { name: "CAN 0" }), can1 = screen.getByRole("group", { name: "CAN 1" });
    expect(within(can0).getByLabelText("Name")).toHaveValue("VCU Body CAN");
    expect(can0).toHaveTextContent("VCU_Body_CAN.dbc");
    expect(within(can1).getByLabelText("Name")).toHaveValue("VCU Diagnostic CAN");
    expect(within(can1).getByLabelText("Used for")).toHaveValue("Diagnostics (UDS)");
    expect(can1).toHaveTextContent("VCU_Diagnostic_CAN.dbc");
    // the file list above names them too
    const nets = screen.getByRole("group", { name: "LIN 0" }).closest(".spec__nets") as HTMLElement;
    expect(within(nets).getByText("VCU_LIN1.ldf")).toBeInTheDocument();
    expect(within(nets).getByText("VCU_UDS.kdd")).toBeInTheDocument();
    // the engineer confirms before the analysis
    expect(screen.getByRole("button", { name: "Analysis" })).toBeDisabled();
    await userEvent.click(within(note).getByLabelText("I have checked the networks and their files"));
    expect(screen.getByRole("button", { name: "Analysis" })).toBeEnabled();
  });

  it("lets the reviewer change a signal's details and add requirements, for a function and for the whole ECU", async () => {
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "FS.docx", ok: true, chars: 400, error: "" }], requirement: {}, evidence: [], provider: "keyword search", functions: [],
      applications: [{ name: "Power window", inputs: ["BCM_Lock"], outputs: ["Window motor"], inputVia: ["can"], outputVia: ["hw"],
        inputInfo: ["Lock request | Start bit: 8 | Length (bits): 2"], outputInfo: [""], note: "", document: "FS.docx" }],
    });
    const docs = vi.spyOn(ecuSelectClient, "updatedDocuments").mockResolvedValue([]);
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "FS.docx")]);
    await syncToFns();
    await userEvent.click(screen.getByLabelText("Include Power window"));
    await userEvent.click(screen.getByRole("tab", { name: "Functions" }));
    await userEvent.click(within(screen.getByLabelText("Port diagram of Power window")).getByRole("button", { name: "Edit BCM_Lock" }));
    const ed = screen.getByRole("dialog", { name: "Edit Power window" });
    // the details of the signal: its bit position and length can be changed, and new ones added
    // the clicked signal is opened with its details
    expect(within(ed).getByRole("button", { name: "Details of input BCM_Lock" })).toHaveAttribute("aria-expanded", "true");
    const details = within(ed).getByRole("group", { name: "Details of Input 1" });
    const bit = within(details).getByLabelText("Input 1 Start bit");
    expect(bit).toHaveValue("8");
    await userEvent.clear(bit);
    await userEvent.type(bit, "16");
    await userEvent.click(within(details).getByRole("button", { name: "Byte order" }));
    await userEvent.type(within(details).getByLabelText("Input 1 Byte order"), "Intel");
    await userEvent.click(within(ed).getByRole("button", { name: "Check and save…" }));
    expect(within(ed).getByRole("region", { name: "What changes" })).toHaveTextContent(/Input BCM_Lock: Start bit changed from 8 to 16/);
    expect(within(ed).getByRole("region", { name: "What changes" })).toHaveTextContent(/Byte order/);
    await userEvent.click(within(ed).getByRole("button", { name: "Confirm and save" }));
    // an additional requirement for the function and one for the whole ECU, entered on the Functions step
    const add = screen.getByRole("region", { name: "Additional requirements" });
    await userEvent.type(within(add).getByLabelText("Requirement text"), "Only when the ignition is on");
    await userEvent.selectOptions(within(add).getByLabelText("Requirement is for"), "Power window");
    await userEvent.click(within(add).getByRole("button", { name: "Add requirement" }));
    await userEvent.type(within(add).getByLabelText("Requirement text"), "Sleep current below 1 mA");
    await userEvent.selectOptions(within(add).getByLabelText("Requirement is for"), "Whole ECU");
    await userEvent.click(within(add).getByRole("button", { name: "Add requirement" }));
    const mine = within(add).getByRole("list", { name: "Requirements you added" });
    expect(mine).toHaveTextContent("Whole ECU: Sleep current below 1 mA");
    expect(mine).toHaveTextContent("Power window: Only when the ignition is on");
    // all of it goes into the AI Studio documents
    await userEvent.click(within(screen.getByRole("region", { name: "Reviewer changes" })).getByRole("button", { name: "Update the AI Studio documents now" }));
    const [, , items, general] = docs.mock.calls[0];
    expect(items[0]).toMatchObject({ function: "Power window", edited: true, requirements: ["Only when the ignition is on"] });
    expect(items[0].inputs[0]).toMatchObject({ name: "BCM_Lock", source: "changed" });
    expect(items[0].inputs[0].info).toContain("Start bit: 16");
    expect(general).toEqual(["Sleep current below 1 mA"]);
  });

  it("takes a board that does not cover the ECU's typical needs without a warning, and keeps the choice", async () => {
    const low = { ...board, id: "tiny", name: "Small board" };
    vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board, low]);
    vi.spyOn(ecuSelectClient, "match").mockResolvedValue({
      ecuNo: 1, recommendedVariantId: board.id, summary: "",
      matches: [
        { variantId: board.id, variantName: board.name, status: "full", recommended: true, reason: "Covers everything.", gaps: [], costRank: 2 },
        { variantId: "tiny", variantName: low.name, status: "partial", recommended: false, reason: "", gaps: ["CAN channels: needs 3, board has 2"], costRank: 1 },
      ],
    } as never);
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont();                       // the ECU, then "Is the hardware board already fixed?"
    await userEvent.click(await screen.findByRole("radio", { name: /Yes, the board is fixed/ }));
    const boards = await screen.findByRole("radiogroup", { name: "Karnex board" });
    await userEvent.click(within(boards).getByRole("radio", { name: /Small board/ }));
    // the requirements are not known yet: no warning, no shortfall, not shown in red (KARNEX, 2026-12-08 20:36)
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(boards).not.toHaveTextContent(/needs 3|recommended/);
    const picked = within(boards).getByRole("radio", { name: /Small board/ });
    expect(picked).toBeChecked();
    expect(picked.closest("label")).not.toHaveClass("is-gap");
    // on to the next step and back: the board is saved, shown locked with Edit; Edit keeps the same board chosen
    await cont();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("region", { name: "Saved hardware board" })).toHaveTextContent("Small board");
    expect(screen.queryByRole("radiogroup", { name: "Karnex board" })).not.toBeInTheDocument();
    await userEvent.click(within(await screen.findByRole("region", { name: "Saved hardware board" })).getByRole("button", { name: "Edit" }));
    expect(within(await screen.findByRole("radiogroup", { name: "Karnex board" })).getByRole("radio", { name: /Small board/ })).toBeChecked();
  });

  it("gives an added function inputs and outputs, reuses document signals, and writes updated documents", async () => {
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "m.xlsx", ok: true, chars: 400, error: "" }], requirement: {}, evidence: [], provider: "keyword search", functions: [],
      applications: [{ name: "Power window", inputs: ["Window switch"], outputs: ["Window motor"], inputVia: ["hw"], outputVia: ["hw"],
        inputInfo: ["Switch on the door"], outputInfo: [""], note: "", document: "m.xlsx" }],
    });
    const io = vi.spyOn(ecuSelectClient, "functionIo").mockResolvedValue({ function: "Wiper control", provider: "openai",
      inputs: [{ name: "Window switch", via: "hw", info: "Switch on the door", source: "document" }, { name: "RainLevel", via: "lin", info: "Rain sensor level", source: "ai" }],
      outputs: [{ name: "WiperCmd", via: "internal", info: "Wiper command", source: "ai" }] });
    const docs = vi.spyOn(ecuSelectClient, "updatedDocuments").mockResolvedValue([
      { name: "BCM_FS_ADD_01_Wiper_control.docx", basedOn: "", note: "New feature specification: 2 inputs, 1 outputs, 2 of them new signals.", content: btoa("x") },
      { name: "m_updated.xlsx", basedOn: "m.xlsx", note: "Copy of the original with 2 new signal rows appended and highlighted.", content: btoa("y") }]);
    URL.createObjectURL = vi.fn(() => "blob:x");
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "m.xlsx")]);
    await syncToFns();
    // a document function is never asked about; an AI suggestion is, with the document's signals passed along
    await userEvent.click(screen.getByLabelText("Include Power window"));
    expect(io).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("tab", { name: "Functions" }));
    await userEvent.click(screen.getByLabelText("Include Wiper control"));
    expect(io).toHaveBeenCalledWith(expect.any(Number), "Wiper control", [
      { name: "Window switch", via: "hw", info: "Switch on the door", dir: "in" }, { name: "Window motor", via: "hw", info: "", dir: "out" }], null);
    const added = await screen.findByRole("region", { name: "Added functions" });
    await waitFor(() => expect(within(added).getByRole("status")).toHaveTextContent("1 of 1 ticked function got inputs and outputs: 1 signal taken from your documents as they are, 2 new."));
    await userEvent.selectOptions(screen.getByLabelText("Function for the block diagram"), "Wiper control");
    const ports = screen.getByLabelText("Port diagram of Wiper control");
    expect(within(ports).getByRole("list", { name: "Require ports: LIN" })).toHaveTextContent("RainLevel");
    expect(within(ports).getByRole("list", { name: "Require ports: LIN" })).toHaveTextContent("new");
    expect(within(ports).getByRole("list", { name: "Provide ports: Internal" })).toHaveTextContent("WiperCmd");
    // the updated documents: new files, the originals are sent along untouched
    await userEvent.click(within(added).getByRole("button", { name: "Write the updated documents now" }));
    expect(docs.mock.calls[0][0].map((f: File) => f.name)).toEqual(["m.xlsx"]);
    expect(docs.mock.calls[0][2].map((a: { function: string }) => a.function)).toEqual(["Wiper control"]);
    const list = await within(added).findByRole("list", { name: "Updated documents" });
    expect(within(list).getByRole("link", { name: "m_updated.xlsx" })).toBeInTheDocument();
    expect(list).toHaveTextContent("From m.xlsx. Copy of the original with 2 new signal rows");
  });

  it("draws the ticked functions as blocks, a flow diagram and a flow chart that follow the selection", async () => {
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "m.xlsx", ok: true, chars: 400, error: "" }], requirement: {}, evidence: [], provider: "keyword search", functions: [],
      applications: [{ name: "Power window", inputs: ["Window switch"], outputs: ["Window motor"], note: "", document: "m.xlsx" }],
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "m.xlsx")]);
    await syncToFns();
    // nothing ticked: no viewer at all; a ticked function brings it with the function views
    expect(screen.queryByLabelText("Live hardware view")).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Include Power window"));
    await userEvent.click(screen.getByLabelText("Include Wiper control"));
    expect(screen.getByLabelText("Live hardware view")).toBeInTheDocument();
    // more room on request: the viewer hides and comes back
    await userEvent.click(screen.getByRole("button", { name: "Hide viewer" }));
    expect(screen.queryByLabelText("Live hardware view")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show viewer" }));
    await userEvent.click(screen.getByRole("tab", { name: "Functions" }));
    const blocks = screen.getByLabelText(/Function block diagram of/);
    // one function at a time, chosen in a list of the ticked ones
    const pick = within(blocks).getByLabelText("Function for the block diagram");
    expect(within(pick).getAllByRole("option").map((o) => o.textContent)).toEqual(["Power window", "Wiper control", "All 2 functions"]);
    expect(within(within(blocks).getByLabelText("Port diagram of Power window")).getByRole("list", { name: "Require ports: Hardwired" })).toHaveTextContent("Window switch");
    expect(within(blocks).queryByLabelText("Port diagram of Wiper control")).not.toBeInTheDocument();
    await userEvent.selectOptions(pick, "Wiper control");
    expect(within(blocks).getByLabelText("Port diagram of Wiper control")).toBeInTheDocument();
    await userEvent.selectOptions(pick, "*");
    expect(within(blocks).getByLabelText("Port diagram of Power window")).toBeInTheDocument();
    // untick a function: it leaves the diagram and the list
    await userEvent.click(screen.getByLabelText("Include Wiper control"));
    expect(within(screen.getByLabelText(/Function block diagram of/)).queryByLabelText("Port diagram of Wiper control")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Flow diagram" }));
    expect(screen.getByRole("img", { name: /Flow diagram of .*1 application/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Flow chart" }));
    expect(screen.getByRole("list", { name: "Flow chart of Power window" })).toBeInTheDocument();
  });

  it("shows a clicked function alone in the flow diagram, the block diagram and the flow chart", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await toIo(); await toFns();   // the board question, Collect, Analysis and Sync (no documents), H/W Signals, pins
    await userEvent.click(await screen.findByLabelText("Include Wiper control"));
    await userEvent.click(screen.getByLabelText("Include Central locking"));
    await userEvent.click(screen.getByDisplayValue("Wiper control"));
    expect(screen.getByText("Show all functions")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Functions" }));
    const blocks = screen.getByLabelText(/Function block diagram of/);
    expect(within(blocks).getByLabelText("Port diagram of Wiper control")).toBeInTheDocument();
    expect(within(blocks).queryByLabelText("Port diagram of Central locking")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Flow chart" }));
    expect(screen.getByRole("list", { name: "Flow chart of Wiper control" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Functions" }));
    await userEvent.selectOptions(screen.getByLabelText("Function for the block diagram"), "*");
    expect(within(screen.getByLabelText(/Function block diagram of/)).getByLabelText("Port diagram of Central locking")).toBeInTheDocument();
  });

  it("takes any number of documents", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    const many = Array.from({ length: 45 }, (_, i) => new File(["a"], `VCU2W_FS_${String(i + 1).padStart(2, "0")}.docx`));
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), many.slice(0, 30), { applyAccept: false });
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), many.slice(30), { applyAccept: false });
    expect(screen.getByText("45 specification files")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Specification files" })).getAllByRole("listitem")).toHaveLength(45);
  });

  it("takes the applications of the documents as functions even when the AI named none", async () => {
    vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "m.xlsx", ok: true, chars: 400, error: "" }], requirement: {}, evidence: [], provider: "keyword search", functions: [],
      applications: [{ name: "Power window", inputs: ["Switch"], outputs: ["Motor"], note: "", document: "m.xlsx" }],
    });
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont(); await fixBoard(); await cont(); // the ECU, then "Is the hardware board already fixed?" (Yes, Low variant)
    await analyse([new File(["a"], "m.xlsx")]);
    await syncToFns();
    expect(within(screen.getByRole("region", { name: "Functions from your requirement documents" })).getByDisplayValue("Power window")).toBeInTheDocument();
  });

  it("takes the node from the ECU name, and the choice gives the Tx and Rx lists", async () => {
    const { choicesOf, defaultNodes, netKey } = await import("../Wizard/networkNodes");
    const picked = defaultNodes([{ ...matrix, suggested: "VCU" }]);
    expect(picked).toEqual({ [netKey(matrix)]: "VCU" });
    expect(choicesOf([matrix], picked)).toEqual([{ document: matrix.document, where: "CAN_Messages", bus: "CAN", node: "VCU",
      tx: ["TorqueRequest", "ReadyLamp"], rx: ["MotorSpeed"] }]);
    expect(choicesOf([matrix], { [netKey(matrix)]: "-" })[0]).toMatchObject({ node: "", tx: [], rx: [] });
    // in a matrix, a side that is not stated is this ECU's
    const loose = { ...matrix, signals: [...matrix.signals, { name: "HornCmd", message: "", sender: "", receivers: ["Cluster"] },
      { name: "SOC", message: "", sender: "BMS", receivers: [] }] };
    expect(choicesOf([loose], picked)[0]).toMatchObject({ tx: ["TorqueRequest", "ReadyLamp", "HornCmd"], rx: ["MotorSpeed", "SOC"] });
    expect(choicesOf([{ ...loose, kind: "dbc" as const }], picked)[0]).toMatchObject({ tx: ["TorqueRequest", "ReadyLamp"], rx: ["MotorSpeed"] });
  });
});

describe("two views of one bus", () => {
  it("raises an issue when two sheets of a workbook disagree on Tx and Rx", async () => {
    const { buildIssues } = await import("../Wizard/requirementIssues");
    const scan = { documents: [{ name: "m.xlsx", ok: true, chars: 9, error: "" }], requirement: { can: 1 }, functions: [], provider: "keyword search",
      evidence: [{ key: "can" as const, label: "CAN channels", value: 1, quote: "", document: "m.xlsx", assumed: false }] };
    const nets = [
      { document: "m.xlsx", where: "CAN_Signals", bus: "CAN", node: "VCU", tx: ["A", "B"], rx: ["C"] },
      { document: "m.xlsx", where: "TxRx_Matrix", bus: "CAN", node: "VCU", tx: ["A", "B", "D"], rx: ["C"] },
      { document: "m.xlsx", where: "LIN_Frames_Signals", bus: "LIN", node: "VCU", tx: ["L"], rx: [] },
    ];
    const list = buildIssues(scan, false, nets);
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("CAN_Signals and TxRx_Matrix disagree on what VCU sends and receives");
    expect(list[0].detail).toContain("Signals not the same in both: D.");
  });
});
