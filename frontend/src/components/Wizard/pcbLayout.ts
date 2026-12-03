// Where everything sits on the circuit board. One layout feeds both drawings
// of the board (the flat SVG and the 3D model), so they always agree.
// Units are the SVG's: a 960 x 640 canvas with the board at (30,22) 900 x 540.

import type { BoardConnector, IoRequirement, KarnexVariant } from "../../api/ecuSelectClient";
import type { AssignedPin, Kind } from "./wizardModel";

export interface Cell { conn: string; pin: string; x: number; y: number }

export function layoutConnector(conn: BoardConnector, pitch: number, gap: number) {
  const cells: Cell[] = [];
  let x = 0;
  let rows = 1;
  for (const b of conn.blocks) {
    const cols = Math.ceil(b.pins.length / b.rows);
    rows = Math.max(rows, b.rows);
    b.pins.forEach((p, i) =>
      cells.push({ conn: conn.id, pin: p.pin, x: x + (i % cols) * pitch, y: Math.floor(i / cols) * pitch }),
    );
    x += cols * pitch + gap;
  }
  return { cells, width: x - gap, height: rows * pitch, rows };
}

export const colsOf = (c: BoardConnector) =>
  c.blocks.reduce((n, b) => n + Math.ceil(b.pins.length / b.rows), 0);

export const DRIVER_KINDS: Kind[] = ["power", "di", "ai", "wss", "hsOut", "lsOut", "hbridge", "can", "lin", "kline", "flexray"];
export const DRIVER_NAME: Partial<Record<Kind, string>> = {
  power: "PWR", di: "DIG IN", ai: "ANA IN", wss: "WSS", hsOut: "HS DRV", lsOut: "LS DRV",
  hbridge: "H-BRIDGE", can: "CAN", lin: "LIN", kline: "K-LINE", flexray: "FLEXRAY",
};
const CHIPS: Partial<Record<Kind, (n: number) => number>> = {
  di: () => 2, ai: () => 1, wss: (n) => Math.ceil(n / 2), hsOut: (n) => Math.min(4, Math.ceil(n / 4)),
  lsOut: () => 2, hbridge: (n) => n, can: (n) => n, lin: (n) => n, kline: () => 1, flexray: () => 1,
};

export interface Rect { x: number; y: number; w: number; h: number }
export interface PcbBlock {
  kind: Kind; cx: number; avail: number; used: number; lit: boolean;
  chips: (Rect & { on: boolean })[];
}
export interface PcbTrace {
  pts: [number, number][];
  kind: Kind;
  lit: boolean;
  /** signal = thin trace; rail = regulated supply; power = battery feed */
  weight: "signal" | "rail" | "power";
  flow: boolean;      // carries bus traffic
  /** mcu = MCU to driver stage, pad = driver stage to connector, eth = Ethernet */
  leg: "mcu" | "pad" | "eth";
  conn?: string;      // connector the pad leg ends at
}
/** A part of the supply input, in the order the current passes them. */
export interface PowerPart {
  id: "fuse" | "tvs" | "fet" | "cap1" | "cap2" | "coil" | "reg";
  ref: string;
  cx: number; cy: number;            // centre, layout px (1 px = 0.2 mm)
  w: number; h: number;              // footprint
}
// fuse -> TVS -> reverse-polarity MOSFET -> bulk capacitors -> buck inductor
// and regulator, in a row along the top edge where the layout is free
export const POWER_PARTS: PowerPart[] = [
  { id: "fuse", ref: "F1", cx: 116, cy: 118, w: 31, h: 13 },      // 2410 SMD fuse, 6.1 x 2.6 mm
  { id: "tvs", ref: "D1", cx: 166, cy: 118, w: 35, h: 30 },       // DO-214AB (SMC), 7 x 6 mm
  { id: "fet", ref: "Q1", cx: 222, cy: 118, w: 33, h: 31 },       // DPAK, 6.6 x 6.1 mm body
  { id: "cap1", ref: "C1", cx: 276, cy: 118, w: 42, h: 42 },      // 8 mm aluminium electrolytic
  { id: "cap2", ref: "C2", cx: 326, cy: 118, w: 42, h: 42 },
  { id: "coil", ref: "L1", cx: 378, cy: 118, w: 36, h: 36 },      // 7 x 7 mm shielded inductor
  { id: "reg", ref: "U20", cx: 426, cy: 116, w: 25, h: 20 },      // SO-8 regulator
];

export interface PcbLayout {
  board: Rect;
  power: PowerPart[];
  holes: [number, number][];
  pitch: number;
  padTop: number;
  conns: { id: string; title: string; x: number; width: number; height: number; rows: number;
           cells: { pin: AssignedPin; x: number; y: number; row: number }[] }[];
  blocks: PcbBlock[];
  rowY: number;
  rowH: number;
  slot: number;
  mcu: { cx: number; cy: number; s: number; bga: boolean };
  eth: { present: boolean; on: boolean; phy: Rect; jack: Rect };
  traces: PcbTrace[];
}

