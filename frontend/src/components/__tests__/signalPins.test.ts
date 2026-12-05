import { describe, it, expect } from "vitest";
import type { KarnexVariant, RequirementSignal } from "../../api/ecuSelectClient";
import { assignPins, blankRequirement, channelsOf, placementsFromSetup, toPinSetup } from "../Wizard/wizardModel";
import { boardChannels, deviationsOf, fnClass, judge, parsePin, placementsOf, proposePins, signalEdits } from "../Wizard/signalPins";

const pin = (pin: string, signal: string, kind: string, group: string, order: number) => ({ pin, signal, kind, group, order });
const board: KarnexVariant = {
  id: "t", name: "Test board", tier: "", source: "", mcu: "S32K144", mcuVendor: "NXP", mcuAssumed: false, supply: "",
  dedicated: false, resources: {}, features: [], notes: [],
  connectors: [
    { id: "X1", title: "Connector X1", blocks: [{ prefix: "", rows: 2, pins: [
      pin("1", "CAN0_H", "can", "CAN0", 0), pin("2", "CAN0_L", "can", "CAN0", 0),
      pin("3", "IP-1", "di", "IP-1", 1), pin("4", "IP-2", "di", "IP-2", 2), pin("5", "IP-3", "di", "IP-3", 3),
      pin("6", "GND", "gnd", "GND", 0),
    ] }] },
    { id: "X2", title: "Connector X2", blocks: [{ prefix: "A", rows: 2, pins: [
      pin("A1", "WSS_LF", "wss", "WSS_LF", 1), pin("A2", "WSS_RF", "wss", "WSS_RF", 2), pin("A3", "WSS_LR", "wss", "WSS_LR", 3),
      pin("A4", "IV_LR", "hsOut", "IV_LR", 1), pin("A5", "OV_LR", "hsOut", "OV_LR", 2), pin("A6", "OUT_3", "hsOut", "OUT_3", 3),
      pin("A7", "M1_OUT1", "hbridge", "M1", 1), pin("A8", "M1_OUT2", "hbridge", "M1", 1),
      pin("A9", "M2_OUT1", "hbridge", "M2", 2), pin("A10", "M2_OUT2", "hbridge", "M2", 2),
    ] }] },
  ],
  mcuMap: { "di:2": [{ mcuPin: "22", pad: "PTC5", signal: "DI_uC_IP2", function: "GPIO" }] },
};
let n = 0;
const sig = (name: string, kind: string, extra: Partial<RequirementSignal> = {}): RequirementSignal => ({
  id: `s${++n}`, name, kind, device: "", option: "", details: "", pin: "", mcuPin: "", direction: "",
  document: "loads.xlsx", quote: "sheet 1, row 2", source: "table", ...extra,
});

