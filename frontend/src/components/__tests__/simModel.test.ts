import { describe, it, expect } from "vitest";
import { evaluate, initialSim, shockPulse, supplyLimits, type SimState } from "../Sim/simModel";
import type { Channel } from "../Wizard/wizardModel";
import type { KarnexVariant } from "../../api/ecuSelectClient";
import { board } from "./wizardFixtures";

const ch = (key: string, kind: Channel["kind"], signal = key): Channel => ({
  key, kind, connector: "J1", pins: ["A1"], boardSignals: [signal], label: signal, option: "",
});
const channels = [ch("hs", "hsOut", "OUT_1"), ch("ls", "lsOut", "LS_OUT_15"), ch("m", "hbridge", "M1"),
  ch("di", "di", "IP-1"), ch("ai", "ai", "AN_IN_1"), ch("can", "can", "CAN1")];
const abs = { ...board, id: "abs", supply: "17.5–28 V (24 V system)" } as KarnexVariant;

const run = (patch: Partial<SimState>, variant = board, list = channels) =>
  evaluate({ ...initialSim(variant, list), ...patch }, variant, list);

describe("supply", () => {
  it("reads the operating range from the board and the ABS thresholds from its HSIS", () => {
    expect(supplyLimits(board)).toMatchObject({ low: 9, high: 28 });
    expect(supplyLimits(abs)).toMatchObject({ low: 16.5, high: 28 });
  });

  it("switches outputs off under- and over-voltage but keeps communicating", () => {
    const under = run({ battery: 8, output: { hs: 1 } });
    expect(under.supply).toBe("under");
    expect(under.channels.hs.state).toBe("idle");
    expect(under.channels.can.state).toBe("active");
    expect(run({ battery: 30, output: { hs: 1 } }).channels.hs.flow).toBe(0);
  });

  it("does nothing with the ignition off", () => {
    const r = run({ ignition: false, output: { hs: 1 } });
    expect(r.powered).toBe(false);
    expect(Object.values(r.channels).every((c) => c.state === "off")).toBe(true);
  });
});

describe("outputs", () => {
  it("drives current out of a high-side pin and into a low-side pin", () => {
    const r = run({ output: { hs: 1, ls: 1 } });
    expect([r.channels.hs.state, r.channels.hs.flow]).toEqual(["active", 1]);
    expect([r.channels.ls.state, r.channels.ls.flow]).toEqual(["active", -1]);
    expect(r.faults).toEqual([]);
  });

  it("sees a high-side short to ground only while the output is on", () => {
    const off = run({ fault: { hs: "short_gnd" } });
    expect(off.channels.hs.latent).toBe(true);
    expect(off.faults).toEqual([]);
    const on = run({ fault: { hs: "short_gnd" }, output: { hs: 1 } });
    expect(on.channels.hs).toMatchObject({ state: "fault", overcurrent: true, flow: 0 });
    expect(on.faults[0].text).toMatch(/over-current/);
  });

  it("sees a high-side short to battery or open load only while the output is off", () => {
    expect(run({ fault: { hs: "short_bat" } }).channels.hs.diag).toMatch(/Short to battery/);
    expect(run({ fault: { hs: "short_bat" }, output: { hs: 1 } }).channels.hs.latent).toBe(true);
    expect(run({ fault: { hs: "open" } }).channels.hs.diag).toMatch(/Open circuit/);
  });

  it("mirrors the rules for a low-side output", () => {
    expect(run({ fault: { ls: "short_bat" }, output: { ls: 1 } }).channels.ls.overcurrent).toBe(true);
    expect(run({ fault: { ls: "short_gnd" } }).channels.ls.diag).toMatch(/Short to ground/);
  });

  it("shuts an H-bridge down on a short while driving", () => {
    expect(run({ fault: { m: "short_gnd" }, output: { m: 1 } }).channels.m.overcurrent).toBe(true);
    expect(run({ output: { m: -1 } }).channels.m.reading).toBe("Reverse");
  });

  it("gives the ABS valve feedback values from the HSIS table", () => {
    const mv = [ch("mv", "hsOut", "MV_IV_LF")];
    expect(run({ output: { mv: 1 } }, abs, mv).channels.mv.feedback).toMatch(/MV_FB = 1.*0\.003 V/);
    expect(run({ fault: { mv: "open" } }, abs, mv).channels.mv.feedback).toMatch(/3\.529 V/);
    expect(run({ fault: { mv: "short_bat" } }, abs, mv).channels.mv.feedback).toMatch(/4\.165 V/);
    expect(run({ fault: { mv: "short_gnd" }, output: { mv: 1 } }, abs, mv).channels.mv.feedback).toMatch(/toggles/);
    // the Open ECU HSIS gives no values, so none are shown
    expect(run({ output: { hs: 1 } }).channels.hs.feedback).toBeNull();
  });
});

describe("inputs and buses", () => {
  it("reads a switch and an analog sensor", () => {
    const r = run({ input: { di: 1, ai: 3.3 } });
    expect(r.channels.di.reading).toBe("High");
    expect(r.channels.ai.reading).toBe("3.30 V");
  });

  it("reports an analog input fault but cannot tell a stuck switch from a real level", () => {
    expect(run({ fault: { ai: "open" } }).channels.ai.diag).toMatch(/open circuit/);
    const stuck = run({ fault: { di: "short_bat" } }).channels.di;
    expect([stuck.reading, stuck.latent, stuck.diag]).toEqual(["High", true, null]);
  });

  it("loses communication on a bus fault", () => {
    expect(run({}).channels.can.reading).toBe("Communicating");
    expect(run({ bus: { can: "short" } }).channels.can.reading).toBe("Bus off");
    expect(run({ bus: { can: "open" } }).faults[0].text).toMatch(/cut off/);
  });
});

describe("shockPulse", () => {
  it("is a half sine that peaks mid-pulse and is zero outside it", () => {
    expect(shockPulse(500, 6, 3)).toBeCloseTo(500);
    expect(shockPulse(500, 6, 0)).toBeCloseTo(0);
    expect(shockPulse(500, 6, 7)).toBe(0);
  });
});
