import { describe, it, expect } from "vitest";
import { computePcb } from "../Wizard/pcbLayout";
import { assignPins, newCan } from "../Wizard/wizardModel";
import { board, req } from "./wizardFixtures";

const layout = (r = req()) => computePcb(board, r, assignPins(board, r, [newCan(0)], [], {}));

describe("computePcb", () => {
  it("places every connector pin and keeps them inside the connector", () => {
    const L = layout();
    expect(L.conns).toHaveLength(1);
    const c = L.conns[0];
    expect(c.cells).toHaveLength(16);
    for (const cell of c.cells) {
      expect(cell.x).toBeGreaterThan(c.x);
      expect(cell.x).toBeLessThan(c.x + c.width);
    }
    expect(new Set(c.cells.map((cell) => cell.row))).toEqual(new Set([0, 1]));
  });

  it("gives each signal kind on the board one driver stage, power included", () => {
    const kinds = layout().blocks.map((b) => b.kind).sort();
    expect(kinds).toEqual(["ai", "can", "di", "hbridge", "hsOut", "lin", "power"]);
  });

  it("lights a stage and its traces only when that kind is in use", () => {
    const L = layout(req({ ai: 0, can: 1 }));
    const stage = (k: string) => L.blocks.find((b) => b.kind === k)!;
    expect(stage("ai").lit).toBe(false);
    expect(stage("can").lit).toBe(true);
    expect(L.traces.filter((t) => t.kind === "ai").every((t) => !t.lit)).toBe(true);
    expect(L.traces.some((t) => t.kind === "can" && t.flow)).toBe(true);
  });

  it("counts PWM outputs on the H-bridge stage they share", () => {
    const L = layout(req({ hbridge: 1, pwmOut: 1 }));
    const hb = L.blocks.find((b) => b.kind === "hbridge")!;
    expect([hb.used, hb.avail]).toEqual([2, 2]);
    expect(hb.chips.every((c) => c.on)).toBe(true);
  });
});
