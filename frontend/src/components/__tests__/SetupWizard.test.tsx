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

// Continue is enabled once the step's answers (and the folder check) are in.
const cont = async () => {
  const b = screen.getByRole("button", { name: "Continue" });
  await waitFor(() => expect(b).toBeEnabled());
  await userEvent.click(b);
};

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
    expect(screen.queryByLabelText("Which K-Stack is used?")).not.toBeInTheDocument();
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
    expect(await screen.findByDisplayValue("Central locking")).toBeInTheDocument();
    await cont();
    expect(screen.getByText("How many inputs and outputs?")).toBeInTheDocument();
    await waitFor(() => expect(ecuSelectClient.match).toHaveBeenLastCalledWith(
      0, expect.objectContaining({ can: 1, di: 0 }), expect.objectContaining({ name: "Tipper control unit" })));
  });

  it("walks name, domain, ECU and functions, I/O, networks, pins and creates the project", async () => {
    const onFinish = vi.fn().mockResolvedValue({ workspace, warning: null });
    const onDone = vi.fn();
    const open = vi.spyOn(workspaceClient, "open").mockResolvedValue({ ok: true, message: "K-Stack is starting with this project.", command: [] });
    vi.spyOn(workspaceClient, "get").mockResolvedValue(workspace);
    render(<SetupWizard onFinish={onFinish} onCancel={vi.fn()} onDone={onDone} />);

    await userEvent.type(screen.getByLabelText("Project name"), "Truck BCM");
    await cont();

    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();

    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    expect(await screen.findByDisplayValue("Central locking")).toBeInTheDocument();
    expect(screen.getByText(/Built-in suggestion/)).toBeInTheDocument();
    // the board is chosen here, as soon as the ECU is picked
    const boards = await screen.findByRole("radiogroup", { name: "Karnex board" });
    expect(within(boards).getByRole("radio", { name: /Low variant \(recommended\)/ })).toBeChecked();
    // the engineer can drop a suggestion and add their own
    await userEvent.click(screen.getByLabelText("Include Wiper control"));
    await userEvent.type(screen.getByLabelText("Add a function"), "Horn control{enter}");
    await cont();

    expect(screen.getByText("How many inputs and outputs?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More Digital inputs" }));
    await waitFor(() => expect(ecuSelectClient.match).toHaveBeenLastCalledWith(21, expect.objectContaining({ di: 3 }), null));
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
    await cont();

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
    await cont();

    expect(screen.getByText("What is wired to each pin?")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Karnex board" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change the board" })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Signal name for IP-1"), "Door ajar");
    await cont();

    // K-Stack and IDE, asked once the Open ECU is configured: the platform
    // starts on the one that suits the board's MCU (Renesas here)
    expect(screen.getByText("Which K-Stack and IDE for this Open ECU?")).toBeInTheDocument();
    expect(screen.getByText(/uses the Renesas RH850\/F1K/)).toBeInTheDocument();
    expect(screen.getByLabelText("Which K-Stack is used?")).toHaveValue(workspaceOptions.kstack[0].path);
    const platform = screen.getByLabelText("Which workspace platform?");
    await waitFor(() => expect(platform).toHaveValue("e2studio"));
    expect(within(platform).getByRole("option", { name: /e2 studio - recommended/ })).toBeInTheDocument();
    await userEvent.selectOptions(platform, "aurix");
    expect(screen.getByText(/AURIX Development Studio was not found on this computer/)).toBeInTheDocument();
    await cont();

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

    // what was created, and the hand-over to K-Stack
    expect(await screen.findByText("Truck BCM is ready")).toBeInTheDocument();
    expect(screen.getByText("K-Stack project")).toBeInTheDocument();
    expect(screen.getByText("Pin mapping (Port module)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open in K-Stack" }));
    expect(open).toHaveBeenCalledWith("p1", "kstack");
    expect(await screen.findByText("K-Stack is starting with this project.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Go to the project" }));
    expect(onDone).toHaveBeenCalled();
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
    expect(screen.getByText("Which ECU, and what should it do?")).toBeInTheDocument();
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
    expect(screen.getByText("No board yet")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await cont();
    expect(await screen.findByText("Fits")).toBeInTheDocument();
    // 3D is the default view; the test browser has no WebGL, so it says so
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

  it("reads requirement documents in the ECU step and chooses the board from them", async () => {
    const scan = vi.spyOn(ecuSelectClient, "scanRequirements").mockResolvedValue({
      documents: [{ name: "spec.txt", ok: true, chars: 400, error: "" }, { name: "scan.png", ok: false, chars: 0, error: "No text was found in the file." }],
      requirement: { can: 2, hsOut: 7 },
      evidence: [
        { key: "hsOut", label: "high-side outputs", value: 7, quote: "seven high-side outputs drive the lamps", document: "spec.txt", assumed: false },
        { key: "can", label: "CAN channels", value: 2, quote: "The ECU has 2 CAN channels", document: "spec.txt", assumed: false },
      ],
      functions: ["Lamp outage detection", "central locking"],
      provider: "openai:gpt-test",
    });
    const onFinish = vi.fn().mockResolvedValue({ workspace: null, warning: null });
    render(<SetupWizard onFinish={onFinish} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    // the documents are asked for in the domain step, several at once
    const files = [new File(["a"], "spec.txt", { type: "text/plain" }), new File(["b"], "scan.png", { type: "image/png" })];
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), files, { applyAccept: false });
    // asked twice: at once from the text, then with the AI
    await waitFor(() => expect(scan).toHaveBeenCalledWith(files, expect.any(String), true, expect.any(Function)));
    await waitFor(() => expect(scan).toHaveBeenLastCalledWith(files, expect.any(String)));
    expect(await screen.findByText(/Found in your documents \(read by the AI\)/)).toBeInTheDocument();
    expect(screen.getByText("seven high-side outputs drive the lamps")).toBeInTheDocument();
    expect(screen.getByText("No text was found in the file.")).toBeInTheDocument();
    await cont();

    // picking the ECU matches the board with the documents' counts on top of the typical ones
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await waitFor(() => expect(ecuSelectClient.match).toHaveBeenLastCalledWith(21, expect.objectContaining({ can: 2, hsOut: 7 }), null));
    expect(await screen.findByText(/Chosen from what your requirement documents ask for/)).toBeInTheDocument();
    expect(screen.getByText(/Using 2 counts from your requirement documents \(7 high-side outputs, 2 CAN channels\)/)).toBeInTheDocument();
    expect(await screen.findByDisplayValue("Central locking")).toBeInTheDocument();
    // new functions are added once, existing ones are not repeated
    expect(screen.getByDisplayValue("Lamp outage detection")).toBeInTheDocument();
    expect(screen.getAllByDisplayValue(/central locking/i)).toHaveLength(1);

    // back in the domain step a document can be removed: the rest is read again, none left means typical counts
    await userEvent.click(screen.getByRole("button", { name: "Change the documents" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove scan.png" }));
    await waitFor(() => expect(scan).toHaveBeenLastCalledWith([files[0]], expect.any(String)));
    await userEvent.click(screen.getByRole("button", { name: "Remove spec.txt" }));
    await waitFor(() => expect(screen.queryByText(/Found in your documents/)).not.toBeInTheDocument());
    await cont();
    expect(await screen.findByText(/Chosen from the inputs, outputs and networks this ECU needs/)).toBeInTheDocument();
    await waitFor(() => expect(ecuSelectClient.match).toHaveBeenLastCalledWith(21, expect.not.objectContaining({ hsOut: 7 }), null));
  });

  it("lets the board be decided after inputs, outputs and networks", async () => {
    render(<SetupWizard onFinish={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Project name"), "X");
    await cont();
    await userEvent.click(await screen.findByRole("radio", { name: /Body/ }));
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    const boards = await screen.findByRole("radiogroup", { name: "Karnex board" });
    // a board that fits outright stays pre-selected; deciding later is one click
    expect(within(boards).getByRole("radio", { name: /Low variant \(recommended\)/ })).toBeChecked();
    const later = within(boards).getByRole("radio", { name: /Decide after inputs, outputs and networks/ });
    expect(later).not.toBeChecked();
    await userEvent.click(later);
    expect(later).toBeChecked();
    expect(within(boards).getByRole("radio", { name: /Low variant/ })).not.toBeChecked();
    await cont();

    // step 4: every board's fit is shown, no board-specific limits or peripherals yet
    const fit = screen.getByRole("status", { name: "Boards that fit" });
    expect(within(fit).getByText(/Low variant/)).toBeInTheDocument();
    expect(within(fit).getByText("Karnex high")).toBeInTheDocument();
    expect(screen.queryByText(/on this board/)).not.toBeInTheDocument();
    expect(screen.getByText(/asked for once the board is confirmed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More SPI" })).not.toBeInTheDocument();
    expect(screen.getByText("Best fit so far, not confirmed")).toBeInTheDocument();
    await cont();
    expect(screen.getByRole("status", { name: "Boards that fit" })).toBeInTheDocument();
    await cont();

    // before the pins the board has to be confirmed
    expect(screen.getByText("Which board?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    const confirm = screen.getByRole("radiogroup", { name: "Confirm the Karnex board" });
    expect(within(confirm).getByRole("radio", { name: /Low variant \(best fit\)/ })).toBeChecked();
    expect(within(confirm).getByRole("radio", { name: /Karnex high/ })).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Use this board" }));
    expect(await screen.findByText("What is wired to each pin?")).toBeInTheDocument();
    expect(screen.getByText(/Board: .*Low variant/)).toBeInTheDocument();
    expect(screen.queryByText("Best fit so far, not confirmed")).not.toBeInTheDocument();
    // the peripherals of the confirmed board are asked for here
    expect(screen.getByRole("button", { name: "More SPI" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    // and the choice can be reopened
    await userEvent.click(screen.getByRole("button", { name: "Change the board" }));
    expect(screen.getByText("Which board?")).toBeInTheDocument();
  });

  it("suggests deciding later when no board fits outright", async () => {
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
    const boards = await screen.findByRole("radiogroup", { name: "Karnex board" });
    expect(within(boards).getByRole("radio", { name: /Decide after inputs, outputs and networks \(suggested\)/ })).toBeChecked();
    // the engineer can still take a board straight away
    await userEvent.click(within(boards).getByRole("radio", { name: /Low variant/ }));
    await cont();
    expect(screen.queryByRole("status", { name: "Boards that fit" })).not.toBeInTheDocument();
    expect(screen.getAllByText(/on this board/).length).toBeGreaterThan(0);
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
    await screen.findByRole("radiogroup", { name: "Karnex board" });

    const file = new File(["x"], "Trailer_HSIS.docx");
    await userEvent.upload(screen.getByLabelText("HSIS document"), file, { applyAccept: false });
    // the document is only read first: what was found is shown
    const found = await screen.findByRole("group", { name: "Board read from the HSIS document" });
    expect(read).toHaveBeenLastCalledWith(file, { save: false });
    expect(within(found).getByDisplayValue("TRAILER EBS ECU")).toBeInTheDocument();
    expect(within(found).getByText(/24 pins/)).toBeInTheDocument();
    expect(within(found).getByText(/Mystery_Net/)).toBeInTheDocument();
    await userEvent.type(within(found).getByPlaceholderText("For example S32K144"), "S32K146");

    // adding stores it, reloads the boards and matches again with the new one selected
    vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board, { ...mine, mcu: "S32K146" }]);
    vi.spyOn(ecuSelectClient, "match").mockImplementation(async (no, r) => {
      const m = matchResult(catalog.find((e) => e.no === no)!, r!);
      return { ...m, matches: [...m.matches, vm("hsis_trailer", { variantName: "TRAILER EBS ECU" })] };
    });
    await userEvent.click(within(found).getByRole("button", { name: "Add this board" }));
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(file, { save: true, name: "TRAILER EBS ECU", mcu: "S32K146" }));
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
    await screen.findByRole("radiogroup", { name: "Karnex board" });
    await userEvent.upload(screen.getByLabelText("HSIS document"), new File(["x"], "notes.docx"), { applyAccept: false });
    expect(await screen.findByText("No connector table was found.")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Board read from the HSIS document" })).not.toBeInTheDocument();
  });

  it("shows the counts from the text at once and lets the AI refine them", async () => {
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
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), new File(["a"], "spec.txt"), { applyAccept: false });
    // the quick result is on the page while the AI is still reading, and Continue is not held back
    expect(await screen.findByText(/Found in your documents \(keyword search\)/)).toBeInTheDocument();
    expect(screen.getByText(/The AI is reading the documents as well/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    finish({ ...quick, provider: "openai:gpt-test", requirement: { can: 2 },
      evidence: [{ key: "can", label: "CAN channels", value: 2, quote: "two CAN buses", document: "spec.txt", assumed: false }] });
    expect(await screen.findByText(/Found in your documents \(read by the AI\)/)).toBeInTheDocument();
    expect(screen.getByText("two CAN buses")).toBeInTheDocument();
    expect(screen.queryByText(/The AI is reading the documents as well/)).not.toBeInTheDocument();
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
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), new File(["a"], "loads.xlsx"), { applyAccept: false });
    expect(await screen.findByText(/3 named signals: Door switch, Hood switch, Rear fog lamp/)).toBeInTheDocument();
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await screen.findByRole("radiogroup", { name: "Karnex board" });
    await cont(); await cont(); await cont();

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

  it("leaves a signal out with Do not consider and shows the reading progress", async () => {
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
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), new File(["a"], "loads.xlsx"), { applyAccept: false });
    // the steps of the reading stay visible with what was found
    const prog = await screen.findByRole("status", { name: "Reading progress" });
    await waitFor(() => expect(within(prog).getByText(/Documents read in/)).toBeInTheDocument());
    expect(within(prog).getByText(/1 of 1 read; 0 counts, 2 signals found/)).toBeInTheDocument();
    expect(within(prog).getByText(/not available; the search result is used/)).toBeInTheDocument();
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await screen.findByRole("radiogroup", { name: "Karnex board" });
    await cont(); await cont(); await cont();
    const section = await screen.findByLabelText("Signals from your documents");
    await userEvent.click(within(section).getByRole("button", { name: "Do not consider Door switch" }));
    expect(within(section).getByText("Not considered")).toBeInTheDocument();
    expect(within(section).getByRole("combobox", { name: "Pin for Door switch" })).toBeDisabled();
    // taken back, then left out again
    await userEvent.click(within(section).getByRole("button", { name: "Consider Door switch again" }));
    expect(within(section).queryByText("Not considered")).not.toBeInTheDocument();
    await userEvent.click(within(section).getByRole("button", { name: "Do not consider Door switch" }));
    await userEvent.click(within(section).getByRole("button", { name: "Confirm Oil pressure" }));
    await cont(); await cont();
    expect(screen.getByLabelText("Signals not considered")).toHaveTextContent("Door switch");
    await userEvent.click(screen.getByRole("button", { name: /Create project/ }));
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    expect(onFinish.mock.calls[0][0].hardware.notConsidered).toEqual(["Door switch"]);
  });

  it("flags a pin of another function and keeps it only on Use anyway", async () => {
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
    await userEvent.upload(screen.getByLabelText("Add requirement documents"), new File(["a"], "loads.xlsx"), { applyAccept: false });
    await screen.findByText(/2 named signals/);
    await cont();
    await userEvent.click(screen.getByRole("radio", { name: /BCM/ }));
    await screen.findByRole("radiogroup", { name: "Karnex board" });
    await cont(); await cont(); await cont();
    const section = await screen.findByLabelText("Signals from your documents");
    const oil = within(section).getByRole("combobox", { name: "Pin for Oil pressure" }) as HTMLSelectElement;
    expect(oil.value).toBe("ai:AN_IN_1");
    // the other digital input is marked in the list, and choosing it is not taken silently
    expect(within(oil).getByRole("option", { name: /IP-2 \(other function\)/ })).toBeInTheDocument();
    await userEvent.selectOptions(oil, "di:IP-2");
    expect(within(section).getByRole("alert")).toHaveTextContent(/1 signal is on a pin whose HSIS function does not suit it/);
    expect(within(section).getByText(/Other function\. The document calls it an analog input, which needs an ADC/)).toBeInTheDocument();
    // Confirm all leaves it alone; Continue waits for the engineer's own decision
    await userEvent.click(within(section).getByRole("button", { name: "Confirm all 1" }));
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    await userEvent.click(within(section).getByRole("button", { name: "Use anyway for Oil pressure" }));
    expect(within(section).getByText("Used anyway")).toBeInTheDocument();
    await cont(); await cont();
    // the Review step lists it, and it is saved with the hardware
    const devs = screen.getByRole("list", { name: "Pins that differ from the HSIS" });
    expect(within(devs).getByText("Oil pressure")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Create project/ }));
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    const hw = onFinish.mock.calls[0][0].hardware;
    expect(hw.deviations).toEqual([expect.objectContaining({ signal: "Oil pressure", signalKind: "ai", channelKind: "di", pins: ["J1.A2"], level: "mismatch" })]);
  });
});
