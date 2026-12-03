// Behavioural simulation of the ECU's pins. Pure functions: given what the
// engineer has switched on and which faults are injected, work out what each
// pin does and which faults the ECU can see.
//
// It follows two sources:
//   * the Karnex HSIS documents for supply thresholds and the ABS valve
//     feedback values, and
//   * the standard behaviour of protected automotive output drivers: a short
//     to ground on a high-side output shows as over-current while the output
//     is ON; an open load or a short to battery is seen while it is OFF.
// It is not a circuit simulation: there is no schematic behind it.

import type { KarnexVariant } from "../../api/ecuSelectClient";
import type { Channel, Kind } from "../Wizard/wizardModel";

export type Fault = "none" | "short_gnd" | "short_bat" | "open";
export type BusFault = "none" | "short" | "open";
export type MechMode = "off" | "vibration" | "shock";

export interface SimState {
  ignition: boolean;
  battery: number;                    // volts at the battery pins
  input: Record<string, number>;      // DI: 0/1, AI: volts, WSS: km/h
  output: Record<string, number>;     // HS/LS: 0/1, H-bridge: -1/0/1, PWM: duty %
  fault: Record<string, Fault>;
  bus: Record<string, BusFault>;
  mech: { mode: MechMode; preset: string; freq: number; accel: number };
  /** False: the input protection (TVS diode, reverse-polarity switch) is bridged, as on a bench experiment. */
  protection: boolean;
}

export const FAULT_LABEL: Record<Fault, string> = {
  none: "No fault",
  short_gnd: "Short to ground",
  short_bat: "Short to battery",
  open: "Open circuit",
};
export const BUS_FAULT_LABEL: Record<BusFault, string> = {
  none: "No fault", short: "Bus lines shorted", open: "Wire broken",
};

// Mechanical shock pulses of ISO 16750-3 (half-sine), as published by test
// houses: 500 m/s2 for 6 ms is the general profile, the 11 ms pulse is the
// one for parts on doors and flaps.
export const SHOCK_PRESETS = [
  { id: "iso-6", label: "500 m/s², 6 ms", accel: 500, ms: 6 },
  { id: "iso-11", label: "500 m/s², 11 ms", accel: 500, ms: 11 },
  { id: "iso-300", label: "300 m/s², 6 ms", accel: 300, ms: 6 },
] as const;

export interface SupplyLimits { low: number; high: number; nominal: number; source: string }

export function supplyLimits(variant: KarnexVariant): SupplyLimits {
  // ABS HSIS: low-voltage detection below 16.5 V, high-voltage detection at 28 V.
  if (variant.id === "abs") return { low: 16.5, high: 28, nominal: 24, source: "ABS HSIS voltage detection" };
  const m = variant.supply.match(/([\d.]+)\D+([\d.]+)/);
  const low = m ? Number(m[1]) : 9;
  const high = m ? Number(m[2]) : 28;
  return { low, high, nominal: 24, source: "HSIS operating voltage range" };
}

export function initialSim(variant: KarnexVariant, channels: Channel[]): SimState {
  const s: SimState = {
    ignition: true, battery: supplyLimits(variant).nominal, input: {}, output: {}, fault: {}, bus: {}, protection: true,
    mech: { mode: "off", preset: SHOCK_PRESETS[0].id, freq: 50, accel: 30 },
  };
  for (const c of channels) {
    if (c.kind === "ai") s.input[c.key] = 2.5;
    else if (c.kind === "wss") s.input[c.key] = 40;
    else if (c.kind === "di") s.input[c.key] = 0;
  }
  return s;
}

export type ChannelState = "off" | "idle" | "active" | "fault";

export interface ChannelResult {
  key: string;
  kind: Kind;
  label: string;
  state: ChannelState;
  /** Current through the pin: 1 leaves the ECU, -1 enters it, 0 none. */
  flow: -1 | 0 | 1;
  reading: string;            // what the ECU sees or drives
  diag: string | null;        // fault as the ECU reports it
  latent: boolean;            // a fault is present but cannot be seen in this state
  overcurrent: boolean;       // the driver is in protection
  feedback: string | null;    // HSIS feedback values, where the HSIS gives them
}

