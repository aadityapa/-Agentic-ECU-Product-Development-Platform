import { describe, expect, it } from "vitest";
import { functionFor, keepToSchema, kstackSignal, loadKnowledge, notGenerated, routePins, type Knowledge, type Pad } from "../../api/kstackKnowledge";
import type { KStackAgent } from "../../api/kstackAgent";

// pads of K-Stack's TC4D7 BGA292 device knowledge (0206 export), cut to what the tests use
const PADS: Pad[] = [{"pad": "P00_0", "port": "P00", "container": "PortContainer_P00", "pinId": 0, "features": [], "analogInputs": [], "functions": [{"signal": "ASCLIN3_TX", "instance": "ASCLIN3", "mode": "ALT3", "dir": "OUT", "alt": "alt3", "mux": "3", "portPinMode": "ALT3", "muxSignal": "ASCLIN3#ASCLIN3_TX"}], "fields": [{"name": "PortPinDirection", "default": "PORT_PIN_IN", "literals": ["PORT_PIN_IN", "PORT_PIN_OUT"]}, {"name": "PortPinMode", "default": "ALT0", "literals": ["ALT0", "ALT1", "ALT2", "ALT3", "ALT5"]}, {"name": "PortPinInitialMode", "default": "ALT0", "literals": ["ALT0", "ALT1", "ALT2", "ALT3", "ALT5"]}, {"name": "Drive_Mode", "default": "OPEN_DRAIN", "literals": ["OPEN_DRAIN", "PULL_DOWN", "PULL_UP"]}, {"name": "PortPinMuxSignal", "default": "", "literals": ["", "ASCLIN3#ASCLIN3_TX"]}]}, {"pad": "P02_0", "port": "P02", "container": "PortContainer_P02", "pinId": 0, "features": [], "analogInputs": [], "functions": [{"signal": "ASCLIN2_TX", "instance": "ASCLIN2", "mode": "ALT2", "dir": "OUT", "alt": "alt2", "mux": "2", "portPinMode": "ALT2", "muxSignal": "ASCLIN2#ASCLIN2_TX"}, {"signal": "CAN0_TXD00", "instance": "CAN0", "mode": "ALT5", "dir": "OUT", "alt": "alt5", "mux": "5", "portPinMode": "ALT5", "muxSignal": "CAN0#CAN0_TXD00"}], "fields": [{"name": "PortPinDirection", "default": "PORT_PIN_IN", "literals": ["PORT_PIN_IN", "PORT_PIN_OUT"]}, {"name": "PortPinMode", "default": "ALT0", "literals": ["ALT0", "ALT1", "ALT2", "ALT3", "ALT4", "ALT5", "ALT6", "ALT7"]}, {"name": "PortPinInitialMode", "default": "ALT0", "literals": ["ALT0", "ALT1", "ALT2", "ALT3", "ALT4", "ALT5", "ALT6", "ALT7"]}, {"name": "Drive_Mode", "default": "OPEN_DRAIN", "literals": ["OPEN_DRAIN", "PULL_DOWN", "PULL_UP"]}, {"name": "PortPinMuxSignal", "default": "", "literals": ["", "ASCLIN2#ASCLIN2_TX", "CAN0#CAN0_TXD00"]}]}, {"pad": "P02_1", "port": "P02", "container": "PortContainer_P02", "pinId": 1, "features": [], "analogInputs": [], "functions": [{"signal": "CAN0_RXD00A", "instance": "CAN0", "mode": "INPUT", "dir": "IN", "rxSel": "a", "rxSelValue": 0, "muxSignal": "CAN0#CAN0_RXD00A"}], "fields": [{"name": "PortPinDirection", "default": "PORT_PIN_IN", "literals": ["PORT_PIN_IN", "PORT_PIN_OUT"]}, {"name": "PortPinMode", "default": "ALT0", "literals": ["ALT0", "ALT1", "ALT2", "ALT3", "ALT4", "ALT6"]}, {"name": "PortPinInitialMode", "default": "ALT0", "literals": ["ALT0", "ALT1", "ALT2", "ALT3", "ALT4", "ALT6"]}, {"name": "Drive_Mode", "default": "OPEN_DRAIN", "literals": ["OPEN_DRAIN", "PULL_DOWN", "PULL_UP"]}, {"name": "PortPinMuxSignal", "default": "", "literals": ["", "CAN0#CAN0_RXD00A"]}]}, {"pad": "P40_0", "port": "P40", "container": "PortContainer_P40", "pinId": 0, "features": [], "analogInputs": ["TMADC1_CH12"], "functions": [], "fields": [{"name": "PortPinDirection", "default": "PORT_PIN_IN", "literals": ["PORT_PIN_IN", "PORT_PIN_OUT"]}, {"name": "PortPinMode", "default": "ALT0", "literals": ["ALT0", "ALT1"]}, {"name": "PortPinInitialMode", "default": "ALT0", "literals": ["ALT0", "ALT1"]}, {"name": "Drive_Mode", "default": "OPEN_DRAIN", "literals": ["OPEN_DRAIN", "PULL_DOWN", "PULL_UP"]}, {"name": "PortPinMuxSignal", "default": "", "literals": [""]}]}];
const kn: Knowledge = {
  device: { modules: [{ name: "Port", generation: "family" }, { name: "Spi", generation: "none" }, { name: "CanIf", generation: "generic" }] },
  pins: { pins: PADS },
  schemas: {
    Adc: { module: "Adc", generation: "family", containers: [{ type: "AdcConfigSet", children: [{ type: "AdcHwUnit", partLimit: 4,
      parameters: [{ name: "AdcClockSource", literals: ["ADC_CLOCK_SRC_FADC"], fixedValue: "ADC_CLOCK_SRC_FADC" }],
      children: [{ type: "AdcChannel", partLimit: 2, parameters: [{ name: "AdcChannelSampTime", min: "0", max: "255" }] }] }] }] },
    Icu: { module: "Icu", containers: [{ type: "IcuOptionalApis", parameters: [{ name: "IcuSetModeApi", fixedValue: false, fixedReason: "not implemented" }] }] },
  },
};

