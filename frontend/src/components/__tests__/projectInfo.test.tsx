import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectInfoPanel, suggestCode } from "../Tabs/ProjectInfoPanel";
import { projectInfoClient, type ProjectDocuments, type ProjectInfo } from "../../api/projectInfoClient";
import { EmptyWorkspace } from "../EmptyWorkspace";
import { authClient } from "../../api/authClient";
import { projectClient } from "../../api/projectClient";
import type { ProjectSetup } from "../../types/project";

const blank = (): ProjectInfo => ({
  projectCode: "", status: "",
  customer: { oem: "", plant: "", partNumber: "", projectCode: "" },
  contacts: { customerTechLead: "", customerPurchasing: "", ourProjectManager: "", ourSystemLead: "", ourQualityLead: "", ourSales: "" },
  commercial: { rfiNumber: "", rfiDate: "", rfqNumber: "", rfqDate: "", quoteRef: "", targetPrice: "", annualVolumes: "", poRef: "" },
  milestones: { kickoff: "", aSample: "", bSample: "", cSample: "", dv: "", pv: "", ppap: "", sop: "" },
  technical: { mcu: "", autosar: "", networks: [], supplyVoltage: "", temperatureRange: "" },
  compliance: { asil: "", cybersecurity: "", aspice: "", customerStandards: "" },
  updatedAt: "",
});
const noDocs = (): ProjectDocuments => ({ customer_specs: [], sor: [], nda: [], change_requests: [] });
const facts = { domain: "Braking and vehicle dynamics", ecu: "ABS ECU", ecuAbbr: "ABS", mcu: "TC4D7", networks: ["CAN FD", "LIN"], folder: "D:\\ECU Projects\\Truck ABS" };

let docs: ProjectDocuments;
beforeEach(() => {
  vi.restoreAllMocks();
  docs = noDocs();
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ detail: "Not found" }), { status: 404 }));
  vi.spyOn(projectInfoClient, "get").mockResolvedValue({ ...blank(), customer: { ...blank().customer, oem: "Acme Trucks" } });
  vi.spyOn(projectInfoClient, "documents").mockImplementation(async () => docs);
});

const mount = () => render(<ProjectInfoPanel project={{ id: "p1", name: "Truck ABS" }} facts={facts} onChangeEcu={vi.fn()} />);