export interface SimResult {
  supply: "off" | "under" | "ok" | "over";
  powered: boolean;           // logic is running
  outputsEnabled: boolean;    // drivers may switch
  supplyNote: string;
  channels: Record<string, ChannelResult>;
  faults: { key: string; label: string; text: string }[];
}

const OUT: Kind[] = ["hsOut", "lsOut", "hbridge", "pwmOut"];
const BUS: Kind[] = ["can", "lin", "kline", "flexray"];

// ABS HSIS, "Modulator Valve Error Checks": feedback pin and error voltage.
const ABS_MV_FEEDBACK: Record<string, string> = {
  normal: "MV_FB = 1, error feedback 0.003 V",
  open: "MV_FB = 0, error feedback 3.529 V",
  short_bat: "MV_FB = 0, error feedback 4.165 V",
  short_gnd: "MV_FB toggles, error feedback 0 V",
};

export function evaluate(state: SimState, variant: KarnexVariant, channels: Channel[], phys?: PhysState | null): SimResult {
  const lim = supplyLimits(variant);
  const v = state.battery;
  // a blown fuse or a destroyed regulator leaves the electronics without supply
  const dead = !!phys && (phys.fuseBlown || phys.failed.reg || phys.failed.mcu);
  const supply: SimResult["supply"] =
    dead || !state.ignition || v <= 0.5 ? "off" : v < lim.low ? "under" : v >= lim.high ? "over" : "ok";
  // Logic keeps running a little outside the window; the drivers do not.
  const powered = supply !== "off" && v >= 6;
  const outputsEnabled = supply === "ok";
  const supplyNote =
    supply === "off" ? (
      phys?.failed.mcu ? "The microcontroller is destroyed"
      : phys?.failed.reg ? "The voltage regulator is destroyed"
      : phys?.fuseBlown ? "Fuse F1 has blown: the board has no supply"
      : v < -0.5 ? (state.protection ? "Battery connected the wrong way round: the reverse-polarity switch blocks it" : "Battery connected the wrong way round")
      : state.ignition ? "No battery voltage" : "Ignition off")
    : supply === "under" ? `Below ${lim.low} V: outputs are switched off, communication continues`
    : supply === "over" ? `At or above ${lim.high} V: outputs are switched off`
    : "Supply in range";

  const out: Record<string, ChannelResult> = {};
  const faults: SimResult["faults"] = [];

  for (const c of channels) {
    const fault = state.fault[c.key] ?? "none";
    const r: ChannelResult = {
      key: c.key, kind: c.kind, label: c.label, state: powered ? "idle" : "off", flow: 0,
      reading: "", diag: null, latent: false, overcurrent: false, feedback: null,
    };

    if (OUT.includes(c.kind)) {
      const cmd = state.output[c.key] ?? 0;
      const on = outputsEnabled && cmd !== 0;
      const lowSide = c.kind === "lsOut";
      // The fault that overloads the switch while it conducts...
      const overload: Fault = lowSide ? "short_bat" : "short_gnd";
      // ...and the one that keeps the load energised whatever the switch does.
      const bypass: Fault = lowSide ? "short_gnd" : "short_bat";
      const mv = variant.id === "abs" && /^MV_/.test(c.boardSignals[0] ?? "");

      r.reading = !powered ? "Off"
        : c.kind === "pwmOut" ? `${on ? cmd : 0} % duty`
        : c.kind === "hbridge" ? (on ? (cmd > 0 ? "Forward" : "Reverse") : "Stopped")
        : on ? "On" : "Off";

      if (!powered) { /* nothing happens */ }
      else if (fault === overload) {
        if (on) {
          r.state = "fault"; r.overcurrent = true;
          r.diag = `${FAULT_LABEL[fault]}: over-current, driver switched off`;
          r.reading = "Shut down";
          if (mv) r.feedback = ABS_MV_FEEDBACK.short_gnd;
        } else r.latent = true;                       // only visible while driving
      } else if (fault === bypass) {
        if (c.kind === "hbridge") {
          if (on) { r.state = "fault"; r.overcurrent = true; r.diag = `${FAULT_LABEL[fault]}: over-current, driver switched off`; r.reading = "Shut down"; }
          else { r.state = "fault"; r.diag = `${FAULT_LABEL[fault]} detected with the bridge off`; }
        } else {
          // the load is powered from outside; the ECU sees the wrong level when OFF
          r.flow = 0;
          if (on) r.latent = true;
          else { r.state = "fault"; r.diag = `${FAULT_LABEL[fault]} detected with the output off`; r.reading = "Off, load still powered"; }
          if (mv && !on) r.feedback = ABS_MV_FEEDBACK.short_bat;
        }
      } else if (fault === "open") {
        if (on && c.kind !== "hbridge" && !mv) r.latent = true;      // no load current, seen at the next OFF check
        else { r.state = "fault"; r.diag = on ? "Open circuit: no load current" : "Open circuit detected with the output off"; }
        if (mv) { r.state = "fault"; r.latent = false; r.diag = "Open circuit: valve coil or cable disconnected"; r.feedback = ABS_MV_FEEDBACK.open; }
      } else if (on) {
        r.state = "active";
        r.flow = lowSide ? -1 : 1;
        if (mv) r.feedback = ABS_MV_FEEDBACK.normal;
      }
    } else if (c.kind === "di") {
      const level = fault === "short_gnd" ? 0 : fault === "short_bat" ? 1 : fault === "open" ? 0 : (state.input[c.key] ?? 0);
      if (powered) {
        r.state = level ? "active" : "idle";
        r.flow = level ? -1 : 0;
        r.reading = level ? "High" : "Low";
        // a switch input cannot tell a stuck line from a real level
        r.latent = fault !== "none";
      }
    } else if (c.kind === "ai") {
      const volts = state.input[c.key] ?? 0;
      if (powered) {
        r.state = "active"; r.flow = -1;
        if (fault === "short_gnd") { r.state = "fault"; r.reading = "0.00 V"; r.diag = "Signal at the lower limit: short to ground or open circuit"; }
        else if (fault === "short_bat") { r.state = "fault"; r.reading = "at the ADC limit"; r.diag = "Signal above range: short to battery"; }
        else if (fault === "open") { r.state = "fault"; r.reading = "no signal"; r.diag = "Signal out of range: open circuit"; }
        else r.reading = `${volts.toFixed(2)} V`;
      }
    } else if (c.kind === "wss") {
      const speed = state.input[c.key] ?? 0;
      if (powered) {
        if (fault !== "none") { r.state = "fault"; r.reading = "no pulses"; r.diag = fault === "open" ? "Wheel-speed sensor open circuit" : `Wheel-speed sensor: ${FAULT_LABEL[fault].toLowerCase()}`; }
        else { r.state = speed > 0 ? "active" : "idle"; r.flow = speed > 0 ? -1 : 0; r.reading = `${speed.toFixed(0)} km/h`; }
      }
    } else if (BUS.includes(c.kind)) {
      const bf = state.bus[c.key] ?? "none";
      if (powered) {
        if (bf === "short") { r.state = "fault"; r.reading = "Bus off"; r.diag = "No communication: bus lines shorted"; }
        else if (bf === "open") { r.state = "fault"; r.reading = "No answer"; r.diag = "No communication: this ECU is cut off from the bus"; }
        else { r.state = "active"; r.flow = 1; r.reading = "Communicating"; }
      }
    }

    if (r.diag) faults.push({ key: c.key, label: c.label, text: r.diag });
    out[c.key] = r;
  }

  return { supply, powered, outputsEnabled, supplyNote, channels: out, faults };
}

