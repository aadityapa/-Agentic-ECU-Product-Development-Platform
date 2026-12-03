import { describe, it, expect } from "vitest";
import { assignPins, channelsOf, editsFromSetup, resize, toPinSetup, newCan } from "../Wizard/wizardModel";
import { board, req } from "./wizardFixtures";

const used = (pins: ReturnType<typeof assignPins>, kind: string) =>
  pins.filter((p) => p.used && p.kind === kind).map((p) => p.pin);

describe("assignPins", () => {
  it("takes channels in board order up to the requested count", () => {
    const pins = assignPins(board, req({ di: 2 }), [], [], {});
    expect(used(pins, "di")).toEqual(["A1", "A2"]);
    expect(pins.find((p) => p.pin === "A3")!.used).toBe(false);
  });

  it("keeps both pins of one channel together", () => {
    const pins = assignPins(board, req({ can: 1, hbridge: 1 }), [newCan(0)], [], {});
    expect(used(pins, "can")).toEqual(["A11", "A12"]);
    expect(used(pins, "hbridge")).toEqual(["A7", "A8"]);
  });

  it("serves analog (PWM) outputs from the spare motor drivers", () => {
    const pins = assignPins(board, req({ hbridge: 1, pwmOut: 1 }), [], [], {});
    expect(used(pins, "hbridge")).toEqual(["A7", "A8"]);
    expect(used(pins, "pwmOut")).toEqual(["A9", "A10"]);
  });

  it("always marks supply pins as used and never the unconnected ones", () => {
    const pins = assignPins(board, req({ di: 0, ai: 0, hsOut: 0, hbridge: 0, can: 0, lin: 0 }), [], [], {});
    expect(pins.filter((p) => p.used).map((p) => p.pin)).toEqual(["A14", "A15"]);
  });

  it("names CAN pins after the bus and applies the engineer's edits", () => {
    const pins = assignPins(board, req(), [{ ...newCan(0), name: "Body CAN" }], [], {
      "di:IP-1": { label: "Door ajar", option: "Active low" },
    });
    expect(pins.find((p) => p.pin === "A11")!.label).toBe("Body CAN H");
    const di = pins.find((p) => p.pin === "A1")!;
    expect([di.label, di.option]).toEqual(["Door ajar", "Active low"]);
  });

  it("round-trips a saved setup back into edits", () => {
    const edits = { "di:IP-2": { label: "Brake switch", option: "Active low" } };
    const saved = toPinSetup(assignPins(board, req(), [], [], edits));
    expect(editsFromSetup(board, saved)["di:IP-2"]).toEqual(edits["di:IP-2"]);
  });
});

describe("channelsOf", () => {
  it("collapses a two-pin channel into one row and skips supply pins", () => {
    const rows = channelsOf(assignPins(board, req(), [newCan(0)], [], {}));
    expect(rows.find((r) => r.kind === "can")!.pins).toEqual(["A11", "A12"]);
    expect(rows.some((r) => r.kind === "power" || r.kind === "gnd")).toBe(false);
  });
});

describe("resize", () => {
  it("keeps existing entries when growing and trims when shrinking", () => {
    const one = [{ ...newCan(0), name: "Mine" }];
    expect(resize(one, 2, newCan).map((c) => c.name)).toEqual(["Mine", "Private CAN"]);
    expect(resize(one, 0, newCan)).toEqual([]);
  });
});
