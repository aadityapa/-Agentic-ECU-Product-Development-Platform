// Named signals from the requirement documents, each with a proposed board
// channel and the reason for it. The engineer confirms or changes every one.
//
// Order of preference, all signals together, so a pin the document names is
// never taken by a weaker guess first:
//   1. the engineer's own choice
//   2. the connector pin the document names
//   3. the MCU pin the document names (through the board's HSIS MCU table)
//   4. a board channel whose name matches (wheel position, valve, bus number)
//   5. the next free channel of the right kind, in board order
//   6. a spare motor driver for a PWM output, when no PWM pin is free

import type { KarnexVariant, RequirementSignal } from "../../api/ecuSelectClient";
import { COUNT_KINDS, KIND, type Kind, type PinEdit } from "./wizardModel";

export interface McuPinRef { mcuPin: string; pad: string; signal: string; function: string; direction?: string }

export interface BoardChannel {
  id: string;            // `${kind}:${group}` with the board's own kind
  kind: Kind;
  group: string;
  order: number;
  connector: string;
  pins: string[];
  boardSignals: string[];
  mcu: McuPinRef[];
}

export interface SignalChoice {
  channel: string | null;   // null: the engineer left it off the board
  confirmed: boolean;
  /** Kept when a proposal is confirmed as it stood, so its reason stays visible. */
  reason?: string;
  /** "Do not consider": the signal is left out of this project and takes no pin. */
  skipped?: boolean;
}

export type How = "user" | "named" | "mcu" | "name" | "order" | "substitute" | "none";

/**
 * How well a pin suits a signal, judged by the HSIS:
 *   ok        the pin's circuit is made for this kind of signal
 *   caution   it can work, but differs from what the document says (check it)
 *   mismatch  the pin's MCU function cannot serve the signal; needs "Use anyway"
 */
export type Fit = "ok" | "caution" | "mismatch";

export interface Proposal {
  signal: RequirementSignal;
  channel: BoardChannel | null;
  servesAs: Kind | null;    // a spare motor driver serves a PWM output
  how: How;
  reason: string;
  warning: string;
  fit: Fit;
  confirmed: boolean;
  /** Left out of the project by the engineer ("Do not consider"). */
  skipped?: boolean;
  /** The connector pin the document names, when this board has no such pin (another harness). */
  foreignPin?: string;
}

const BUS: Kind[] = ["can", "lin", "kline", "flexray"];

// ---------------------------------------------------------------- MCU function classes
export type FnClass = "gpio-in" | "gpio-out" | "adc" | "pwm" | "capture" | "can" | "uart" | "spi" | "other";

export const CLASS_TEXT: Record<FnClass, string> = {
  "gpio-in": "GPIO input", "gpio-out": "GPIO output", adc: "ADC", pwm: "timer PWM output", capture: "timer capture input",
  can: "CAN", uart: "UART/LIN", spi: "SPI", other: "other function",
};

/** What one MCU pin does, from the HSIS "Used As" and "Direction" columns. */
export function fnClass(m: McuPinRef): FnClass {
  const f = (m.function || "").toUpperCase();
  const d = (m.direction || "").toLowerCase();
  const isIn = /\bin|input/.test(d) && !/out/.test(d);
  if (/CAN\d*[_\s-]?(TX|RX)|\bCAN\b/.test(f)) return "can";
  if (/UART|\bSCI|LIN|RLIN|ASCLIN/.test(f)) return "uart";
  if (/SPI|MOSI|MISO|\bSCK|\bCSI|QSPI/.test(f)) return "spi";
  if (/ADC|AIN|\bAN\d|_SE\d|VADC|DSADC|ANALOG/.test(f)) return "adc";
  if (/FTM|TPM|PWM|\bTIM|CCU|TAU|GTM|TOM|ATOM|CAPTURE|ICU|EMIOS|FLEXPWM|TIMER/.test(f)) return isIn ? "capture" : "pwm";
  if (/GPIO|DIGITAL|^PT[A-E]\d+$|^P\d+_\d+$|^$/.test(f) || !f) return isIn || /input/i.test(f) ? "gpio-in" : "gpio-out";
  return "other";
}

/** The MCU functions behind a board channel, from its HSIS rows. */
export function channelClasses(c: BoardChannel): Set<FnClass> {
  return new Set(c.mcu.map(fnClass));
}

