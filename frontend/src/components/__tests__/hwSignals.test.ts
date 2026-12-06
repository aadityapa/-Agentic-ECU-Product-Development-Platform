import { describe, expect, it } from "vitest";
import type { RequirementSignal } from "../../api/ecuSelectClient";
import { applyMerges, countsOf, groupsOf, looksSame, nameTokens, pendingGroups, redundantPairs, suggestDuplicates } from "../Wizard/hwSignals";

const sig = (id: string, name: string, kind: string, source = "table", extra: Partial<RequirementSignal> = {}): RequirementSignal => ({
  id, name, kind, device: "", option: "", details: "", pin: "", mcuPin: "", direction: "", document: `${source}.xlsx`, quote: "", source, ...extra,
});

describe("finalizing the hardware signals", () => {
  it("reads the same wire in different spellings", () => {
    expect(nameTokens("HW_BrkSwF")).toEqual(["BRK", "SW", "F"]);
    expect(nameTokens("FrontBrakeSwitch").sort()).toEqual(["BRK", "F", "SW"]);
    expect(nameTokens("BRK_SW_F_IN").sort()).toEqual(["BRK", "F", "SW"]);
    expect(looksSame(sig("a", "HW_KL15_In", "di"), sig("b", "Ignition_Key_In", "di"))).toBe(true);
    expect(looksSame(sig("a", "HW_SideStand_Volt", "ai"), sig("b", "SideStand_Sensor", "di"))).toBe(true);
    expect(looksSame(sig("a", "HW_CoolantTemp", "ai"), sig("b", "Motor_Coolant_NTC", "ai"))).toBe(true);
    expect(looksSame(sig("a", "HW_BrakeLamp", "hsOut"), sig("b", "Stop_Lamp_Out", "hsOut"))).toBe(true);
  });

  it("does not take two wires for one: other numbers, other side, other direction", () => {
    expect(looksSame(sig("a", "HW_APS1_Volt", "ai"), sig("b", "HW_APS2_Volt", "ai"))).toBe(false);
    expect(looksSame(sig("a", "HW_BrkSwF", "di"), sig("b", "HW_BrkSwR", "di"))).toBe(false);
    expect(looksSame(sig("a", "HW_TurnL", "hsOut"), sig("b", "HW_TurnR", "hsOut"))).toBe(false);
    expect(looksSame(sig("a", "Brake switch", "di"), sig("b", "Brake lamp", "hsOut"))).toBe(false);
  });

  it("suggests, groups what was marked, and merges into one signal with the chosen name", () => {
    const list = [sig("s1", "HW_BrkSwF", "di"), sig("s2", "FrontBrakeSwitch", "di", "ai", { pin: "J1.A9" }), sig("s3", "BRK_SW_F_IN", "di", "text"), sig("s4", "HW_BrkSwR", "di")];
    expect(suggestDuplicates(list)).toEqual({ s1: ["s2", "s3"], s2: ["s1", "s3"], s3: ["s1", "s2"] });
    expect(groupsOf({ s1: ["s2"], s3: ["s2"] }, new Set(["s1", "s2", "s3", "s4"])).map((g) => g.sort())).toEqual([["s1", "s2", "s3"]]);
    const out = applyMerges(list, [{ keep: "s1", name: "HW_BrkSwF", members: ["s1", "s2", "s3"] }], { s4: "HW_BrkSwRear" });
    expect(out.map((s) => s.name)).toEqual(["HW_BrkSwF", "HW_BrkSwRear"]);
    expect(out[0]).toMatchObject({ id: "s1", pin: "J1.A9", document: "table.xlsx, ai.xlsx, text.xlsx" });   // what the others said stays
    expect(applyMerges(list, [{ keep: "gone", name: "X", members: ["gone", "s1"] }])).toHaveLength(4);       // documents changed: no merge
  });

  it("counts the pins of the merged list against the board, and says how many are too many", () => {
    const list = [sig("a", "A", "di"), sig("b", "B", "di"), sig("c", "C", "ai"), sig("d", "D", "hsOut")];
    expect(countsOf(list, { di: 1, ai: 1, hsOut: 4 }).map((c) => [c.kind, c.n, c.cap, c.over])).toEqual([["di", 2, 1, 1], ["ai", 1, 1, 0], ["hsOut", 1, 4, 0]]);
    expect(countsOf(list, null).every((c) => c.over === 0)).toBe(true);
  });

  it("tells a numbered redundant pair from a duplicate, and keeps marked groups until merged", () => {
    const list = [sig("a", "HW_APS1_Volt", "ai"), sig("b", "HW_APS2_Volt", "ai"), sig("c", "HW_TurnL", "hsOut"), sig("d", "HW_SensSup1_Volt", "ai")];
    expect(redundantPairs(list)).toEqual({ a: ["b"], b: ["a"] });
    expect(pendingGroups(list, [], { a: ["b"] })).toEqual([["a", "b"]]);
    expect(pendingGroups(list, [{ keep: "a", name: "APS", members: ["a", "b"] }], { a: ["b"] })).toEqual([]);
  });
});
