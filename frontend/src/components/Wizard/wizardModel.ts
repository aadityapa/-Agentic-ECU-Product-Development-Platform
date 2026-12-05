// Shared model for the setup wizard and the live board view: signal kinds,
// defaults, and the rule that turns "how many of each" into "which pins".

import type {
  CanChannel,
  CatalogEcu,
  IoRequirement,
  KarnexVariant,
  LinChannel,
  PinSetup,
} from "../../api/ecuSelectClient";

export type Kind =
  | "di" | "ai" | "wss" | "hsOut" | "lsOut" | "hbridge" | "pwmOut"
  | "can" | "lin" | "kline" | "flexray" | "ethernet"
  | "power" | "gnd" | "ign" | "supply" | "nc" | "other";

export interface KindMeta {
  label: string;      // long name
  short: string;      // silkscreen / legend
  color: string;
  options: string[];  // what can be wired to it (first is the default)
}

export const KIND: Record<Kind, KindMeta> = {
  di:       { label: "Digital input", short: "DI", color: "#38d6ee", options: ["Active high", "Active low"] },
  ai:       { label: "Analog input", short: "AI", color: "#ffb547", options: ["Voltage sensor", "Resistive sensor", "Ratiometric sensor"] },
  wss:      { label: "Wheel-speed input", short: "WSS", color: "#f59bd0", options: [] },
  hsOut:    { label: "High-side output", short: "HS", color: "#b79cff", options: ["Lamp", "Relay", "Solenoid valve", "Heater", "Other load"] },
  lsOut:    { label: "Low-side output", short: "LS", color: "#7f9bff", options: ["Relay", "Solenoid valve", "LED", "Other load"] },
  hbridge:  { label: "H-bridge motor output", short: "M", color: "#ff8f5a", options: ["DC motor", "Linear actuator"] },
  pwmOut:   { label: "Analog (PWM) output", short: "PWM", color: "#ffd166", options: ["Proportional valve", "Dimmed lamp", "Fan"] },
  can:      { label: "CAN", short: "CAN", color: "#35d98a", options: [] },
  lin:      { label: "LIN", short: "LIN", color: "#c8e85a", options: [] },
  kline:    { label: "K-Line", short: "K", color: "#9fb3c8", options: [] },
  flexray:  { label: "FlexRay", short: "FR", color: "#4fd1c5", options: [] },
  ethernet: { label: "Ethernet", short: "ETH", color: "#5aa2ff", options: [] },
  power:    { label: "Battery supply", short: "BAT", color: "#ff5c6c", options: [] },
  gnd:      { label: "Ground", short: "GND", color: "#7d8a99", options: [] },
  ign:      { label: "Ignition input", short: "IGN", color: "#ff9db0", options: [] },
  supply:   { label: "Sensor supply", short: "5V", color: "#ffa3a3", options: [] },
  nc:       { label: "Not used", short: "", color: "#2a3340", options: [] },
  other:    { label: "Other", short: "", color: "#7d8a99", options: [] },
};

// Kinds the engineer sets a count for, in the order they are asked.
export const COUNT_KINDS: Kind[] = [
  "di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut", "can", "lin", "kline", "flexray",
];

export const CAN_BITRATES = ["125 kbit/s", "250 kbit/s", "500 kbit/s", "1 Mbit/s"];
export const CAN_PROTOCOLS = ["Application", "J1939", "Diagnostics (UDS)", "Calibration (XCP)"];
export const LIN_BITRATES = ["9.6 kbit/s", "19.2 kbit/s"];

export const newCan = (i: number): CanChannel => ({
  name: ["Vehicle CAN", "Private CAN", "Diagnostic CAN"][i] ?? `CAN ${i}`,
  bitrate: "500 kbit/s",
  canFd: false,
  terminated: i === 0,
  protocol: i === 2 ? "Diagnostics (UDS)" : "Application",
});

export const newLin = (i: number): LinChannel => ({
  name: `LIN ${i}`,
  role: "Master",
  bitrate: "19.2 kbit/s",
  nodes: 2,
});

/** Grow or shrink a channel list to `n`, keeping what the engineer typed. */
export function resize<T>(list: T[], n: number, make: (i: number) => T): T[] {
  if (list.length === n) return list;
  if (list.length > n) return list.slice(0, n);
  return [...list, ...Array.from({ length: n - list.length }, (_, k) => make(list.length + k))];
}

export interface PinEdit { label?: string; option?: string }

export interface AssignedPin {
  connector: string;
  block: string;
  pin: string;          // "A11"
  boardSignal: string;  // "IP-1"
  kind: Kind;           // may be re-typed (a spare motor driver used as PWM)
  nativeKind: Kind;     // the kind the board gives the pin
  group: string;        // channel id shared by its pins, "CAN0"
  key: string;          // edit key: kind + group
  used: boolean;
  label: string;        // engineer's name, or a sensible default
  option: string;
  row: number;
  col: number;
}