describe("proposing a pin for each named signal", () => {
  it("parses the ways sheets write a pin", () => {
    expect(parsePin("X2.A5")).toEqual({ conn: "X2", pin: "A5" });
    expect(parsePin("J1-07")).toEqual({ conn: "J1", pin: "7" });
    expect(parsePin("X2 / A11")).toEqual({ conn: "X2", pin: "A11" });
    expect(parsePin("pin 4")).toEqual({ conn: "", pin: "4" });
    expect(parsePin("somewhere")).toBeNull();
  });

  it("lists the board channels with the MCU pins behind them", () => {
    const ch = boardChannels(board);
    expect(ch.map((c) => c.id)).toEqual(["di:IP-1", "di:IP-2", "di:IP-3", "wss:WSS_LF", "wss:WSS_RF", "wss:WSS_LR",
      "hsOut:IV_LR", "hsOut:OV_LR", "hsOut:OUT_3", "hbridge:M1", "hbridge:M2", "can:CAN0"]);
    expect(ch.find((c) => c.id === "hbridge:M1")!.pins).toEqual(["X2.A7", "X2.A8"]);
    expect(ch.find((c) => c.id === "di:IP-2")!.mcu[0].pad).toBe("PTC5");
  });

  it("takes the named pin first, then the MCU pin, a matching name, then board order", () => {
    const s = [
      sig("Brake switch", "di"),                                   // order: first free after the named ones
      sig("Door switch", "di", { pin: "X1.4" }),                   // named pin IP-2... no: X1.4 is IP-2
      sig("Hood switch", "di", { mcuPin: "PTC5" }),                // wants IP-2 too, but the named pin won
      sig("Wheel speed rear left", "wss"),                         // name: LR
      sig("Inlet valve rear left", "hsOut", { device: "Solenoid valve", option: "Solenoid valve" }),
      sig("Lamp", "hsOut", { pin: "X1.3" }),                       // named pin is a digital input: warned
      sig("Fan", "pwmOut", { option: "Fan" }),                     // no PWM pins: spare motor driver
      sig("CAN0_H", "can"), sig("CAN0_L", "can"),                  // one bus
      sig("Mystery", "other"),
    ];
    const p = Object.fromEntries(proposePins(board, s, {}).map((x) => [x.signal.name, x]));
    expect(p["Door switch"].channel!.id).toBe("di:IP-2");
    expect(p["Door switch"].how).toBe("named");
    expect(p["Door switch"].reason).toBe("loads.xlsx, sheet 1, row 2 asks for X1.4, IP-2 on this board");
    expect(p["Hood switch"].how).toBe("order");                  // its MCU pin was taken
    expect(p["Brake switch"].channel!.id).toBe("di:IP-1");
    expect(p["Hood switch"].channel!.id).toBe("di:IP-3");
    expect(p["Wheel speed rear left"].channel!.id).toBe("wss:WSS_LR");
    expect(p["Wheel speed rear left"].how).toBe("name");
    expect(p["Inlet valve rear left"].channel!.id).toBe("hsOut:IV_LR");
    expect(p["Inlet valve rear left"].reason).toMatch(/IV_LR matches IV, LR/);
    expect(p["Lamp"].warning).toMatch(/X1.3 is asked for, but on this board it is a digital input/);
    expect(p["Lamp"].channel!.id).toBe("hsOut:OV_LR");
    expect(p["Fan"].channel!.id).toBe("hbridge:M1");
    expect(p["Fan"].servesAs).toBe("pwmOut");
    expect(p["Fan"].how).toBe("substitute");
    expect(p["CAN0_H"].channel!.id).toBe("can:CAN0");
    expect(p["CAN0_L"].channel!.id).toBe("can:CAN0");
    expect(p["Mystery"].channel).toBeNull();
    expect(p["Mystery"].reason).toMatch(/Not recognised/);
    expect(Object.values(p).every((x) => !x.confirmed)).toBe(true);
  });

  it("says when the board has no free channel left", () => {
    const s = [sig("A", "wss"), sig("B", "wss"), sig("C", "wss"), sig("D", "wss"), sig("E", "lsOut")];
    const p = proposePins(board, s, {});
    expect(p[3].channel).toBeNull();
    expect(p[3].reason).toBe("All 3 wheel-speed inputs of the board are taken");
    expect(p[4].reason).toBe("The Test board has no low-side output");
  });

  it("follows the engineer's choice and moves the others around it", () => {
    const s = [sig("Brake switch", "di"), sig("Door switch", "di")];
    const p = proposePins(board, s, { [s[1].id]: { channel: "di:IP-1", confirmed: true } });
    expect(p[1].channel!.id).toBe("di:IP-1");
    expect(p[1].how).toBe("user");
    expect(p[1].confirmed).toBe(true);
    expect(p[0].channel!.id).toBe("di:IP-2");
    const off = proposePins(board, s, { [s[0].id]: { channel: null, confirmed: true } });
    expect(off[0].channel).toBeNull();
    expect(off[0].reason).toBe("Left off the board by you");
    // a confirmed proposal keeps its reason
    const kept = proposePins(board, s, { [s[0].id]: { channel: "di:IP-1", confirmed: true, reason: "Next free digital input in board order" } });
    expect(kept[0].reason).toBe("Next free digital input in board order");
    // a pin the HSIS does not allow is not kept, even when chosen (an older choice): the signal is proposed again
    const odd = proposePins(board, s, { [s[0].id]: { channel: "hsOut:OUT_3", confirmed: true } });
    expect(odd[0].channel!.kind).toBe("di");
    expect(odd[0].confirmed).toBe(true);
    expect(odd[0].how).not.toBe("user");
  });

  it("puts the signals on exactly the proposed pins, with their names and devices", () => {
    const s = [sig("Door switch", "di", { pin: "X1.5" }), sig("Rear valve", "hsOut", { pin: "X2.A6", option: "Solenoid valve" }),
      sig("Fan", "pwmOut", { option: "Fan" })];
    const props = proposePins(board, s, {});
    const req = { ...blankRequirement(), di: 2, hsOut: 1, pwmOut: 1 };
    const pins = assignPins(board, req, [], [], signalEdits(props), placementsOf(props));
    const ch = channelsOf(pins);
    expect(ch.find((c) => c.key === "di:IP-3")!.label).toBe("Door switch");
    expect(ch.find((c) => c.key === "di:IP-1")).toBeDefined();          // the second digital input fills from the start
    expect(ch.find((c) => c.key === "di:IP-2")).toBeUndefined();
    expect(ch.find((c) => c.key === "hsOut:OUT_3")!.option).toBe("Solenoid valve");
    expect(ch.find((c) => c.key === "hsOut:IV_LR")).toBeUndefined();
    expect(ch.find((c) => c.key === "pwmOut:M1")!.label).toBe("Fan");
    // saved and opened again, the signals stay on their pins
    const saved = toPinSetup(pins);
    const again = assignPins(board, req, [], [], {}, placementsFromSetup(board, req, saved));
    expect(channelsOf(again).map((c) => c.key).sort()).toEqual(ch.map((c) => c.key).sort());
    // a setup on the plain pins needs no placements
    expect(placementsFromSetup(board, req, toPinSetup(assignPins(board, req, [], [], {})))).toEqual({});
  });

  it("sorts the HSIS functions of MCU pins into classes", () => {
    const f = (fn: string, direction = "") => fnClass({ mcuPin: "1", pad: "", signal: "", function: fn, direction });
    expect(f("GPIO", "Output")).toBe("gpio-out");
    expect(f("Digital Input", "In")).toBe("gpio-in");
    expect(f("ADC1_SE10", "Analog Input")).toBe("adc");
    expect(f("ADC1/ AIN[4]", "In")).toBe("adc");
    expect(f("FTM0_CH3", "Input")).toBe("capture");
    expect(f("T2CCU0_4", "Out")).toBe("pwm");
    expect(f("CAN0_TX", "Output")).toBe("can");
    expect(f("LPUART1_RX", "In")).toBe("uart");
    expect(f("LPSPI0_SCK", "Out")).toBe("spi");
    expect(f("PTE16", "Output")).toBe("gpio-out");
  });

  it("judges a pin by the kind of its circuit and the function of its MCU pins", () => {
    const hsis: KarnexVariant = { ...board, mcuMap: {
      "di:1": [{ mcuPin: "11", pad: "", signal: "DI_uC_IP1", function: "GPIO", direction: "Input" }],
      "wss:1": [{ mcuPin: "3", pad: "PTD1", signal: "WSS_LF_Freq", function: "FTM0_CH3", direction: "Input" }],
      "hsOut:1": [{ mcuPin: "1", pad: "PTE16", signal: "IV_LR_IN", function: "GPIO", direction: "Output" },
        { mcuPin: "70", pad: "PTD3", signal: "IV_LR_FB", function: "ADC1_SE3", direction: "Analog Input" }],
      "hbridge:1": [{ mcuPin: "40", pad: "", signal: "PWM_OUT_M1", function: "FTM1_CH0", direction: "Output" }],
    } };
    const ch = Object.fromEntries(boardChannels(hsis).map((c) => [c.id, c]));
    const s = (kind: string) => sig("X", kind);
    // same kind: what the HSIS made the pin for
    expect(judge(s("di"), ch["di:IP-1"]).fit).toBe("ok");
    // near kinds whose MCU function still serves: a caution
    expect(judge(s("wss"), ch["di:IP-1"])).toMatchObject({ fit: "caution" });
    expect(judge(s("di"), ch["wss:WSS_LF"]).note).toMatch(/sensor supply and threshold differ/);
    expect(judge(s("pwmOut"), ch["hbridge:M1"], "pwmOut").fit).toBe("caution");
    // other function: an analog sensor on a GPIO input, a load on an input, a switch on a driver
    const a = judge(s("ai"), ch["di:IP-1"]);
    expect(a.fit).toBe("mismatch");
    expect(a.note).toBe("The document calls it an analog input, which needs an ADC to measure the voltage. X1.3 is a digital input on this board; "
      + "its HSIS function is GPIO input (MCU 11 GPIO). The pin keeps that function.");
    expect(judge(s("hsOut"), ch["di:IP-1"]).fit).toBe("mismatch");
    expect(judge(s("di"), ch["hsOut:IV_LR"]).fit).toBe("mismatch");
    expect(judge(s("can"), ch["di:IP-1"]).fit).toBe("mismatch");
    // a signal the tool could not recognise is always a caution
    expect(judge(s("other"), ch["di:IP-1"]).note).toMatch(/could not tell what this signal is/);
  });

  it("records what was accepted on a pin that needs checking, and never keeps one the HSIS does not allow", () => {
    const s = [sig("Oil pressure", "ai"), sig("Fan", "pwmOut"), sig("Odd", "other")];
    const p = proposePins(board, s, {
      [s[0].id]: { channel: "di:IP-1", confirmed: true },
      [s[1].id]: { channel: "hbridge:M1", confirmed: true },
      [s[2].id]: { channel: "di:IP-2", confirmed: true },
    });
    expect(p.map((x) => x.fit)).toEqual(["ok", "caution", "caution"]);
    expect(p[0].channel?.kind ?? null).not.toBe("di");                                 // not the digital input it was given
    const d = deviationsOf(p);
    expect(d.map((x) => [x.signal, x.level, x.pins.join(",")])).toEqual([["Odd", "caution", "X1.4"]]);   // PWM on a motor driver is the board's design
    expect(d[0].mcu).toBe("22 DI_uC_IP2 (GPIO)");
    // not confirmed yet: nothing is recorded
    expect(deviationsOf(proposePins(board, s, { [s[0].id]: { channel: "di:IP-1", confirmed: false } }))).toEqual([]);
  });
});