// what a signal of each kind needs from its MCU pin (any one of them)
const NEEDS: Partial<Record<Kind, FnClass[]>> = {
  di: ["gpio-in", "capture"], ai: ["adc"], wss: ["capture", "gpio-in"],
  hsOut: ["gpio-out", "pwm"], lsOut: ["gpio-out", "pwm"], hbridge: ["pwm", "gpio-out"], pwmOut: ["pwm"],
  can: ["can"], lin: ["uart"], kline: ["uart"],
};
const WHY: Partial<Record<Kind, string>> = {
  di: "an input circuit to read the switch", ai: "an ADC to measure the voltage", wss: "a timer capture to measure the frequency",
  hsOut: "a driver to switch the load", lsOut: "a driver to switch the load", hbridge: "a motor driver with PWM",
  pwmOut: "a timer to make the PWM", can: "a CAN controller", lin: "a UART for LIN", kline: "a UART for K-Line",
};
// kinds whose board circuits can stand in for each other, with what to check
const NEAR: Record<string, string> = {
  "pwmOut>hbridge": "A spare motor driver delivers the PWM; its HSIS has a PWM timer pin.",
  "hsOut>lsOut": "Both are output drivers, but a low-side driver switches to ground: wire the load to the battery.",
  "lsOut>hsOut": "Both are output drivers, but a high-side driver switches the supply: wire the load to ground.",
  "hsOut>hbridge": "A half of a motor driver can switch a load; check its current rating.",
  "lsOut>hbridge": "A half of a motor driver can switch a load; check its current rating.",
  "di>wss": "A wheel-speed input can read a switch, but its sensor supply and threshold differ.",
  "wss>di": "A digital input can count a slow frequency only; check the sensor type.",
};

/** How well channel c suits signal sig, and why. */
export function judge(sig: RequirementSignal, c: BoardChannel, servesAs: Kind = c.kind): { fit: Fit; note: string } {
  const have = channelClasses(c);
  const haveText = [...have].map((x) => CLASS_TEXT[x]).join(", ") || "not given in the HSIS";
  const mcuText = c.mcu.length ? `MCU ${c.mcu.slice(0, 3).map((m) => `${m.mcuPin} ${m.function || "GPIO"}`).join(", ")}` : "";
  if (sig.kind === "other")
    return { fit: "caution", note: `The tool could not tell what this signal is. ${c.pins.join(" / ")} is ${aKind(c.kind)}${mcuText ? ` (${mcuText})` : ""}: check that it suits.` };
  const k = sig.kind as Kind;
  if (k === c.kind) return { fit: "ok", note: "" };
  const near = NEAR[`${k}>${c.kind}`];
  const need = NEEDS[k] ?? [];
  const served = !c.mcu.length || need.some((x) => have.has(x));
  if (near && served) return { fit: "caution", note: near };
  if (servesAs === "pwmOut" && k === "pwmOut" && served) return { fit: "caution", note: NEAR["pwmOut>hbridge"] };
  return {
    fit: "mismatch",
    note: `The document calls it ${aKind(k)}, which needs ${WHY[k] ?? "a matching circuit"}. ${c.pins.join(" / ")} is ${aKind(c.kind)}` +
      ` on this board; its HSIS function is ${haveText}${mcuText ? ` (${mcuText})` : ""}. The pin keeps that function.`,
  };
}

/** The board's connector channels that a signal can go to. */
export function boardChannels(variant: KarnexVariant | null): BoardChannel[] {
  if (!variant) return [];
  const map = new Map<string, BoardChannel>();
  for (const c of variant.connectors ?? [])
    for (const b of c.blocks)
      for (const p of b.pins) {
        const kind = p.kind as Kind;
        if (!COUNT_KINDS.includes(kind)) continue;
        const id = `${kind}:${p.group}`;
        const ch = map.get(id);
        if (ch) {
          ch.pins.push(`${c.id}.${p.pin}`);
          ch.boardSignals.push(p.signal);
        } else {
          map.set(id, {
            id, kind, group: p.group, order: p.order, connector: c.id, pins: [`${c.id}.${p.pin}`],
            boardSignals: [p.signal], mcu: variant.mcuMap?.[`${kind}:${p.order}`] ?? [],
          });
        }
      }
  return [...map.values()].sort((a, b) =>
    COUNT_KINDS.indexOf(a.kind) - COUNT_KINDS.indexOf(b.kind) || a.order - b.order);
}

// ---------------------------------------------------------------- matching helpers
const norm = (s: string) => s.toUpperCase().replace(/\s+/g, "");