describe("K-Stack device knowledge", () => {
  it("reads the HSIS spelling of a function in K-Stack's", () => {
    expect(kstackSignal("CAN01_TXD")).toBe("CAN0_TXD01");
    expect(kstackSignal("CAN00_RXDA")).toBe("CAN0_RXD00A");
    expect(kstackSignal("ASCLIN3_ATX")).toBe("ASCLIN3_TX");
    expect(kstackSignal("GETH0_P0_RGMII_RCTL")).toBe("GETH0_P0_RGMII_RXCTL");
    expect(functionFor(PADS[1], "CAN00_TXD", "OUT")).toMatchObject({ signal: "CAN0_TXD00", portPinMode: "ALT5" });
    expect(functionFor(PADS[1], "T2CCU0_1", "OUT")).toBeNull();
  });

  it("routes each pin from its pad's functions and sends only the pad's own values", () => {
    const at = (n: string) => `Port/PortConfigSet/${n}`;
    const ops = [
      { op: "set", path: at("PortPin_HW_Lamp"), name: "PortPinMode", value: "GPIO" },
      { op: "set", path: at("PortPin_HW_Lamp"), name: "PortPinDirection", value: "PORT_PIN_OUT" },
      { op: "set", path: at("PortPin_HW_Lamp"), name: "Drive_Mode", value: "STRONG" },
      { op: "set", path: at("PortPin_CAN1_TXD"), name: "PortPinMode", value: "PERIPHERAL" },
      { op: "set", path: at("PortPin_CAN1_RXD"), name: "PortPinMode", value: "PERIPHERAL" },
      { op: "set", path: at("PortPin_X"), name: "PortPinMode", value: "GPIO" }];
    const r = routePins(ops, [
      { name: "PortPin_HW_Lamp", port: "P00_0", use: "gpio", direction: "OUT" },
      { name: "PortPin_CAN1_TXD", port: "P02_0", use: "peripheral", function: "CAN00_TXD", direction: "OUT" },
      { name: "PortPin_CAN1_RXD", port: "P02_1", use: "peripheral", function: "CAN00_RXDA", direction: "IN" },
      { name: "PortPin_X", port: "", use: "gpio", direction: "OUT" }], kn);
    const of = (n: string) => Object.fromEntries(r.operations.filter((o) => o.path === at(n)).map((o) => [o.name, o.value]));
    expect(of("PortPin_HW_Lamp")).toEqual({ PortPinMode: "ALT0", PortPinInitialMode: "ALT0", PortPinMuxSignal: "", PortPinDirection: "PORT_PIN_OUT" });
    expect(of("PortPin_CAN1_TXD")).toEqual({ PortPinMode: "ALT5", PortPinInitialMode: "ALT5", PortPinMuxSignal: "CAN0#CAN0_TXD00", PortPinDirection: "PORT_PIN_OUT" });
    // an input the CAN module selects itself: the pad stays in its default mode
    expect(of("PortPin_CAN1_RXD")).toEqual({ PortPinMode: "ALT0", PortPinInitialMode: "ALT0", PortPinMuxSignal: "CAN0#CAN0_RXD00A", PortPinDirection: "PORT_PIN_IN" });
    expect(of("PortPin_X")).toEqual({ PortPinMode: "GPIO" });                          // no pad known: left as it was
    expect(r.routed).toBe(3);
    expect(r.notes).toEqual(["PortPin_HW_Lamp Drive_Mode STRONG: not a value of pad P00_0"]);
  });

  it("routes PWM_OUT_M1 to its eGTM output and says when K-Stack's PortPinMode lacks the output's ALT slot", () => {
    // P34_1 / U11 of K-Stack's TC4D7 BGA292 export (0209), cut to what the test uses: eGTM outputs are ALT9, PortPinMode lists ALT0..ALT7
    const lits = ["ALT0", "ALT1", "ALT2", "ALT4", "ALT5", "ALT7"];
    const p34: Pad = { pad: "P34_1", port: "P34", container: "PortContainer_P34", pinId: 1, functions: [
      { signal: "ASCLIN4_TX", instance: "ASCLIN4", mode: "ALT2", dir: "OUT", portPinMode: "ALT2", muxSignal: "ASCLIN4#ASCLIN4_TX" },
      { signal: "EGTM_TOM1_13_TOUT146", instance: "EGTM", mode: "ALT9", dir: "OUT", alt: "alt9", mux: "9", muxSignal: "EGTM#EGTM_TOM1_13_TOUT146" }],
      fields: [{ name: "PortPinDirection", default: "PORT_PIN_IN", literals: ["PORT_PIN_IN", "PORT_PIN_OUT"] },
        { name: "PortPinMode", default: "ALT0", literals: lits }, { name: "PortPinInitialMode", default: "ALT0", literals: lits },
        { name: "PortPinMuxSignal", default: "", literals: ["", "ASCLIN4#ASCLIN4_TX", "EGTM#EGTM_TOM1_13_TOUT146"] }] };
    expect(functionFor(p34, "EGTM_TOM1_13_TOUT146", "OUT")).toMatchObject({ signal: "EGTM_TOM1_13_TOUT146", mode: "ALT9" });
    expect(functionFor(p34, "T2CCU0_1", "OUT")).toBeNull();          // the standby controller's timer: not a TriCore function
    const at = "Port/PortConfigSet/PortPin_PWM_OUT_M1";
    const ask = [{ name: "PortPin_PWM_OUT_M1", port: "P34_1", use: "peripheral", function: "EGTM_TOM1_13_TOUT146", direction: "OUT" }];
    const of = (r: { operations: { path?: string; name?: string; value?: unknown }[] }) => Object.fromEntries(r.operations.filter((o) => o.path === at).map((o) => [o.name, o.value]));
    const r = routePins([{ op: "set", path: at, name: "PortPinMode", value: "PERIPHERAL" }], ask, { ...kn, pins: { pins: [p34] } } as Knowledge);
    expect(of(r)).toEqual({ PortPinMuxSignal: "EGTM#EGTM_TOM1_13_TOUT146", PortPinDirection: "PORT_PIN_OUT" });
    expect(r.notes).toEqual(["PortPin_PWM_OUT_M1: EGTM_TOM1_13_TOUT146 is ALT9 on P34_1, which K-Stack's PortPinMode does not offer; the mode is left as K-Stack has it"]);
    // once K-Stack lists ALT9 the mode is sent
    const all = [...lits, "ALT9"];
    const p34b: Pad = { ...p34, fields: p34.fields.map((f) => (f.name === "PortPinMode" || f.name === "PortPinInitialMode" ? { ...f, literals: all } : f)) };
    const r2 = routePins([], ask, { ...kn, pins: { pins: [p34b] } } as Knowledge);
    expect(of(r2)).toEqual({ PortPinMode: "ALT9", PortPinInitialMode: "ALT9", PortPinMuxSignal: "EGTM#EGTM_TOM1_13_TOUT146", PortPinDirection: "PORT_PIN_OUT" });
    expect(r2.notes).toEqual([]);
  });

  it("keeps values to the part: literals, range, fixed values, and containers per parent within the part's limit", () => {
    const U = "Adc/AdcConfigSet/AdcHwUnit_0";
    const r = keepToSchema([
      { op: "set", path: U, name: "AdcClockSource", value: "ADC_CLOCK_SRC_FSPB" },
      { op: "set", path: "Icu/IcuOptionalApis", name: "IcuSetModeApi", value: "true" },
      { op: "insert", parent: U, type: "AdcChannel", name: "A" }, { op: "insert", parent: U, type: "AdcChannel", name: "B" },
      { op: "insert", parent: U, type: "AdcChannel", name: "C" }, { op: "insert", parent: "Adc/AdcConfigSet/AdcHwUnit_1", type: "AdcChannel", name: "D" },
      { op: "set", path: `${U}/A`, name: "AdcChannelSampTime", value: "300" },
      { op: "set", path: `${U}/B`, name: "AdcChannelSampTime", value: "20" }], kn);
    expect(r.operations.map((o) => o.name)).toEqual(["A", "B", "D", "AdcChannelSampTime"]);
    expect(r.dropped).toEqual([
      `${U} / AdcClockSource ADC_CLOCK_SRC_FSPB: fixed at ADC_CLOCK_SRC_FADC on this part`,
      "Icu/IcuOptionalApis / IcuSetModeApi true: fixed at false on this part (not implemented)",
      "C: AdcChannel is limited to 2 per AdcHwUnit_0 on this part",
      `${U}/A / AdcChannelSampTime 300: above 255`]);
  });

  it("generates only what K-Stack has a generator for on the part", () => {
    expect(notGenerated(kn, ["Port", "Spi", "CanIf", "Rte"])).toEqual(["Spi"]);
    expect(notGenerated(null, ["Spi"])).toEqual([]);
  });

  it("asks for every module's schema when the agent has swc-knowledge, the MCAL only otherwise, nothing without device-knowledge", async () => {
    const asked: string[] = [];
    const agent = (features: string[]) => ({ detect: async () => ({ features }), get: async (u: string) => { asked.push(u); return {}; } }) as unknown as KStackAgent;
    await loadKnowledge(agent(["device-knowledge", "swc-knowledge"]), "TC4D7", "LFBGA292");
    await loadKnowledge(agent(["device-knowledge"]), "TC4D7");
    expect(await loadKnowledge(agent(["swc"]), "TC4D7")).toBeNull();
    expect(asked).toEqual(["/api/devices/TC4D7/knowledge?modules=all&package=LFBGA292", "/api/devices/TC4D7/knowledge?modules=mcal"]);
  });
});
