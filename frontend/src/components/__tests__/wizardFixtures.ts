import type { PortPinPlan, ProjectWorkspace, WorkspaceOptions } from "../../api/workspaceClient";
import type {
  CatalogEcu,
  IoRequirement,
  KarnexVariant,
  MatchResult,
  VariantMatch,
} from "../../api/ecuSelectClient";

export const req = (over: Partial<IoRequirement> = {}): IoRequirement => ({
  di: 2, ai: 1, wss: 0, hsOut: 2, lsOut: 0, hbridge: 1, pwmOut: 0, can: 1, lin: 1,
  ethernet: 0, flexray: 0, kline: 0, specials: [], ...over,
});

export const ecu = (no: number, name: string, category: string): CatalogEcu => ({
  no, name, category, abbr: name.split(" ")[0], primaryFunction: "Controls things",
  typicalApplication: "", implementationNote: "", priority: "", aliases: [], requirement: req(),
});

const pin = (p: string, signal: string, kind: string, group: string, order: number) =>
  ({ pin: p, signal, kind, group, order });

// A small board: 3 DI, 1 AI, 2 HS, 2 motor drivers, 1 CAN, 1 LIN.
export const board: KarnexVariant = {
  id: "low", name: "Karnex Open ECU — Low variant", tier: "Low", source: "HSIS",
  mcu: "Renesas RH850/F1K (100-pin)", mcuVendor: "Renesas", mcuAssumed: true, supply: "9–28 V",
  dedicated: false, features: [], notes: [],
  resources: { di: 3, ai: 1, wss: 0, hsOut: 2, lsOut: 0, hbridge: 2, pwmOut: 2, can: 1, lin: 1, ethernet: 0, flexray: 0, kline: 0 },
  peripherals: [
    { id: "spi", label: "SPI", instances: "CSIG, CSIH", help: "Serial link to driver ICs", max: 2, modules: ["Spi"] },
    { id: "i2c", label: "I2C", instances: "RIIC", help: "Two-wire bus", max: null, modules: [] },
    { id: "timer", label: "FTM timers", instances: "FTM0 to FTM3", help: "PWM and capture", max: 4, modules: ["Pwm", "Icu"] },
    { id: "hsm", label: "Security module", instances: "ICU-S", help: "Keys and secure boot", max: 1, modules: ["Hsm"] },
  ],
  connectors: [{
    id: "J1", title: "Signal connector",
    blocks: [{
      prefix: "A", rows: 2,
      pins: [
        pin("A1", "IP-1", "di", "IP-1", 1), pin("A2", "IP-2", "di", "IP-2", 2), pin("A3", "IP-3", "di", "IP-3", 3),
        pin("A4", "AN_IN_1", "ai", "AN_IN_1", 1), pin("A5", "OUT_1", "hsOut", "OUT_1", 1), pin("A6", "OUT_2", "hsOut", "OUT_2", 2),
        pin("A7", "M1_OUT1", "hbridge", "M1", 1), pin("A8", "M1_OUT2", "hbridge", "M1", 1),
        pin("A9", "M2_OUT1", "hbridge", "M2", 2), pin("A10", "M2_OUT2", "hbridge", "M2", 2),
        pin("A11", "CAN0-H", "can", "CAN0", 1), pin("A12", "CAN0-L", "can", "CAN0", 1),
        pin("A13", "LIN0", "lin", "LIN0", 0), pin("A14", "BAT(+ve)", "power", "BAT", 0),
        pin("A15", "GND", "gnd", "GND", 0), pin("A16", "", "nc", "", 0),
      ],
    }],
  }],
};

export const vm = (id: string, over: Partial<VariantMatch> = {}): VariantMatch => ({
  variantId: id, variantName: id === "low" ? board.name : `Karnex ${id}`, tier: id, mcu: "MCU",
  status: "full", score: 100, checks: [], gaps: [], externalNeeds: [],
  reason: "All required I/O and communication channels fit on this board.", recommended: false, ...over,
});

export const matchResult = (e: CatalogEcu, r: IoRequirement): MatchResult => ({
  ecu: e, requirement: r, recommendedVariantId: "low", summary: "",
  matches: [vm("low", { recommended: true }), vm("high")],
});


