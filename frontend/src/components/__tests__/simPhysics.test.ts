import { describe, it, expect } from "vitest";
import { evaluate, initialPhys, initialSim, isDamaged, stepPhysics, PROTECTION, type PhysState, type SimState } from "../Sim/simModel";
import { board } from "./wizardFixtures";

const base = (over: Partial<SimState> = {}): SimState => ({ ...initialSim(board, []), ...over });
/** Run for `seconds` in 50 ms steps. */
const run = (s: SimState, seconds: number, from: PhysState = initialPhys()) => {
  let p = from;
  for (let i = 0; i < Math.round(seconds / 0.05); i++) p = stepPhysics(p, s, 0.05);
  return p;
};

describe("what over-voltage does to the parts", () => {
  it("survives the jump-start level of 36 V for as long as you like", () => {
    const p = run(base({ battery: 36 }), 120);
    expect(isDamaged(p)).toBe(false);
    expect(p.temp.tvs).toBeCloseTo(PROTECTION.ambient, 0);
    expect(p.current).toBe(0);
  });

  it("the TVS clamps above 40 V, overheats, fails short and takes the fuse with it", () => {
    const s = base({ battery: 45 });
    const early = run(s, 0.3);
    expect(early.current).toBeCloseTo(10, 0);             // (45 - 40) / 0.5 ohm
    expect(early.temp.tvs).toBeGreaterThan(80);
    expect(early.failed.tvs).toBe(false);
    const p = run(s, 3);
    expect(p.failed.tvs).toBe(true);
    expect(p.fuseBlown).toBe(true);
    expect(p.current).toBe(0);
    expect(p.events.map((e) => `${e.at}:${e.kind}`)).toEqual(["tvs:spark", "tvs:smoke", "fuse:spark"]);
    // everything behind the fuse is unharmed
    expect(p.failed.cap || p.failed.reg || p.failed.mcu).toBe(false);
  });

  it("a little over the breakdown voltage takes longer", () => {
    const s = base({ battery: 41 });
    expect(run(s, 1).failed.tvs).toBe(false);
    expect(run(s, 12).failed.tvs).toBe(true);
  });

  it("the board is dead after the fuse has opened, and works again with new parts", () => {
    const s = base({ battery: 45 });
    const p = run(s, 3);
    const back = { ...s, battery: 24 };
    const r = evaluate(back, board, [], p);
    expect(r.supply).toBe("off");
    expect(r.supplyNote).toMatch(/Fuse F1/);
    expect(evaluate(back, board, [], initialPhys()).supply).toBe("ok");
    // nothing more happens to a board without supply
    const later = run({ ...s, battery: 70 }, 5, p);
    expect(later.events.length).toBe(p.events.length);
  });

  it("parts cool down again when the voltage comes back in time", () => {
    const hot = run(base({ battery: 41 }), 1.5);
    expect(hot.temp.tvs).toBeGreaterThan(100);
    const cooled = run(base({ battery: 24 }), 240, hot);
    expect(cooled.temp.tvs).toBeLessThan(30);
    expect(isDamaged(cooled)).toBe(false);
  });
});

describe("reverse polarity", () => {
  it("is blocked by the protection at -28 V", () => {
    const s = base({ battery: -28 });
    const p = run(s, 60);
    expect(isDamaged(p)).toBe(false);
    const r = evaluate(s, board, [], p);
    expect(r.supply).toBe("off");
    expect(r.supplyNote).toMatch(/wrong way round.*blocks/);
  });

  it("without the protection it opens the fuse at once", () => {
    const p = run(base({ battery: -24, protection: false }), 2);
    expect(p.fuseBlown).toBe(true);
    expect(p.events[p.events.length - 1].at).toBe("fuse");
  });
});

describe("with the input protection bridged", () => {
  it("capacitors vent above their rating", () => {
    const p = run(base({ battery: 58, protection: false }), 20);
    expect(p.failed.cap).toBe(true);
    expect(p.events.some((e) => e.at === "cap" && e.kind === "pop")).toBe(true);
    expect(p.failed.reg).toBe(false);
  });

  it("above 60 V the regulator fails and the battery reaches the microcontroller", () => {
    const p = run(base({ battery: 72, protection: false }), 20);
    expect(p.failed.reg).toBe(true);
    expect(p.failed.mcu).toBe(true);
    const r = evaluate(base({ battery: 24, protection: false }), board, [], p);
    expect(r.powered).toBe(false);
    expect(r.supplyNote).toMatch(/microcontroller/i);
  });

  it("36 V still does no harm", () => {
    expect(isDamaged(run(base({ battery: 36, protection: false }), 60))).toBe(false);
  });
});