describe("Project information", () => {
  it("shows the summary strip with the domain read-only, and the cards with their counts", async () => {
    mount();
    const area = await screen.findByRole("region", { name: "Project information" });
    expect(area).toHaveTextContent("Truck ABS");
    expect(area).toHaveTextContent("Braking and vehicle dynamics");
    expect(area).toHaveTextContent("Chosen at creation");
    expect(screen.queryByRole("textbox", { name: /domain/i })).not.toBeInTheDocument();
    for (const h of ["Customer", "Contacts", "Commercial", "Milestones", "Technical baseline", "Compliance", "Documents", "Studio settings"])
      expect(screen.getByRole("heading", { name: h })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Customer" })).getByText("1 of 4")).toBeInTheDocument();
    // MCU and networks from the ECU set-up, not typed again
    const tech = screen.getByRole("region", { name: "Technical baseline" });
    expect(tech).toHaveTextContent("TC4D7");
    expect(tech).toHaveTextContent("CAN FD, LIN");
    expect(within(tech).getByText("2 of 5")).toBeInTheDocument();
    expect(screen.getByText(/of \d+ fields filled/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Studio settings" })).toHaveTextContent("D:\\ECU Projects\\Truck ABS");
  });

  it("saves by itself after a change, with the status chip and the code", async () => {
    const save = vi.spyOn(projectInfoClient, "save").mockImplementation(async (_id, i) => i);
    mount();
    await screen.findByRole("region", { name: "Project information" });
    await userEvent.click(screen.getByRole("radio", { name: "RFQ" }));
    expect(screen.getByRole("radio", { name: "RFQ" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("button", { name: `Use ${suggestCode("ABS ECU", "ABS")}` }));
    await userEvent.type(screen.getByLabelText("Plant"), "Pune");
    await vi.waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 3000 });
    const last = save.mock.calls[save.mock.calls.length - 1][1];
    expect(last).toMatchObject({ status: "RFQ", projectCode: suggestCode("ABS ECU", "ABS"), customer: { oem: "Acme Trucks", plant: "Pune" } });
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(suggestCode("ABS ECU", "ABS", new Date("2026-12-07"))).toBe("KX-26-ABS-001");
  });

  it("adds documents to a slot and removes one after a confirmation", async () => {
    const add = vi.spyOn(projectInfoClient, "addDocuments").mockImplementation(async (_id, slot, files) => {
      docs = { ...docs, [slot]: files.map((f) => ({ name: f.name, size: f.size, addedAt: "2026-12-07T10:00:00Z" })) };
      return docs[slot];
    });
    const remove = vi.spyOn(projectInfoClient, "removeDocument").mockImplementation(async () => { docs = noDocs(); });
    mount();
    await screen.findByRole("region", { name: "Project information" });
    await userEvent.upload(screen.getByLabelText("Add files to NDA"), [new File(["x"], "NDA signed.pdf")]);
    expect(add).toHaveBeenCalledWith("p1", "nda", expect.any(Array));
    expect(await within(screen.getByRole("list", { name: "NDA" })).findByText("NDA signed.pdf")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Documents" })).getByText("1 of 4")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove NDA signed.pdf" }));
    expect(remove).not.toHaveBeenCalled();                 // asked first
    await userEvent.click(screen.getByRole("button", { name: "Yes, remove" }));
    expect(remove).toHaveBeenCalledWith("p1", "nda", "NDA signed.pdf");
    await vi.waitFor(() => expect(screen.queryByText("NDA signed.pdf")).not.toBeInTheDocument());
  });

  it("lets the networks be planned while the ECU set-up has none", async () => {
    render(<ProjectInfoPanel project={{ id: "p1", name: "Truck ABS" }} facts={{ ...facts, mcu: "", networks: [] }} />);
    await screen.findByRole("region", { name: "Project information" });
    const tech = screen.getByRole("region", { name: "Technical baseline" });
    expect(within(tech).getByLabelText("MCU (planned)")).toBeInTheDocument();
    await userEvent.click(within(tech).getByRole("button", { name: "CAN" }));
    expect(within(tech).getByRole("button", { name: "CAN" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("My projects card", () => {
  it("shows the customer and the project status from the project information", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: { username: "asha", name: "Asha", role: "engineer" } });
    vi.spyOn(projectClient, "list").mockResolvedValue([{ id: "p1", name: "Truck ABS", status: "in_progress", ecuType: null,
      updatedAt: new Date().toISOString(), customer: "Acme Trucks", projectStatus: "Nominated" }]);
    render(<EmptyWorkspace onCreateNew={vi.fn()} onOpenExisting={vi.fn()} onImportRequirements={vi.fn()} onCreateRequirementsManually={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    const card = await screen.findByRole("button", { name: /Truck ABS/ });
    expect(card).toHaveTextContent("Acme Trucks");
    expect(within(card).getByTitle("Project status")).toHaveTextContent("Nominated");
  });
});

const oldSetup = (): ProjectSetup => ({
  customer: "Old Customer Ltd", vehiclePlatform: "EV-1", ecuName: null, ecuType: null, description: null, vehicleSegment: null,
  developmentStandard: "unknown", targetOS: null, microcontroller: null, compiler: null, ide: null, kstackLocation: null,
  outputDir: null, sourceDir: null, simulationTool: null, vcsRepo: null, confidentiality: "internal",
});

describe("the old setup form's fields, in the cards", () => {
  it("saves the toolchain and studio fields to the project's set-up, which the build and K-Stack read", async () => {
    vi.spyOn(projectInfoClient, "get").mockResolvedValue(blank());
    vi.spyOn(projectInfoClient, "save").mockImplementation(async (_id, i) => i);
    const saveSetup = vi.fn(async (_s: ProjectSetup) => undefined);
    render(<ProjectInfoPanel project={{ id: "p1", name: "Truck ABS", setup: oldSetup() }} facts={facts} onSaveSetup={saveSetup} />);
    await screen.findByRole("region", { name: "Project information" });
    const tool = screen.getByRole("region", { name: "Toolchain" });
    await userEvent.type(within(tool).getByLabelText("Preferred compiler"), "TASKING");
    await userEvent.selectOptions(within(tool).getByLabelText("Development standard"), "autosar_classic");
    await userEvent.type(within(screen.getByRole("region", { name: "Studio settings" })).getByLabelText("K-Stack install / service location"), "C:\KStack");
    await vi.waitFor(() => expect(saveSetup.mock.calls[saveSetup.mock.calls.length - 1]?.[0]).toMatchObject(
      { compiler: "TASKING", developmentStandard: "autosar_classic", kstackLocation: "C:\KStack", vehiclePlatform: "EV-1" }), { timeout: 3000 });
    expect(screen.queryByText("Save setup")).not.toBeInTheDocument();
  });

  it("shows an older project's customer until the card has one, and keeps both the same when it is typed", async () => {
    vi.spyOn(projectInfoClient, "get").mockResolvedValue(blank());
    const save = vi.spyOn(projectInfoClient, "save").mockImplementation(async (_id, i) => i);
    const saveSetup = vi.fn(async (_s: ProjectSetup) => undefined);
    render(<ProjectInfoPanel project={{ id: "p1", name: "Truck ABS", setup: oldSetup() }} facts={facts} onSaveSetup={saveSetup} />);
    await screen.findByRole("region", { name: "Project information" });
    const oem = screen.getByLabelText("OEM / customer");
    expect(oem).toHaveValue("Old Customer Ltd");
    expect(screen.getByLabelText("Vehicle platform")).toHaveValue("EV-1");
    await userEvent.clear(oem);
    await userEvent.type(oem, "Acme");
    await vi.waitFor(() => expect(save.mock.calls[save.mock.calls.length - 1]?.[1].customer.oem).toBe("Acme"), { timeout: 3000 });
    expect(saveSetup.mock.calls[saveSetup.mock.calls.length - 1]?.[0]).toMatchObject({ customer: "Acme" });
  });
});
