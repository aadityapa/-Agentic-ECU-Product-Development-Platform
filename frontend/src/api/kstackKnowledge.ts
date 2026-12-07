/**
 * K-Stack's device knowledge (agent feature "device-knowledge", K-Stack 0206): what each pad of the part's package
 * can be routed to, and each MCAL parameter's allowed values, range, part limit and fixed value, read from a scratch
 * project K-Stack makes of the part. The push learns it before it configures Port or any MCAL module (engineer's
 * rule, 2026-12-06): a pin's PortPinMode / PortPinInitialMode / PortPinMuxSignal come from the function chosen on
 * that pad, PortPinDirection from its `dir`; only values listed for the pad or the parameter are sent; a container
 * count never goes past `partLimit`; a `fixedValue` is never changed; only modules K-Stack generates for this
 * family are generated. With "swc-knowledge" (K-Stack 0207) the BSW modules' schemas come too (modules=all) and
 * their values are checked the same way. Without "device-knowledge" the push works as before.
 */
import type { KStackAgent } from "./kstackAgent";

type Op = { op: string; path?: string; name?: string; value?: string; target?: string; parent?: string; type?: string };

export interface PadFunction { signal: string; instance?: string; rxSel?: string; rxSelValue?: number; mode?: string; dir?: string; alt?: string; mux?: string; portPinMode?: string | null; muxSignal?: string }
export interface PadField { name: string; default?: unknown; literals?: string[] | null }
export interface Pad { pad: string; port: string; container: string; pinId: number; features?: string[]; analogInputs?: string[]; functions: PadFunction[]; fields: PadField[] }
export interface SchemaParam { name: string; kind?: string; default?: unknown; literals?: string[] | null; min?: string | number | null; max?: string | number | null; perInstance?: boolean; fixedValue?: unknown; fixedReason?: string }
export interface SchemaContainer { type: string; lower?: number; upper?: number; partLimit?: number | null; parameters?: SchemaParam[]; children?: SchemaContainer[] }
export interface ModuleSchema { module: string; generation?: string; containers: SchemaContainer[] }
export interface Knowledge {
  device?: { modules?: { name: string; generation?: string }[] };
  pins?: { pins: Pad[] };
  schemas?: Record<string, ModuleSchema>;
  errors?: Record<string, unknown>;
}

/** The device knowledge of the project's part and package; null when the agent does not offer it or cannot give it. */
export async function loadKnowledge(k: KStackAgent, part: string, pkg?: string): Promise<Knowledge | null> {
  try {
    const hello = (await k.detect()) as { features?: string[] } | null;
    if (!hello?.features?.includes("device-knowledge") || !part) return null;
    // an agent with "swc-knowledge" (K-Stack 0207) also gives every BSW module's schema, so those values are checked too
    const q = new URLSearchParams({ modules: hello.features.includes("swc-knowledge") ? "all" : "mcal", ...(pkg ? { package: pkg } : {}) });
    return await k.get<Knowledge>(`/api/devices/${encodeURIComponent(part)}/knowledge?${q}`);
  } catch { return null; }
}

const N = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The HSIS spelling of a function in K-Stack's: CAN01_TXD -> CAN0_TXD01, ASCLIN3_ATX -> ASCLIN3_TX, RGMII_RCTL -> RGMII_RXCTL. */
export function kstackSignal(hsis: string): string {
  let s = hsis.trim().toUpperCase();
  const can = /^CAN(\d)(\d)_(TXD|RXD)([A-Z]?)$/.exec(s);
  if (can) s = `CAN${can[1]}_${can[3]}${can[1]}${can[2]}${can[4]}`;
  s = s.replace(/^(ASCLIN\d+)_ATX$/, "$1_TX").replace(/^(ASCLIN\d+)_ARX([A-Z]?)$/, "$1_RX$2")
    .replace(/RGMII_RCTL$/, "RGMII_RXCTL").replace(/RGMII_TCTL$/, "RGMII_TXCTL");
  return s;
}