/** Half-sine shock pulse a(t), t in ms; 0 outside the pulse. */
export const shockPulse = (accel: number, ms: number, t: number) =>
  t < 0 || t > ms ? 0 : accel * Math.sin((Math.PI * t) / ms);

/* ------------------------------------------------------------------ */
/* What over-voltage and reverse polarity do to the parts              */
/* ------------------------------------------------------------------ */
// The supply input of a 24 V automotive ECU, as such inputs are usually built:
// fuse -> TVS diode -> reverse-polarity switch -> bulk capacitors -> regulator.
// The numbers are typical component values, not Karnex design data (the HSIS
// has no schematic):
//   * TVS for 24 V systems, SM8S36A class: 36 V stand-off, conducts from about
//     40 V, clamps a load dump to 58 V. ISO 16750-2 asks a 24 V unit to live
//     through 36 V (jump start) and through the suppressed load dump of 58 V.
//     A TVS absorbs pulses; held above 40 V from a stiff supply it overheats
//     within seconds, fails short-circuit, and the fuse opens.
//   * reverse-polarity MOSFET rated 60 V: a reversed 24 V battery (ISO test:
//     -28 V) is simply blocked.
//   * aluminium electrolytic capacitors rated 50 V: they vent when held above
//     their rating and, much faster, when reverse-biased.
//   * regulator input rated 60 V; behind it the microcontroller's 5 V rail.
// Temperatures follow a single thermal mass per part: C dT/dt = P - (T - Ta)/R.