const ALWAYS: Kind[] = ["power", "gnd", "ign", "supply"];

/** What a pin most likely drives. Dedicated boards name their loads. */
function defaultOption(kind: Kind, signal: string): string {
  const opts = KIND[kind]?.options ?? [];
  if (kind === "hsOut") {
    if (/^MV_|Solenoid/i.test(signal)) return "Solenoid valve";
    if (/RETARDER/i.test(signal)) return "Relay";
  }
  return opts[0] ?? "";
}

/**
 * Decide which connector pins are in use. For each signal kind the board's
 * channels are taken in order (IP-1, IP-2, ...) until the requested count is
 * met. Spare M1-M4 motor drivers serve the analog (PWM) outputs.
 */
export function assignPins(
  variant: KarnexVariant | null,
  req: IoRequirement | null,
  can: CanChannel[],
  lin: LinChannel[],
  edits: Record<string, PinEdit>,
  /** Channels given to named signals: `${kind}:${group}` -> the kind it serves. They are always used. */
  placed: Record<string, Kind> = {},
  /** Network buses on the board: `${kind}:${group}` -> the bus (index into can or lin). When given, a
   *  CAN or LIN transceiver is used only for the bus mapped to it. */
  buses: Record<string, number> | null = null,
): AssignedPin[] {
  if (!variant) return [];
  const need = (k: Kind): number =>
    req ? Number((req as unknown as Record<string, number>)[k] ?? 0) : 0;

  // channel -> rank within its kind
  const connectors = variant.connectors ?? [];
  const ranks = new Map<string, Map<string, number>>();
  for (const c of connectors)
    for (const b of c.blocks)
      for (const p of b.pins) {
        if (!ranks.has(p.kind)) ranks.set(p.kind, new Map());
        ranks.get(p.kind)!.set(p.group, p.order);
      }
  const index = (kind: string, group: string): number => {
    const groups = [...(ranks.get(kind) ?? new Map()).entries()]
      .sort((a, b) => a[1] - b[1])
      .map(([g]) => g);
    return groups.indexOf(group);
  };
  // channels not given to a named signal fill the rest of each count, in board order
  const freeIndex = (kind: string, group: string): number => {
    const groups = [...(ranks.get(kind) ?? new Map()).entries()]
      .filter(([g]) => !placed[`${kind}:${g}`])
      .sort((a, b) => a[1] - b[1])
      .map(([g]) => g);
    return groups.indexOf(group);
  };
  const serving = (k: Kind) => Object.values(placed).filter((v) => v === k).length;
  const rest = (k: Kind) => Math.max(0, need(k) - serving(k));

  const out: AssignedPin[] = [];
  for (const c of connectors)
    for (const b of c.blocks) {
      const cols = Math.ceil(b.pins.length / b.rows);
      b.pins.forEach((p, i) => {
        let kind = p.kind as Kind;
        const idx = index(p.kind, p.group);
        const at = placed[`${p.kind}:${p.group}`];
        const fi = freeIndex(p.kind, p.group);
        let used = ALWAYS.includes(kind);
        const bus = buses && (kind === "can" || kind === "lin") ? buses[`${p.kind}:${p.group}`] : undefined;
        if (buses && (kind === "can" || kind === "lin") && !at) {
          used = bus !== undefined;
        } else if (at) {
          used = true;
          kind = at;
        } else if (kind === "hbridge") {
          if (fi < rest("hbridge")) used = true;
          // boards without PWM pins of their own deliver PWM on a spare motor driver
          else if (!ranks.has("pwmOut") && fi < rest("hbridge") + rest("pwmOut")) { used = true; kind = "pwmOut"; }
        } else if (COUNT_KINDS.includes(kind)) {
          used = fi < rest(kind);
        }
        const key = `${kind}:${p.group}`;
        const edit = edits[key] ?? {};
        let fallback = p.signal;
        const bi = bus ?? idx;
        if (kind === "can" && can[bi]) fallback = `${can[bi].name || `CAN ${bi}`} ${/L(_T)?$/.test(p.signal) ? "L" : "H"}${/_T$/.test(p.signal) ? " termination" : ""}`;
        if (kind === "lin" && lin[bi]) fallback = lin[bi].name || `LIN ${bi}`;
        out.push({
          connector: c.id, block: b.prefix, pin: p.pin, boardSignal: p.signal, kind, nativeKind: p.kind as Kind,
          group: p.group, key, used,
          label: (edit.label ?? "").trim() || fallback,
          option: edit.option ?? defaultOption(kind, p.signal),
          row: Math.floor(i / cols), col: i % cols,
        });
      });
    }
  return out;
}