/** "J2.A5", "X1-5", "J2 / A11", "pin 7" -> connector and pin. */
export function parsePin(text: string): { conn: string; pin: string } | null {
  const t = text.toUpperCase().replace(/\bPIN\b/g, " ").trim();
  if (!t) return null;
  let m = t.match(/^([A-Z]{1,3}\d{0,2})\s*[.\-/:,\s]\s*([A-Z]{0,2})\s*0*(\d{1,3})$/);
  if (m) return { conn: m[1], pin: `${m[2]}${m[3]}` };
  m = t.match(/^([A-Z]{0,2})0*(\d{1,3})$/);
  if (m) return { conn: "", pin: `${m[1]}${m[2]}` };
  return null;
}

const GENERIC = new Set([
  "IN", "OUT", "INPUT", "OUTPUT", "SIGNAL", "SENSOR", "UC", "DI", "DO", "AI", "AN", "ANI", "CTRL", "CONTROL",
  "PIN", "THE", "AND", "OF", "FOR", "TO", "SW", "HS", "LS", "HSD", "LSD", "DRIVE", "DRIVER", "FB", "ERROR",
  "COMMON", "LOAD", "MODULATOR", "NOT", "USED", "FREQ", "SPEED", "WHEEL", "WSS", "H", "L", "HIGH", "LOW",
]);

function tokens(text: string): Set<string> {
  const t = ` ${text.toUpperCase()} `
    .replace(/FRONT[\s_-]*LEFT|LEFT[\s_-]*FRONT/g, " LF ")
    .replace(/FRONT[\s_-]*RIGHT|RIGHT[\s_-]*FRONT/g, " RF ")
    .replace(/REAR[\s_-]*LEFT|LEFT[\s_-]*REAR/g, " LR ")
    .replace(/REAR[\s_-]*RIGHT|RIGHT[\s_-]*REAR/g, " RR ")
    .replace(/INLET/g, " IV ").replace(/OUTLET/g, " OV ");
  const out = new Set<string>();
  for (let w of t.split(/[^A-Z0-9]+/)) {
    w = { FL: "LF", FR: "RF", RL: "LR" }[w] ?? w;
    if (w && !GENERIC.has(w) && (w.length >= 2 || /\d/.test(w))) out.add(w);
  }
  return out;
}

function nameScore(sig: RequirementSignal, ch: BoardChannel): { score: number; shared: string[] } {
  const a = tokens(`${sig.name} ${sig.device}`);
  const b = tokens(ch.boardSignals.join(" "));
  const shared = [...a].filter((x) => b.has(x));
  const words = shared.filter((x) => !/^\d+$/.test(x)).length;
  const nums = shared.length - words;
  return { score: words > 0 ? words + nums * 0.5 : 0, shared };
}

const busBase = (name: string) => norm(name).replace(/[_-]*(H|L|HIGH|LOW|P|N)$/, "");
const busNumber = (name: string) => (norm(name).match(/(?:CAN|LIN|FR|K)[_-]?(\d)/) ?? [])[1];

const lower = (k: Kind) => KIND[k].label.charAt(0).toLowerCase() + KIND[k].label.slice(1);
/** "a digital input", "an analog input" */
const aKind = (k: Kind) => `${/^[aeiou]/i.test(lower(k)) ? "an" : "a"} ${lower(k)}`;