export type PartId = "fuse" | "tvs" | "fet" | "cap" | "reg" | "mcu";

export const PROTECTION = {
  tvsStandoff: 36, tvsBreakdown: 40, tvsClamp: 58,
  fetRating: 60, capRating: 50, regMax: 60,
  fuse: 15,                 // A
  sourceR: 0.5,             // ohm: battery, harness and contacts
  ambient: 25,              // deg C
  tvsFail: 320, capVent: 125, regFail: 260, mcuFail: 220,
} as const;

export const PART_NAME: Record<PartId, string> = {
  fuse: "Fuse F1", tvs: "TVS diode D1", fet: "Reverse-polarity switch Q1",
  cap: "Bulk capacitors C1, C2", reg: "Voltage regulator U20", mcu: "Microcontroller U1",
};

export interface PhysEvent {
  id: number;
  t: number;                               // seconds since the experiment started
  at: PartId;
  kind: "spark" | "smoke" | "pop";
  text: string;
}

export interface PhysState {
  t: number;
  temp: Record<"tvs" | "cap" | "reg" | "mcu", number>;
  fuseLoad: number;                        // 0..1, the fuse opens at 1
  current: number;                         // A through the fuse right now
  fuseBlown: boolean;
  failed: Record<"tvs" | "cap" | "reg" | "mcu", boolean>;
  venting: number;                         // seconds of smoke left from the capacitors
  events: PhysEvent[];
  seq: number;
}

export function initialPhys(): PhysState {
  const a = PROTECTION.ambient;
  return {
    t: 0, temp: { tvs: a, cap: a, reg: a, mcu: a }, fuseLoad: 0, current: 0, fuseBlown: false,
    failed: { tvs: false, cap: false, reg: false, mcu: false }, venting: 0, events: [], seq: 0,
  };
}

export const isDamaged = (p: PhysState) => p.fuseBlown || p.failed.tvs || p.failed.cap || p.failed.reg || p.failed.mcu;