/** One row per channel for the pin table (CAN H/L and M1 OUT1/OUT2 collapse). */
export interface Channel {
  key: string;
  kind: Kind;
  connector: string;
  pins: string[];
  boardSignals: string[];
  label: string;
  option: string;
}

export function channelsOf(pins: AssignedPin[]): Channel[] {
  const map = new Map<string, Channel>();
  for (const p of pins) {
    if (!p.used || ALWAYS.includes(p.kind)) continue;
    const id = `${p.connector}|${p.key}`;
    const ch = map.get(id);
    if (ch) { ch.pins.push(p.pin); ch.boardSignals.push(p.boardSignal); }
    else map.set(id, {
      key: p.key, kind: p.kind, connector: p.connector, pins: [p.pin],
      boardSignals: [p.boardSignal], label: p.label, option: p.option,
    });
  }
  return [...map.values()];
}

export function toPinSetup(pins: AssignedPin[]): PinSetup[] {
  return pins
    .filter((p) => p.used && !ALWAYS.includes(p.kind))
    .map((p) => ({
      connector: p.connector, pin: p.pin, kind: p.kind,
      boardSignal: p.boardSignal, label: p.label, option: p.option,
    }));
}

/** Rebuild the edit map from a saved setup (saved per pin, edited per channel). */
export function editsFromSetup(
  variant: KarnexVariant | undefined,
  pins: PinSetup[],
): Record<string, PinEdit> {
  const out: Record<string, PinEdit> = {};
  if (!variant) return out;
  const groupOf = new Map<string, string>();
  for (const c of variant.connectors ?? [])
    for (const b of c.blocks)
      for (const p of b.pins) groupOf.set(`${c.id}.${p.pin}`, p.group);
  for (const p of pins) {
    const g = groupOf.get(`${p.connector}.${p.pin}`);
    if (g === undefined) continue;
    // Bus pins are named after their bus, and an unnamed pin was saved under
    // its board signal: neither is something the engineer typed.
    const typed = p.kind !== "can" && p.kind !== "lin" && p.label !== p.boardSignal;
    const key = `${p.kind}:${g}`;
    out[key] = { ...out[key], ...(typed ? { label: p.label } : {}), option: p.option };
  }
  return out;
}

/**
 * Channels of a saved setup that are not the ones the counts alone would give
 * (a signal was put on a particular pin). Reopening the setup keeps them there.
 */
export function placementsFromSetup(
  variant: KarnexVariant | undefined,
  req: IoRequirement | null,
  pins: PinSetup[],
): Record<string, Kind> {
  if (!variant || !pins.length) return {};
  const native = new Map<string, { kind: string; group: string }>();
  for (const c of variant.connectors ?? [])
    for (const b of c.blocks)
      for (const p of b.pins) native.set(`${c.id}.${p.pin}`, { kind: p.kind, group: p.group });
  const saved: Record<string, Kind> = {};
  for (const p of pins) {
    const n = native.get(`${p.connector}.${p.pin}`);
    if (n && COUNT_KINDS.includes(n.kind as Kind)) saved[`${n.kind}:${n.group}`] = p.kind as Kind;
  }
  const plain = new Set(
    assignPins(variant, req, [], [], {})
      .filter((p) => p.used && COUNT_KINDS.includes(p.kind))
      .map((p) => `${p.nativeKind}:${p.group}`),
  );
  const same = Object.keys(saved).length === plain.size && Object.keys(saved).every((k) => plain.has(k));
  return same ? {} : saved;
}

export const blankRequirement = (): IoRequirement => ({
  di: 0, ai: 0, wss: 0, hsOut: 0, lsOut: 0, hbridge: 0, pwmOut: 0,
  can: 0, lin: 0, ethernet: 0, flexray: 0, kline: 0, specials: [],
});

/** Fill in counts an older saved project or backend may not have. */
export const completeRequirement = (r: Partial<IoRequirement>): IoRequirement => ({
  ...blankRequirement(),
  ...r,
  specials: r.specials ?? [],
});

/** Every word of the query must appear in the ECU's name, function, domain or aliases. */
export function ecuMatches(e: CatalogEcu, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [e.name, e.abbr ?? "", e.primaryFunction, e.category, ...(e.aliases ?? [])].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

export const domainsOf = (catalog: CatalogEcu[]): { name: string; ecus: CatalogEcu[] }[] => {
  const map = new Map<string, CatalogEcu[]>();
  for (const e of catalog) map.set(e.category, [...(map.get(e.category) ?? []), e]);
  return [...map.entries()].map(([name, ecus]) => ({ name, ecus }));
};