/** The pad's function for the HSIS function, in its direction; one that the pad's mode can route comes first. */
export function functionFor(pad: Pad, hsis: string, dir: string): PadFunction | null {
  const w = N(kstackSignal(hsis));
  if (!w) return null;
  const stem = w.replace(/[A-Z]$/, "");
  const cands = pad.functions.filter((f) => N(f.signal) === w || N(f.signal).startsWith(stem) || (N(f.signal).length >= 6 && w.startsWith(N(f.signal))));
  const rank = (f: PadFunction) => (f.dir === dir ? 4 : 0) + (N(f.signal) === w ? 2 : 0) + (f.portPinMode ? 1 : 0);
  return cands.sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

const field = (pad: Pad, name: string) => pad.fields.find((f) => f.name === name);
const allowed = (pad: Pad, name: string, value: string) => { const l = field(pad, name)?.literals; return !l || l.includes(value); };

export interface PinAsk { name: string; port?: string; use?: string; function?: string; direction?: string }

/**
 * The routing of every assigned pin from its pad's functions, in place of what AI Studio wrote; any other Port value
 * of the pin is kept only when the pad lists it. Paths are AI Studio's own (Port/PortConfigSet/<pin>).
 */
export function routePins<T extends Op>(ops: T[], asks: PinAsk[], kn: Knowledge): { operations: T[]; routed: number; notes: string[] } {
  const pads = new Map((kn.pins?.pins ?? []).map((p) => [N(p.pad), p]));
  const ROUTE = ["PortPinMode", "PortPinInitialMode", "PortPinMuxSignal", "PortPinDirection"];
  const notes: string[] = [];
  const route = new Map<string, T[]>();
  const padOf = new Map<string, Pad>();
  for (const a of asks) {
    const pad = a.port ? pads.get(N(a.port)) : undefined;
    if (!pad) continue;
    padOf.set(a.name, pad);
    const at = `Port/PortConfigSet/${a.name}`;
    const mode0 = String(field(pad, "PortPinMode")?.default ?? "");
    let mode = mode0, mux = "", dir = a.direction === "OUT" ? "PORT_PIN_OUT" : "PORT_PIN_IN";
    if (a.use === "peripheral" && a.function) {
      const f = functionFor(pad, a.function, a.direction === "OUT" ? "OUT" : "IN");
      if (!f) { notes.push(`${a.name}: ${pad.pad} has no ${a.function}; its mode is left as K-Stack has it`); route.set(a.name, [{ op: "set", path: at, name: "PortPinDirection", value: dir } as T]); continue; }
      // a function without its own mode is an input the peripheral selects itself: the pad stays in its default mode
      mode = f.portPinMode || mode0;
      // an output on an ALT slot K-Stack's PortPinMode does not list (TC4D7 0209: ALT8..ALT15, eGTM is ALT9) cannot be selected: said, mode not sent
      if (!f.portPinMode && f.dir === "OUT" && /^ALT\d+$/.test(f.mode ?? "")) {
        if (allowed(pad, "PortPinMode", f.mode!)) mode = f.mode!;
        else { mode = ""; notes.push(`${a.name}: ${f.signal} is ${f.mode} on ${pad.pad}, which K-Stack's PortPinMode does not offer; the mode is left as K-Stack has it`); }
      }
      mux = f.muxSignal ?? "";
      dir = f.dir === "OUT" ? "PORT_PIN_OUT" : "PORT_PIN_IN";
    } else if (a.use === "analog") dir = "PORT_PIN_IN";
    const vals: [string, string][] = [["PortPinMode", mode], ["PortPinInitialMode", mode], ["PortPinMuxSignal", mux], ["PortPinDirection", dir]];
    route.set(a.name, vals.filter(([n, v]) => (v !== "" || n === "PortPinMuxSignal") && allowed(pad, n, v)).map(([n, v]) => ({ op: "set", path: at, name: n, value: v } as T)));
  }
  const out: T[] = [];
  const placed = new Set<string>();
  for (const op of ops) {
    const m = /^Port\/PortConfigSet\/([^/]+)$/.exec(op.path ?? "");
    const pad = m ? padOf.get(m[1]) : undefined;
    if (!m || !pad || op.op !== "set" || !op.name) { out.push(op); continue; }
    if (ROUTE.includes(op.name)) {
      if (!placed.has(m[1])) { out.push(...(route.get(m[1]) ?? [])); placed.add(m[1]); }
      continue;
    }
    if (op.value !== undefined && !allowed(pad, op.name, String(op.value))) { notes.push(`${m[1]} ${op.name} ${op.value}: not a value of pad ${pad.pad}`); continue; }
    out.push(op);
  }
  for (const [name, r] of route) if (!placed.has(name)) out.push(...r);
  return { operations: out, routed: route.size, notes };
}

function flat(c: SchemaContainer, into: Map<string, SchemaContainer>) { into.set(c.type, c); (c.children ?? []).forEach((x) => flat(x, into)); }

/**
 * Every other value checked against the module as it is on the part: only listed literals, within min/max, a fixed
 * value never changed, and no more containers of a type under one parent than the part allows (`have` counts K-Stack's own).
 */
export function keepToSchema<T extends Op>(ops: T[], kn: Knowledge, have: (parent: string, type: string) => number = () => 0): { operations: T[]; dropped: string[] } {
  const params = new Map<string, Map<string, SchemaParam>>();
  const containers = new Map<string, Map<string, SchemaContainer>>();
  for (const [mod, s] of Object.entries(kn.schemas ?? {})) {
    const cs = new Map<string, SchemaContainer>();
    (s.containers ?? []).forEach((c) => flat(c, cs));
    containers.set(mod, cs);
    const ps = new Map<string, SchemaParam>();
    for (const c of cs.values()) for (const p of c.parameters ?? []) if (!ps.has(p.name)) ps.set(p.name, p);
    params.set(mod, ps);
  }
  const dropped: string[] = [];
  const count = new Map<string, number>();
  const out: T[] = [];
  for (const op of ops) {
    const mod = (op.path ?? op.parent ?? "").split("/")[0];
    if (op.op === "insert" && op.type) {
      const c = containers.get(mod)?.get(op.type);
      if (c?.partLimit != null) {
        const key = `${op.parent}/${op.type}`;                 // the limit is per parent (AdcChannel: 16 per ADC unit)
        const n = (count.get(key) ?? have(op.parent ?? mod, op.type)) + 1;
        count.set(key, n);
        if (n > c.partLimit) { dropped.push(`${op.name ?? op.type}: ${op.type} is limited to ${c.partLimit} per ${op.parent?.split("/").pop() ?? mod} on this part`); continue; }
      }
      out.push(op);
      continue;
    }
    const p = op.op === "set" && op.name ? params.get(mod)?.get(op.name) : undefined;
    if (!p || op.value === undefined || mod === "Port" && p.perInstance) { out.push(op); continue; }
    const v = String(op.value);
    if (p.fixedValue !== null && p.fixedValue !== undefined && String(p.fixedValue) !== v) { dropped.push(`${op.path} / ${op.name} ${v}: fixed at ${String(p.fixedValue)} on this part${p.fixedReason ? ` (${p.fixedReason})` : ""}`); continue; }
    if (p.literals && p.literals.length && !p.literals.includes(v)) { dropped.push(`${op.path} / ${op.name} ${v}: not one of ${p.literals.slice(0, 6).join(", ")}${p.literals.length > 6 ? " …" : ""}`); continue; }
    const num = Number(v);
    if (v !== "" && !Number.isNaN(num)) {
      if (p.min !== null && p.min !== undefined && p.min !== "" && num < Number(p.min)) { dropped.push(`${op.path} / ${op.name} ${v}: below ${p.min}`); continue; }
      if (p.max !== null && p.max !== undefined && p.max !== "" && num > Number(p.max)) { dropped.push(`${op.path} / ${op.name} ${v}: above ${p.max}`); continue; }
    }
    out.push(op);
  }
  return { operations: out, dropped };
}

/** The modules K-Stack does not generate for this family (generation "none" or the S32K default layout). */
export function notGenerated(kn: Knowledge | null, modules: string[]): string[] {
  const g = new Map((kn?.device?.modules ?? []).map((m) => [m.name, m.generation ?? ""]));
  return modules.filter((m) => g.get(m) === "none" || g.get(m) === "s32k-default");
}
