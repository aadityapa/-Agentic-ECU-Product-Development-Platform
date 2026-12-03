import type { CanChannel, IoRequirement, KarnexVariant, LinChannel } from "../../api/ecuSelectClient";
import { KIND, type Kind } from "./wizardModel";

// Block diagram of the ECU: what sits between the connector and the
// microcontroller. Supply chain on top, input stages on the left, output
// drivers on the right, the networks below, the MCU with its peripherals in
// the middle. Each stage shows how many channels the project uses of what the
// board has; a stage the board lacks is marked.

const W = 960, H = 560;
const INPUTS: { k: Kind; title: string; sub: string }[] = [
  { k: "di", title: "Digital input stage", sub: "protection, pull-up/down, filter" },
  { k: "ai", title: "Analog input stage", sub: "divider, RC filter, to ADC" },
  { k: "wss", title: "Wheel-speed interface", sub: "sensor supply, comparator, to timer" },
];
const OUTPUTS: { k: Kind; title: string; sub: string }[] = [
  { k: "hsOut", title: "High-side drivers", sub: "smart switches with diagnosis" },
  { k: "lsOut", title: "Low-side drivers", sub: "switches to ground" },
  { k: "hbridge", title: "H-bridge drivers", sub: "motor, both directions" },
  { k: "pwmOut", title: "PWM outputs", sub: "from the timer channels" },
];
const BUSES: { k: Kind; title: string; sub: string }[] = [
  { k: "can", title: "CAN transceiver", sub: "CAN" },
  { k: "lin", title: "LIN transceiver", sub: "LIN" },
  { k: "ethernet", title: "Ethernet PHY", sub: "ETH" },
  { k: "flexray", title: "FlexRay transceiver", sub: "FR" },
  { k: "kline", title: "K-Line driver", sub: "K" },
];

interface Props {
  ecuName: string;
  variant: KarnexVariant;
  req: IoRequirement | null;
  can: CanChannel[];
  lin: LinChannel[];
}