export const workspaceOptions: WorkspaceOptions = {
  defaultLocation: "D:\\ECU Projects",
  folders: [
    { key: "userData", name: "01_User_Data", purpose: "Files you supply: DBC files, documents" },
    { key: "kstack", name: "02_KStack", purpose: "K-Stack project, module configuration, inputs" },
    { key: "workspace", name: "03_Workspace", purpose: "IDE project for the chosen platform" },
    { key: "aiData", name: "04_AI_Data", purpose: "What the assistant decided and generated" },
  ],
  kstack: [{ id: "kstack0", label: "KSTACK Configurator", path: "C:\\Program Files\\KSTACK Configurator\\KstackConfigurator.exe", found: true, vendors: [], note: "" }],
  platforms: [
    { id: "aurix", label: "AURIX Development Studio", path: "", found: false, vendors: ["Infineon"], note: "" },
    { id: "s32ds", label: "NXP S32 Design Studio", path: "C:\\NXP\\S32DS\\s32ds.exe", found: true, vendors: ["NXP"], note: "" },
    { id: "e2studio", label: "Renesas e2 studio", path: "", found: false, vendors: ["Renesas"], note: "" },
  ],
  canBrowse: false,
};

export const workspace: ProjectWorkspace = {
  projectId: "p1", projectName: "Truck BCM",
  root: "D:\\ECU Projects\\Truck BCM",
  userData: "D:\\ECU Projects\\Truck BCM\\01_User_Data",
  kstack: "D:\\ECU Projects\\Truck BCM\\02_KStack",
  workspace: "D:\\ECU Projects\\Truck BCM\\03_Workspace",
  aiData: "D:\\ECU Projects\\Truck BCM\\04_AI_Data",
  kstackExe: workspaceOptions.kstack[0].path, platformId: "s32ds", platformLabel: "NXP S32 Design Studio", platformExe: "",
  kpaPath: "D:\\ECU Projects\\Truck BCM\\02_KStack\\Truck_BCM.kpa",
  portXmlPath: "D:\\ECU Projects\\Truck BCM\\02_KStack\\Config\\Port.xml",
  ideProjectPath: "D:\\ECU Projects\\Truck BCM\\03_Workspace\\Truck_BCM",
  genFolder: "", device: { vendor: "Renesas", family: "RH850", part: "RH850F1K", package: "LQFP100" },
  modules: ["Mcu", "Port", "Dio", "Can"],
  dbcFiles: [{ name: "Body_CAN.dbc", path: "", kstackPath: "", channel: "CAN0", network: "Body_CAN", nodes: ["BCM"], node: "BCM", messages: 12, signals: 80, sha256: "", bytes: 100 }],
  pinsConfigured: 2, pinsTotal: 3, pinsToCheck: 1,
  items: [
    { key: "folders", title: "Project folder", path: "D:\\ECU Projects\\Truck BCM", detail: "01_User_Data, 02_KStack, 03_Workspace, 04_AI_Data", ok: true },
    { key: "kstack", title: "K-Stack project", path: "D:\\ECU Projects\\Truck BCM\\02_KStack\\Truck_BCM.kpa", detail: "4 modules, 1 DBC file", ok: true },
    { key: "pinmap", title: "Pin mapping (Port module)", path: "", detail: "2 of 3 MCU pins configured", ok: true },
    { key: "workspace", title: "Workspace project", path: "", detail: "NXP S32 Design Studio", ok: true },
  ],
  notes: ["1 pins use a function that K-Stack's pad list does not offer."],
  createdAt: "", updatedAt: "",
};

const portPin = (p: Partial<PortPinPlan>): PortPinPlan => ({
  mcuPin: "1", pad: "PIN1", signal: "DI_uC_IP1", function: "Digital Input", description: "", kind: "di", channel: 1,
  role: "channel", used: true, direction: "IN", mode: "GPIO", muxSignal: "", level: "LOW", modeKnown: true,
  connector: "J1.A1", label: "", ...p,
});
export const pinPlan: PortPinPlan[] = [
  portPin({ label: "Door ajar" }),
  portPin({ mcuPin: "25", pad: "PIN25", signal: "CAN2_TXD", kind: "can", direction: "OUT", mode: "CTXD1", muxSignal: "CTXD1", modeKnown: false, connector: "J1.B3" }),
  portPin({ mcuPin: "3", pad: "PIN3", signal: "DI_uC_IP3", used: false, connector: "" }),
];