/** Advance the parts by dt seconds at the present battery voltage. Pure. */
export function stepPhysics(prev: PhysState, state: SimState, dt: number): PhysState {
  const K = PROTECTION;
  const p: PhysState = {
    ...prev, t: prev.t + dt, temp: { ...prev.temp }, failed: { ...prev.failed }, events: prev.events,
    venting: Math.max(0, prev.venting - dt),
  };
  const say = (at: PartId, kind: PhysEvent["kind"], text: string) => {
    p.seq += 1;
    p.events = [...p.events, { id: p.seq, t: p.t, at, kind, text }].slice(-12);
  };
  const v = state.battery;
  const mag = Math.abs(v);
  const guarded = state.protection;
  const heat = { tvs: 0, cap: 0, reg: 0, mcu: 0 };          // watts into each part
  let amps = 0;

  if (!p.fuseBlown) {
    // --- what flows ---
    if (p.failed.tvs && mag > 0.5) amps = mag / K.sourceR;                       // a shorted TVS is a dead short
    else if (guarded && !p.failed.tvs && mag > K.tvsBreakdown) {
      amps = (mag - K.tvsBreakdown) / K.sourceR;                                 // TVS clamping (either polarity)
      heat.tvs = K.tvsBreakdown * amps;
    }
    if (!guarded) {
      if (v < -0.7) {
        // nothing blocks a reversed battery: the capacitors are reverse-biased
        // and the ICs conduct through their body diodes
        amps += (mag - 0.7) / K.sourceR;
        if (!p.failed.cap) heat.cap = mag * mag * 0.9;
        if (!p.failed.reg) heat.reg = mag * 6;
      } else {
        if (v > K.capRating && !p.failed.cap) heat.cap = (v - K.capRating) * (v - K.capRating) * 3;
        if (v > K.regMax && !p.failed.reg) { heat.reg = (v - K.regMax) * 60 + 40; amps += (v - K.regMax) * 1.5; }
        // a regulator that has failed short puts the battery on the 5 V rail
        if (p.failed.reg && v > 6 && !p.failed.mcu) { heat.mcu = v * 8; amps += v / 4; }
      }
    }
    // --- fuse: opens on overload following I squared t ---
    const ratio = amps / K.fuse;
    p.fuseLoad = Math.max(0, Math.min(1, p.fuseLoad + (ratio > 1 ? (ratio * ratio - 1) * dt / 2 : -dt / 4)));
    if (p.fuseLoad >= 1) {
      p.fuseBlown = true;
      say("fuse", "spark", `Fuse F1 opened at about ${Math.round(amps)} A`);
      amps = 0;
      heat.tvs = heat.cap = heat.reg = heat.mcu = 0;
    }
  }
  p.current = p.fuseBlown ? 0 : amps;

  // --- temperatures ---
  const therm = { tvs: [25, 1.2], cap: [18, 9], reg: [40, 0.8], mcu: [30, 1.5] } as const;   // K/W, J/K
  for (const k of ["tvs", "cap", "reg", "mcu"] as const) {
    const [r, c] = therm[k];
    p.temp[k] = Math.min(900, p.temp[k] + ((heat[k] - (p.temp[k] - K.ambient) / r) / c) * dt);
  }

  // --- what breaks ---
  if (!p.failed.tvs && p.temp.tvs >= K.tvsFail) {
    p.failed.tvs = true;
    say("tvs", "spark", "TVS diode D1 overheated and failed short-circuit");
    say("tvs", "smoke", "");
  }
  if (!p.failed.cap && p.temp.cap >= K.capVent) {
    p.failed.cap = true;
    p.venting = 6;
    say("cap", "pop", v < 0 ? "Capacitors C1, C2 vented: they were reverse-biased" : "Capacitors C1, C2 vented: above their 50 V rating");
  }
  if (!p.failed.reg && p.temp.reg >= K.regFail) {
    p.failed.reg = true;
    say("reg", "spark", "Voltage regulator U20 destroyed");
    say("reg", "smoke", "");
  }
  if (!p.failed.mcu && p.temp.mcu >= K.mcuFail) {
    p.failed.mcu = true;
    say("mcu", "smoke", "Microcontroller U1 destroyed by battery voltage on its 5 V rail");
  }
  return p;
}