// ---------------------------------------------------------------- proposals
export function proposePins(
  variant: KarnexVariant | null,
  signals: RequirementSignal[],
  choices: Record<string, SignalChoice>,
): Proposal[] {
  const chans = boardChannels(variant);
  const byId = new Map(chans.map((c) => [c.id, c]));
  const taken = new Map<string, string>();          // channel id -> signal id (buses are shared by H/L)
  const busOf = new Map<string, string>();          // bus base name -> channel id
  const out = new Map<string, Proposal>();
  const hasPwm = chans.some((c) => c.kind === "pwmOut");

  const free = (c: BoardChannel, sig: RequirementSignal) =>
    BUS.includes(c.kind) ? !taken.has(c.id) || busOf.get(busBase(sig.name)) === c.id : !taken.has(c.id);
  const take = (sig: RequirementSignal, c: BoardChannel, servesAs: Kind, how: How, reason: string, warning = "") => {
    taken.set(c.id, sig.id);
    if (BUS.includes(c.kind)) busOf.set(busBase(sig.name), c.id);
    const j = judge(sig, c, servesAs);
    out.set(sig.id, { signal: sig, channel: c, servesAs, how, reason, warning: [j.note, warning].filter(Boolean).join(" "),
      fit: j.fit, confirmed: !!choices[sig.id]?.confirmed });
  };
  const fits = (sig: RequirementSignal, c: BoardChannel) => c.kind === sig.kind;
  const where = (sig: RequirementSignal) =>
    [sig.document, sig.quote && sig.source === "table" ? sig.quote : ""].filter(Boolean).join(", ");

  // 1. the engineer's own choices
  for (const sig of signals) {
    const ch = choices[sig.id];
    if (!ch) continue;
    if (ch.skipped) {
      out.set(sig.id, { signal: sig, channel: null, servesAs: null, how: "user",
        reason: "Left out of this project by you. It takes no pin and is not configured.",
        warning: "", fit: "ok", confirmed: true, skipped: true });
      continue;
    }
    if (ch.channel === null) {
      out.set(sig.id, { signal: sig, channel: null, servesAs: null, how: "user", reason: ch.reason ?? "Left off the board by you",
        warning: "", fit: "ok", confirmed: ch.confirmed });
      continue;
    }
    const c = byId.get(ch.channel);
    if (!c) continue;                                 // a channel of another board: propose again
    if (judge(sig, c).fit === "mismatch") continue;   // the HSIS does not allow it (an older choice): propose again
    const servesAs: Kind = c.kind === "hbridge" && sig.kind === "pwmOut" ? "pwmOut" : c.kind;
    take(sig, c, servesAs, "user", ch.reason ?? "Chosen by you");
  }

  const open = () => signals.filter((s) => !out.has(s.id));
  const warnings = new Map<string, string>();
  const foreign = new Map<string, string>();

  // 2. the connector pin the document names
  for (const sig of open()) {
    if (!sig.pin) continue;
    const want = parsePin(sig.pin);
    if (!want) continue;
    const hits = chans.filter((c) => c.pins.some((p) => {
      const [conn, pin] = p.split(".");
      return norm(pin) === want.pin && (!want.conn || norm(conn) === want.conn);
    }));
    if (hits.length === 1) {
      const c = hits[0];
      const at = Math.max(0, c.pins.findIndex((p) => norm(p.split(".")[1]) === want.pin));
      const pinText = c.pins[at];
      const same = norm(pinText) === norm(sig.pin);
      if (fits(sig, c) || sig.kind === "other") {
        if (free(c, sig)) take(sig, c, c.kind, "named", `${where(sig) || "The document"} asks for ${sig.pin}${same ? "" : `, which is ${pinText}`}, ${c.boardSignals[at]} on this board`);
        else warnings.set(sig.id, `${sig.pin} is asked for, but another signal is already on it.`);
      } else {
        warnings.set(sig.id, `${sig.pin} is asked for, but on this board it is ${aKind(c.kind)}.`);
      }
    } else if (hits.length > 1) {
      warnings.set(sig.id, `${sig.pin} fits ${hits.length} connectors; name the connector as well.`);
    } else {
      const other = (variant?.connectors ?? []).some((cn) => cn.blocks.some((b) => b.pins.some((p) =>
        norm(p.pin) === want.pin && (!want.conn || norm(cn.id) === want.conn))));
      // a pin of another connector: said once for all such signals, not on every row
      if (other) warnings.set(sig.id, `${sig.pin} is a supply or unused pin on this board.`);
      else foreign.set(sig.id, sig.pin);
    }
  }

  // 3. the MCU pin the document names
  for (const sig of open()) {
    if (!sig.mcuPin) continue;
    const want = norm(sig.mcuPin).replace(/^PIN/, "");
    const c = chans.find((x) => x.mcu.some((m) => [m.mcuPin, m.pad, m.signal].some((v) => v && norm(v) === want)));
    if (c && (fits(sig, c) || sig.kind === "other") && free(c, sig)) {
      const m = c.mcu.find((x) => [x.mcuPin, x.pad, x.signal].some((v) => v && norm(v) === want))!;
      take(sig, c, c.kind, "mcu", `${where(sig) || "The document"} asks for MCU pin ${sig.mcuPin}; on this board that is ${m.signal} behind ${c.pins.join(" / ")}`);
    }
  }

  // 4. a matching board channel name
  for (const sig of open()) {
    if (BUS.includes(sig.kind as Kind)) {
      const n = busNumber(sig.name);
      const known = busOf.get(busBase(sig.name));
      const c = known ? byId.get(known) : chans.find((x) => x.kind === sig.kind && n !== undefined && x.order === Number(n) && free(x, sig));
      if (c) take(sig, c, c.kind, "name", known ? "Same bus as its other wire" : `${KIND[c.kind].short} ${n} of the document is ${c.group} on this board`);
      continue;
    }
    let best: { c: BoardChannel; score: number; shared: string[] } | null = null;
    for (const c of chans) {
      if (!fits(sig, c) || !free(c, sig)) continue;
      const s = nameScore(sig, c);
      if (s.score >= 1 && (!best || s.score > best.score)) best = { c, ...s };
    }
    if (best) take(sig, best.c, best.c.kind, "name", `Board signal ${best.c.boardSignals.join(" / ")} matches ${best.shared.join(", ")}`);
  }

  // 5. the next free channel of the right kind; 6. a spare motor driver for PWM
  for (const sig of open()) {
    if (sig.kind === "other") continue;
    const c = chans.find((x) => fits(sig, x) && free(x, sig));
    if (c) { take(sig, c, c.kind, "order", `Next free ${lower(c.kind)} in board order`); continue; }
    if (sig.kind === "pwmOut") {
      const m = chans.find((x) => x.kind === "hbridge" && free(x, sig));
      if (m) {
        take(sig, m, "pwmOut", "substitute",
          hasPwm ? "No PWM output pin is free: a spare motor driver delivers the PWM" : "The board has no PWM pins: a spare motor driver delivers the PWM");
      }
    }
  }

  return signals.map((sig) => {
    const p = out.get(sig.id);
    const warn = warnings.get(sig.id) ?? "";
    const fp = foreign.has(sig.id) ? { foreignPin: foreign.get(sig.id) } : {};
    if (p) return { ...(warn && p.how !== "named" ? { ...p, warning: [p.warning, warn].filter(Boolean).join(" ") } : p), ...fp };
    // a mismatch is only ever the engineer's own choice, and needs "Use anyway"
    const total = chans.filter((c) => c.kind === sig.kind).length;
    let reason = sig.kind === "other"
      ? "Not recognised as an input or output: choose a pin, or leave it off"
      : total === 0
        ? `The ${variant?.name ?? "board"} has no ${lower(sig.kind as Kind)}`
        : total === 1
          ? `The board's only ${lower(sig.kind as Kind)} is taken`
          : `All ${total} ${lower(sig.kind as Kind)}s of the board are taken`;
    const spares = sig.kind === "pwmOut" ? chans.filter((c) => c.kind === "hbridge").length : 0;
    if (spares) reason += `, and its ${spares} spare motor driver${spares === 1 ? " is" : "s are"} used by other signals`;
    return { signal: sig, channel: null, servesAs: null, how: "none" as How, reason, warning: warn,
      fit: (sig.kind === "other" ? "caution" : "ok") as Fit, confirmed: !!choices[sig.id]?.confirmed, ...fp };
  });
}

