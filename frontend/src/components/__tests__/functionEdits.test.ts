import { describe, expect, it } from "vitest";
import type { Application } from "../../api/workspaceClient";
import { applyEdit, reviewEdit, sourcesOf, type Draft } from "../Wizard/functionEdits";

const app = (id: string, name: string, inputs: Draft[], outputs: Draft[], extra: Partial<Application> = {}): Application =>
  ({ id, name, inputs, outputs, note: "", document: "FS.docx", where: "", ...extra });
const pwr = app("f0", "Power mode", [{ name: "HW_KL15_In", via: "hw", info: "Ignition" }, { name: "BMS_State", via: "can" }],
  [{ name: "PWR_VehState", via: "internal" }],
  { states: [{ name: "SLEEP", description: "" }, { name: "RUN", description: "" }], transitions: [{ id: "T01", source: "SLEEP", target: "RUN", condition: "KL15", action: "" }] });
const trq = app("f1", "Torque", [{ name: "PWR_VehState", via: "internal" }, { name: "BMS_State", via: "can" }], [{ name: "TRQ_Cmd", via: "can" }]);
const net = new Set(["bmsstate", "trqcmd"]);
const drafts = (a: Application, map: Record<string, string> = {}) => ({
  inputs: a.inputs.map((s) => ({ ...s, uid: map[s.name] ?? s.name })), outputs: a.outputs.map((s) => ({ ...s, uid: map[s.name] ?? s.name })) });

describe("reviewing a reviewer's edit of a function", () => {
  it("says what changes and what it touches before anything is saved", () => {
    // rename a shared CAN input, remove the output another function reads, add a hardwired input
    const after = { ...pwr, inputs: [{ name: "HW_KL15_In", via: "hw" as const, info: "Ignition", uid: "HW_KL15_In" }, { name: "BMS_Status", via: "can" as const, uid: "BMS_State" },
      { name: "HW_Brake_In", via: "hw" as const }], outputs: [] };
    const r = reviewEdit(pwr, after, [pwr, trq], net);
    expect(r.changes).toEqual(["Input BMS_State renamed to BMS_Status.", "Input HW_Brake_In added (Hardwired).", "Output PWR_VehState removed."]);
    expect(r.impact.join(" ")).toMatch(/BMS_State is also used by Torque/);
    expect(r.impact.join(" ")).toMatch(/PWR_VehState is read by Torque: after this change no function provides it/);
    expect(r.impact.join(" ")).toMatch(/1 hardwired signal more/);
    expect(r.warnings).toEqual(["BMS_Status is set to CAN, but no signal of that name is in your network databases or signal matrix."]);
    expect(r.blocking).toEqual([]);
  });

  it("stops an empty or repeated name, and warns about a state that does not exist", () => {
    const after = { ...pwr, inputs: [...pwr.inputs.map((s) => ({ ...s, uid: s.name })), { name: "", via: "hw" as const }, { name: "hw_kl15_in", via: "hw" as const }],
      transitions: [{ id: "T01", source: "SLEEP", target: "DRIVE", condition: "KL15", action: "" }] };
    const r = reviewEdit(pwr, after, [pwr, trq], net);
    expect(r.blocking).toEqual(['"HW_KL15_In" is listed twice as an input of this function.', "An input has no name."]);
    expect(r.warnings.join(" ")).toMatch(/Transition T01 goes to "DRIVE", which is not one of the states/);
    expect(reviewEdit(pwr, { ...pwr, inputs: pwr.inputs.map((s) => ({ ...s, uid: s.name })) }, [pwr, trq], net).changes).toEqual([]);
  });

  it("keeps where every signal came from across several edits", () => {
    const first = { ...pwr, inputs: [{ name: "HW_Ignition_In", via: "hw" as const, info: "Ignition" }, pwr.inputs[1]] };
    let e = applyEdit(undefined, pwr, first, drafts(first, { HW_Ignition_In: "HW_KL15_In" }), ["Input HW_KL15_In renamed to HW_Ignition_In."]);
    const second = { ...first, inputs: [...first.inputs, { name: "HW_Brake_In", via: "hw" as const }], outputs: [] };
    e = applyEdit(e, pwr, second, { inputs: [...drafts(first).inputs, { name: "HW_Brake_In", via: "hw" }], outputs: [] }, ["Input HW_Brake_In added (Hardwired).", "Output PWR_VehState removed."]);
    const s = sourcesOf(e);
    expect(s.inputs.map((x) => [x.s.name, x.source])).toEqual([["HW_Ignition_In", "changed"], ["BMS_State", "document"], ["HW_Brake_In", "reviewer"]]);
    expect(s.removed.map((x) => x.name)).toEqual(["PWR_VehState"]);
    expect(e.log).toHaveLength(3);
  });
});
