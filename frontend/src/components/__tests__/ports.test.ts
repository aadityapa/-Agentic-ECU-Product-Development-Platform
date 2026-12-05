import { describe, expect, it } from "vitest";
import type { Application, AppSignal } from "../../api/workspaceClient";
import { portsOf } from "../Tabs/ports";

const s = (name: string, via: AppSignal["via"] = "hw", extra: Partial<AppSignal> = {}): AppSignal => ({ name, via, ...extra });
const app = (id: string, name: string, inputs: AppSignal[] = [], outputs: AppSignal[] = []): Application =>
  ({ id, name, inputs, outputs, note: "", document: "", where: "" });
const names = (groups: ReturnType<typeof portsOf>["require"]) => Object.fromEntries(groups.map((g) => [g.label, g.ports.map((p) => p.name)]));
/** every signal of the feature appears exactly once across the groups of its side */
const once = (a: Application, p: ReturnType<typeof portsOf>) => {
  const req = p.require.flatMap((g) => g.ports.map((x) => x.name));
  const pro = p.provide.flatMap((g) => g.ports.map((x) => x.name));
  expect(new Set(req).size).toBe(req.length);
  expect(new Set(pro).size).toBe(pro.length);
  expect(req.sort()).toEqual([...new Set(a.inputs.map((x) => x.name.trim()).filter(Boolean))].sort());
  expect(pro.sort()).toEqual([...new Set(a.outputs.map((x) => x.name.trim()).filter(Boolean))].sort());
};

describe("feature ports", () => {
  it("1-2: several CAN and several LIN inputs are require ports of their bus", () => {
    const a = app("a", "Torque", [s("Vehicle speed", "can"), s("Brake pressure", "can"), s("Mode switch", "lin"), s("Horn", "lin")]);
    const p = portsOf(a, [a]);
    expect(names(p.require)).toEqual({ CAN: ["Vehicle speed", "Brake pressure"], LIN: ["Mode switch", "Horn"] });
    once(a, p);
  });

  it("3: hardwired inputs keep their kind and pin", () => {
    const a = app("a", "Lamp", [s("Door switch", "hw", { kind: "di", pin: "J1.4" })]);
    const p = portsOf(a, [a]);
    expect(p.require[0].label).toBe("Hardwired");
    expect(p.require[0].ports[0].signal.pin).toBe("J1.4");
  });

  it("4 and 10: an input another feature provides is Internal, and the dependency is kept both ways", () => {
    const torque = app("t", "Torque arbitration", [s("Throttle", "hw")], [s("Torque request", "can"), s("Regen level", "hw")]);
    const regen = app("r", "Regen braking", [s("Regen level", "hw"), s("Brake switch", "hw")], [s("Brake lamp", "hw")]);
    const all = [torque, regen];
    const pr = portsOf(regen, all);
    expect(names(pr.require)).toEqual({ Hardwired: ["Brake switch"], Internal: ["Regen level"] });
    expect(pr.require.find((g) => g.category === "internal")!.ports[0].peers).toEqual(["Torque arbitration"]);
    const pt = portsOf(torque, all);
    expect(pt.provide.flatMap((g) => g.ports).find((x) => x.name === "Regen level")!.peers).toEqual(["Regen braking"]);
    once(regen, pr);
    once(torque, pt);
  });

  it("5-6: several outputs and mixed input categories, each in one place", () => {
    const a = app("a", "VCU core", [s("Speed", "can"), s("Panel", "lin"), s("Key", "hw"), s("Bus X", "net")],
      [s("Contactor", "hw"), s("Torque cmd", "can"), s("Lamp cmd", "lin")]);
    const p = portsOf(a, [a]);
    expect(p.require.map((g) => g.label)).toEqual(["CAN", "LIN", "Hardwired", "Network (bus not stated)"]);
    expect(p.provide.map((g) => g.label)).toEqual(["CAN", "LIN", "Hardwired"]);
    once(a, p);
  });

  it("7-8: no inputs or no outputs gives an empty side, not an invented port", () => {
    const a = app("a", "Logger");
    const p = portsOf(a, [a]);
    expect(p.require).toEqual([]);
    expect(p.provide).toEqual([]);
    expect(p.requireCount + p.provideCount).toBe(0);
  });

  it("9: many ports", () => {
    const a = app("a", "Big", Array.from({ length: 150 }, (_, i) => s(`In ${i}`, i % 2 ? "can" : "hw")),
      Array.from({ length: 80 }, (_, i) => s(`Out ${i}`)));
    const p = portsOf(a, [a]);
    expect(p.requireCount).toBe(150);
    expect(p.provideCount).toBe(80);
    once(a, p);
  });

  it("11: duplicate, nameless and odd records: each signal once, nothing made up", () => {
    const a = app("a", "Messy", [s("Ignition", "hw"), s(" ignition ", "hw", { pin: "J1.2" }), s("", "can"), s("  ", "lin")]);
    const p = portsOf(a, [a]);
    expect(p.require).toHaveLength(1);
    expect(p.require[0].ports.map((x) => [x.name, x.signal.pin])).toEqual([["Ignition", "J1.2"]]);
  });

  it("12: legacy records with no or an unknown bus are hardwired, as the server stores them", () => {
    const legacy = { id: "l", name: "Old", inputs: [{ name: "Switch" }, { name: "Bus thing", via: "flexray" }], outputs: undefined,
      note: "", document: "", where: "" } as unknown as Application;
    const p = portsOf(legacy, [legacy]);
    expect(names(p.require)).toEqual({ Hardwired: ["Switch", "Bus thing"] });
    expect(p.provide).toEqual([]);
  });
});

describe("internal ports from a feature specification", () => {
  it("a signal the specification calls internal is an Internal port, linked to the feature that provides it", () => {
    const pwr = app("p", "Power mode", [], [s("PWR_VehState", "internal")]);
    const trq = app("t", "Torque", [s("PWR_VehState", "internal"), s("INT_Other", "internal")]);
    const p = portsOf(trq, [pwr, trq]);
    expect(names(p.require)).toEqual({ Internal: ["PWR_VehState", "INT_Other"] });
    expect(p.require[0].ports.map((x) => x.peers)).toEqual([["Power mode"], []]);
    expect(names(portsOf(pwr, [pwr, trq]).provide)).toEqual({ Internal: ["PWR_VehState"] });
  });
});