/** Channel id -> what it serves, for assignPins. */
export function placementsOf(proposals: Proposal[]): Record<string, Kind> {
  const out: Record<string, Kind> = {};
  for (const p of proposals) if (p.channel && p.servesAs) out[p.channel.id] = p.servesAs;
  return out;
}

/** The signal names and devices as pin edits (the engineer's own edits win over these). */
export function signalEdits(proposals: Proposal[]): Record<string, PinEdit> {
  const out: Record<string, PinEdit> = {};
  for (const p of proposals) {
    if (!p.channel || !p.servesAs || BUS.includes(p.servesAs)) continue;
    const key = `${p.servesAs}:${p.channel.group}`;
    if (out[key]) continue;
    const opts = KIND[p.servesAs].options;
    out[key] = { label: p.signal.name.slice(0, 48), ...(opts.includes(p.signal.option) ? { option: p.signal.option } : {}) };
  }
  return out;
}


/** Accepted pins that do not suit their signal, for the saved setup, the Review step and the project file. */
export interface Deviation {
  signal: string; signalKind: string; channelKind: string; pins: string[]; mcu: string; level: "mismatch" | "caution"; note: string;
}

export function deviationsOf(proposals: Proposal[]): Deviation[] {
  return proposals
    // a PWM output on a spare motor driver is how the board is designed: not a deviation
    .filter((p) => p.confirmed && p.channel && p.fit !== "ok" && !(p.signal.kind === "pwmOut" && p.channel.kind === "hbridge"))
    .map((p) => ({
      signal: p.signal.name, signalKind: p.signal.kind, channelKind: p.channel!.kind, pins: p.channel!.pins,
      mcu: p.channel!.mcu.map((m) => `${m.mcuPin} ${m.signal} (${m.function || "GPIO"})`).join(", "),
      level: p.fit as "mismatch" | "caution", note: p.warning,
    }));
}

/** Signals the engineer left out with "Do not consider", for the Review step and the saved setup. */
export function notConsideredOf(proposals: Proposal[]): string[] {
  return proposals.filter((p) => p.skipped).map((p) => p.signal.name);
}