export function computePcb(variant: KarnexVariant, req: IoRequirement | null, pins: AssignedPin[]): PcbLayout {
  const board = { x: 30, y: 22, w: 900, h: 540 };
  const byPin = new Map(pins.map((p) => [`${p.connector}.${p.pin}`, p]));

  // --- connectors along the bottom edge ---
  const cs = variant.connectors ?? [];
  const totalCols = cs.reduce((n, c) => n + colsOf(c), 0) || 1;
  const blockGap = 12;
  const connGap = 56;
  const gaps = cs.reduce((n, c) => n + (c.blocks.length - 1) * blockGap, 0) + (cs.length - 1) * connGap;
  const pitch = Math.min(24, (800 - gaps) / totalCols);
  const laid = cs.map((c) => layoutConnector(c, pitch, blockGap));
  const totalW = laid.reduce((n, l) => n + l.width, 0) + (cs.length - 1) * connGap;
  const padTop = 498;
  let cursor = 480 - totalW / 2;
  const conns = cs.map((c, i) => {
    const x = cursor;
    cursor += laid[i].width + connGap;
    return {
      id: c.id, title: c.title, x, width: laid[i].width, height: laid[i].height, rows: laid[i].rows,
      cells: laid[i].cells
        .filter((cell) => byPin.has(`${cell.conn}.${cell.pin}`))
        .map((cell) => ({
          pin: byPin.get(`${cell.conn}.${cell.pin}`)!,
          x: x + cell.x + pitch / 2, y: padTop + cell.y + pitch / 2, row: Math.round(cell.y / pitch),
        })),
    };
  });

  // --- where each kind lands on each connector (trace targets) ---
  const targets: { kind: Kind; conn: string; x: number; used: boolean }[] = [];
  for (const kind of DRIVER_KINDS)
    for (const c of conns) {
      // a spare motor driver re-typed as PWM still belongs to the H-bridge stage
      const mine = c.cells.filter((cell) => cell.pin.kind === kind || (kind === "hbridge" && cell.pin.kind === "pwmOut"));
      if (!mine.length) continue;
      targets.push({
        kind, conn: c.id, x: mine.reduce((a, b) => a + b.x, 0) / mine.length,
        used: mine.some((cell) => cell.pin.used),
      });
    }
  const kinds = DRIVER_KINDS.filter((k) => targets.some((t) => t.kind === k));
  const meanX = (k: Kind) => {
    const t = targets.filter((x) => x.kind === k);
    return t.reduce((a, b) => a + b.x, 0) / t.length;
  };
  kinds.sort((a, b) => meanX(a) - meanX(b));

  const rowY = 372;
  const rowH = 44;
  const slot = 820 / Math.max(1, kinds.length);
  const blocks: PcbBlock[] = kinds.map((k, i) => {
    const cx = 70 + slot * (i + 0.5);
    if (k === "power")
      return { kind: k, cx, avail: 1, used: 1, lit: true, chips: [{ x: cx - 26, y: rowY + 6, w: 24, h: rowH - 18, on: true }] };
    const avail = variant.resources[k] ?? 0;
    const need = req ? Number((req as unknown as Record<string, number>)[k] ?? 0) + (k === "hbridge" ? req.pwmOut : 0) : 0;
    const used = Math.min(need, avail);
    const lit = need > 0;
    const n = (CHIPS[k] ?? (() => 1))(avail);
    const cw = Math.min(20, (slot - 18) / n - 4);
    const total = n * cw + (n - 1) * 4;
    const perChannel = k === "can" || k === "lin" || k === "hbridge";
    return {
      kind: k, cx, avail, used, lit,
      chips: Array.from({ length: n }, (_, j) => ({
        x: cx - total / 2 + j * (cw + 4), y: rowY + 6, w: cw, h: rowH - 18, on: perChannel ? j < used : lit,
      })),
    };
  });

  const mcu = { cx: 480, cy: 204, s: 116, bga: variant.id === "high" };
  const present = (variant.resources.ethernet ?? 0) > 0;
  const eth = {
    present, on: present && (req?.ethernet ?? 0) > 0,
    phy: { x: 702, y: mcu.cy - 32, w: 40, h: 36 },
    jack: { x: 894, y: mcu.cy - 40, w: 46, h: 52 },
  };

  // --- traces ---
  const traces: PcbTrace[] = [];
  const n = blocks.length;
  blocks.forEach((b, i) => {
    // MCU -> driver stage; the outer stages take the upper lanes so nothing crosses
    const ex = mcu.cx + (i - (n - 1) / 2) * 10;
    const lane = 282 + Math.min(i, n - 1 - i) * 9;
    traces.push({
      pts: [[ex, mcu.cy + mcu.s / 2], [ex, lane], [b.cx, lane], [b.cx, rowY]],
      kind: b.kind, lit: b.lit, weight: b.kind === "power" ? "rail" : "signal", flow: false, leg: "mcu",
    });
  });
  targets.forEach((t, i) => {
    // driver stage -> connector pads
    const b = blocks.find((x) => x.kind === t.kind)!;
    const lane = 428 + i * (52 / Math.max(1, targets.length - 1));
    const bus = t.kind === "can" || t.kind === "lin" || t.kind === "flexray";
    traces.push({
      pts: [[b.cx, rowY + rowH], [b.cx, lane], [t.x, lane], [t.x, padTop]],
      kind: t.kind, lit: t.used, weight: t.kind === "power" ? "power" : "signal", flow: t.used && bus,
      leg: "pad", conn: t.conn,
    });
  });
  if (eth.present) {
    const y = mcu.cy - 14;
    traces.push({ pts: [[mcu.cx + mcu.s / 2, y], [eth.phy.x, y]], kind: "ethernet", lit: eth.on, weight: "signal", flow: eth.on, leg: "eth" });
    traces.push({ pts: [[eth.phy.x + eth.phy.w, y], [900, y]], kind: "ethernet", lit: eth.on, weight: "signal", flow: eth.on, leg: "eth" });
  }

  return {
    board, power: POWER_PARTS, holes: [[58, 50], [902, 50], [58, 462], [902, 462]], pitch, padTop, conns, blocks,
    rowY, rowH, slot, mcu, eth, traces,
  };
}