export function BlockDiagram({ ecuName, variant, req, can, lin }: Props) {
  const need = (k: Kind) => (req ? Number((req as unknown as Record<string, number>)[k] ?? 0) : 0);
  const has = (k: Kind) => Number(variant.resources[k] ?? 0);
  const shown = <T extends { k: Kind }>(list: T[]) => list.filter((b) => need(b.k) > 0 || has(b.k) > 0);
  const ins = shown(INPUTS), outs = shown(OUTPUTS), buses = shown(BUSES);

  const mcu = { x: 370, y: 150, w: 220, h: 250 };
  const colY = (i: number, n: number) => 150 + (250 * (i + 0.5)) / Math.max(n, 1);
  const bh = (n: number) => Math.min(64, 250 / Math.max(n, 1) - 12);

  const state = (k: Kind) => {
    const n = need(k), c = has(k);
    return n > c ? "over" : n === 0 ? "idle" : "used";
  };
  const count = (k: Kind) => {
    const n = need(k), c = has(k);
    return n > c ? `needs ${n}, board has ${c}` : `${n} of ${c} used`;
  };

  const stage = (b: { k: Kind; title: string; sub: string }, i: number, n: number, left: boolean) => {
    const y = colY(i, n), h = bh(n), x = left ? 120 : 660, w = 180, st = state(b.k), color = KIND[b.k].color;
    const edge = left ? 20 : W - 20;
    return (
      <g key={b.k} className={`blk blk--${st}`} aria-label={`${b.title}: ${count(b.k)}`}>
        {/* connector -> stage -> MCU */}
        <path d={`M${edge} ${y} H${left ? x : x + w}`} stroke={color} className="blk__wire" markerEnd={left ? "url(#blk-arrow)" : undefined} markerStart={left ? undefined : "url(#blk-arrow-back)"} />
        <path d={`M${left ? x + w : mcu.x + mcu.w} ${y} H${left ? mcu.x : x}`} stroke={color} className="blk__wire" markerEnd="url(#blk-arrow)" />
        <rect x={x} y={y - h / 2} width={w} height={h} rx="10" className="blk__box" style={{ stroke: color }} />
        <text x={x + w / 2} y={y - (h > 50 ? 9 : 2)} textAnchor="middle" className="blk__title">{b.title}</text>
        {h > 50 && <text x={x + w / 2} y={y + 7} textAnchor="middle" className="blk__sub">{b.sub}</text>}
        <text x={x + w / 2} y={y + (h > 50 ? 23 : 13)} textAnchor="middle" className="blk__count" style={st === "over" ? undefined : { fill: color }}>{count(b.k)}</text>
        <text x={left ? edge + 4 : edge - 4} y={y - 7} textAnchor={left ? "start" : "end"} className="blk__pin">{KIND[b.k].short} {need(b.k) > 0 ? `x${need(b.k)}` : ""}</text>
      </g>
    );
  };

  const per = (variant.peripherals ?? []).map((p) => p.label);
  const inside = [
    ...(ins.some((b) => b.k === "di") || outs.length ? ["GPIO"] : []),
    ...(ins.some((b) => b.k === "ai") ? ["ADC"] : []),
    ...(ins.some((b) => b.k === "wss") || outs.some((b) => b.k === "pwmOut" || b.k === "hbridge") ? ["Timers / PWM"] : []),
    ...(buses.some((b) => b.k === "can") ? ["CAN controller"] : []),
    ...(buses.some((b) => b.k === "lin") ? ["LIN / UART"] : []),
    ...per.filter((l) => /spi|i2c|watchdog|flash|eeprom/i.test(l)).slice(0, 3),
  ].slice(0, 8);

  const bw = Math.min(170, (W - 120) / Math.max(buses.length, 1) - 16);
  const busX = (i: number) => W / 2 + (i - (buses.length - 1) / 2) * (bw + 16);
  const names = (k: Kind) => (k === "can" ? can.map((c) => c.name) : k === "lin" ? lin.map((c) => c.name) : []);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Block diagram of the ${variant.name}`} className="blkdiagram">
      <defs>
        <marker id="blk-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="context-stroke" /></marker>
        <marker id="blk-arrow-back" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" fill="context-stroke" /></marker>
      </defs>
      <text x={W / 2} y="22" textAnchor="middle" className="blk__head">{ecuName ? `${ecuName} on the ${variant.name}` : variant.name}</text>

      {/* connector edges */}
      <rect x="8" y="140" width="12" height="270" rx="4" className="blk__conn" />
      <rect x={W - 20} y="140" width="12" height="270" rx="4" className="blk__conn" />
      <text x="14" y="130" textAnchor="start" className="blk__edge">From sensors and switches</text>
      <text x={W - 14} y="130" textAnchor="end" className="blk__edge">To actuators and loads</text>

      {/* supply chain */}
      <g className="blk blk--used" aria-label="Supply">
        {[
          { x: 70, t: "Battery, ignition", s: variant.supply || "vehicle supply", w: 150 },
          { x: 250, t: "Input protection", s: "fuse, TVS, reverse polarity", w: 170 },
          { x: 450, t: "Power supply", s: "regulator: 5 V / 3.3 V", w: 170 },
          { x: 650, t: "Sensor supply", s: "5 V out to the sensors", w: 160 },
        ].map((b, i, all) => (
          <g key={b.t}>
            <rect x={b.x} y="44" width={b.w} height="50" rx="10" className="blk__box" style={{ stroke: KIND.power.color }} />
            <text x={b.x + b.w / 2} y="65" textAnchor="middle" className="blk__title">{b.t}</text>
            <text x={b.x + b.w / 2} y="82" textAnchor="middle" className="blk__sub">{b.s}</text>
            {i < all.length - 1 && <path d={`M${b.x + b.w} 69 H${all[i + 1].x}`} stroke={KIND.power.color} className="blk__wire" markerEnd="url(#blk-arrow)" />}
          </g>
        ))}
        <path d={`M535 94 V${mcu.y}`} stroke={KIND.power.color} className="blk__wire" markerEnd="url(#blk-arrow)" />
        <text x="543" y="126" className="blk__pin">logic supply, reset</text>
      </g>

      {ins.map((b, i) => stage(b, i, ins.length, true))}
      {outs.map((b, i) => stage(b, i, outs.length, false))}

      {/* microcontroller */}
      <g aria-label={`Microcontroller ${variant.mcu}`}>
        <rect x={mcu.x} y={mcu.y} width={mcu.w} height={mcu.h} rx="14" className="blk__mcu" />
        <text x={mcu.x + mcu.w / 2} y={mcu.y + 26} textAnchor="middle" className="blk__mcuname">Microcontroller</text>
        <text x={mcu.x + mcu.w / 2} y={mcu.y + 44} textAnchor="middle" className="blk__sub">{variant.mcu}{variant.mcuAssumed ? " (assumed)" : ""}</text>
        {inside.map((t, i) => {
          const cols = 2, cw = (mcu.w - 36) / cols, x = mcu.x + 12 + (i % cols) * (cw + 12), y = mcu.y + 60 + Math.floor(i / cols) * 42;
          return (
            <g key={t + i}>
              <rect x={x} y={y} width={cw} height="32" rx="7" className="blk__inner" />
              <text x={x + cw / 2} y={y + 20} textAnchor="middle" className="blk__innertext">{t.length > 15 ? t.slice(0, 14) + "." : t}</text>
            </g>
          );
        })}
        <text x={mcu.x + mcu.w / 2} y={mcu.y + mcu.h - 14} textAnchor="middle" className="blk__sub">application + K-Stack basic software</text>
      </g>

      {/* networks */}
      {buses.map((b, i) => {
        const x = busX(i) - bw / 2, st = state(b.k), color = KIND[b.k].color, nm = names(b.k);
        return (
          <g key={b.k} className={`blk blk--${st}`} aria-label={`${b.title}: ${count(b.k)}`}>
            <path d={`M${busX(i)} ${mcu.y + mcu.h} V448`} stroke={color} className="blk__wire" markerEnd="url(#blk-arrow)" markerStart="url(#blk-arrow-back)" />
            <rect x={x} y="448" width={bw} height="56" rx="10" className="blk__box" style={{ stroke: color }} />
            <text x={busX(i)} y="468" textAnchor="middle" className="blk__title">{b.title}</text>
            <text x={busX(i)} y="484" textAnchor="middle" className="blk__count" style={st === "over" ? undefined : { fill: color }}>{count(b.k)}</text>
            <text x={busX(i)} y="498" textAnchor="middle" className="blk__sub">{(nm.join(", ") || "").slice(0, 26)}</text>
            <path d={`M${busX(i)} 504 V532`} stroke={color} className="blk__wire" />
          </g>
        );
      })}
      {buses.length > 0 && (
        <>
          <rect x="60" y="532" width={W - 120} height="10" rx="4" className="blk__conn" />
          <text x={W / 2} y="556" textAnchor="middle" className="blk__edge">Vehicle networks and diagnostics</text>
        </>
      )}
    </svg>
  );
}
