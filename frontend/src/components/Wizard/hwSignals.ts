// The hardware signals of the requirement documents, finalized: the same wire named in two or
// more places (a sheet, a feature list, the text) is merged into one signal with one name.
// Pure functions: the wizard keeps the merges, the pin step works on the merged list.

import type { RequirementSignal } from "../../api/ecuSelectClient";
import { KIND, type Kind } from "./wizardModel";

/** One wire named more than once: `members` are signal ids, `keep` is the one that stays. */
export interface SignalMerge { keep: string; name: string; members: string[] }

/** Kinds that take a hardware pin of their own (network wires are set on the Networks step). */
export const HW_KINDS: Kind[] = ["di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut"];
const INPUTS: Kind[] = ["di", "ai", "wss"];

/** "in", "out", or "" when the signal is not recognised. */
export function directionOf(s: RequirementSignal): "in" | "out" | "" {
  if (INPUTS.includes(s.kind as Kind)) return "in";
  if (HW_KINDS.includes(s.kind as Kind)) return "out";
  const d = (s.direction ?? "").toLowerCase();
  return /^(in|input|rx)/.test(d) ? "in" : /^(out|output|tx)/.test(d) ? "out" : "";
}

/** Signals that are hardware wires: not CAN, LIN or other network signals. */
export const isHardware = (s: RequirementSignal): boolean =>
  HW_KINDS.includes(s.kind as Kind) || (s.kind === "other" && directionOf(s) !== "");

// words that say nothing about which wire it is, and words that mean the same
const FILLER = new Set(["HW", "IN", "INPUT", "OUT", "OUTPUT", "SIG", "SIGNAL", "KEY", "VOLT", "VOLTAGE", "SENSOR", "SENS", "STATUS", "STS", "CMD", "DO", "DI", "AI", "AO", "PIN"]);
const SAME: Record<string, string> = {
  BRAKE: "BRK", STOP: "BRK", SWITCH: "SW", FRONT: "F", REAR: "RR", LIGHT: "LAMP", LT: "LAMP", LMP: "LAMP",
  NTC: "TEMP", TEMPERATURE: "TEMP", TMP: "TEMP", IGNITION: "IGN", BATTERY: "BAT", BATT: "BAT",
};

/** The words of a signal name, normalised: HW_BrkSwF and BRK_SW_F_IN give the same set. */
export function nameTokens(name: string): string[] {
  const text = name.replace(/KL\s*15/gi, " IGN ").replace(/KL\s*30/gi, " BAT ");
  const parts = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((w) => w.toUpperCase())
    .filter(Boolean)
    .map((w) => SAME[w] ?? w)
    .filter((w) => !FILLER.has(w));
  return [...new Set(parts)];
}

/** Probably the same wire: same direction, the same numbers, and most words shared. */
export function looksSame(a: RequirementSignal, b: RequirementSignal): boolean {
  if (a.id === b.id || directionOf(a) !== directionOf(b) || !directionOf(a)) return false;
  const ta = nameTokens(a.name), tb = nameTokens(b.name);
  const digits = (t: string[]) => t.filter((w) => /^\d+$/.test(w)).sort().join(",");
  if (digits(ta) !== digits(tb)) return false;
  const shared = ta.filter((w) => tb.includes(w));
  if (!shared.some((w) => !/^\d+$/.test(w))) return false;
  const all = new Set([...ta, ...tb]).size;
  return shared.length / all >= 0.6;
}

/** For each signal, the others that look like the same wire. */
export function suggestDuplicates(signals: RequirementSignal[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const a of signals)
    for (const b of signals)
      if (looksSame(a, b)) (out[a.id] = out[a.id] ?? []).push(b.id);
  return out;
}

/**
 * Numbered pairs of the same kind (HW_APS1_Volt, HW_APS2_Volt): usually redundant sensors or
 * channels, two wires. For each signal, the others it pairs with.
 */
export function redundantPairs(signals: RequirementSignal[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const words = (t: string[]) => t.filter((w) => !/^\d+$/.test(w)).sort().join(",");
  const digits = (t: string[]) => t.filter((w) => /^\d+$/.test(w)).sort().join(",");
  for (const a of signals) {
    const ta = nameTokens(a.name);
    if (!digits(ta) || !words(ta)) continue;
    for (const b of signals) {
      if (a.id === b.id || a.kind !== b.kind || directionOf(a) !== directionOf(b)) continue;
      const tb = nameTokens(b.name);
      if (words(ta) === words(tb) && digits(tb) && digits(ta) !== digits(tb)) (out[a.id] = out[a.id] ?? []).push(b.id);
    }
  }
  return out;
}

/** The groups the engineer marked: every set of signals linked to each other, two or more. */
export function groupsOf(links: Record<string, string[]>, known: Set<string>): string[][] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) { parent.set(x, x); return x; }
    const r = find(p);
    parent.set(x, r);
    return r;
  };
  for (const [a, list] of Object.entries(links))
    for (const b of list) if (known.has(a) && known.has(b)) parent.set(find(a), find(b));
  const sets = new Map<string, string[]>();
  for (const id of parent.keys()) {
    const r = find(id);
    sets.set(r, [...(sets.get(r) ?? []), id]);
  }
  return [...sets.values()].filter((g) => g.length > 1);
}

/** Groups marked as one wire but not merged yet (they block going on: a duplicate would stay). */
export function pendingGroups(signals: RequirementSignal[], merges: SignalMerge[], links: Record<string, string[]>): string[][] {
  const gone = new Set(merges.flatMap((m) => m.members));
  return groupsOf(links, new Set(signals.filter((s) => !gone.has(s.id)).map((s) => s.id)));
}

/** The name a group keeps unless the engineer chooses: the member from a table, else the first. */
export function defaultKeep(members: RequirementSignal[]): RequirementSignal {
  return members.find((m) => m.source === "table") ?? members[0];
}

/**
 * The finalized list: each merge keeps one signal under the common name (it carries what the
 * others said about the wire), the others are gone. `names` are renames typed on the pin step.
 */
export function applyMerges(signals: RequirementSignal[], merges: SignalMerge[], names: Record<string, string> = {}): RequirementSignal[] {
  const byId = new Map(signals.map((s) => [s.id, s]));
  const gone = new Set<string>();
  const kept = new Map<string, SignalMerge>();
  for (const m of merges) {
    if (!byId.has(m.keep)) continue;                  // the documents changed: the merge no longer applies
    kept.set(m.keep, m);
    for (const id of m.members) if (id !== m.keep) gone.add(id);
  }
  return signals.filter((s) => !gone.has(s.id)).map((s) => {
    const m = kept.get(s.id);
    let out = s;
    if (m) {
      const others = m.members.filter((id) => id !== s.id).map((id) => byId.get(id)).filter((x): x is RequirementSignal => !!x);
      out = {
        ...s, name: m.name.trim() || s.name,
        pin: s.pin || others.find((o) => o.pin)?.pin || "",
        mcuPin: s.mcuPin || others.find((o) => o.mcuPin)?.mcuPin || "",
        document: [...new Set([s.document, ...others.map((o) => o.document)].filter(Boolean))].join(", "),
        // what the kept signal's table says first; the others fill what it leaves open
        spec: Object.assign({}, ...others.map((o) => o.spec ?? {}).reverse(), s.spec ?? {}),
      };
    }
    const typed = names[s.id]?.trim();
    return typed ? { ...out, name: typed } : out;
  });
}

export interface KindCount { kind: Kind; label: string; n: number; cap: number; over: number }

/** How many pins of each hardware kind the finalized signals need, against what the board has. */
export function countsOf(signals: RequirementSignal[], resources: Record<string, number> | null): KindCount[] {
  return HW_KINDS.map((kind) => {
    const n = signals.filter((s) => s.kind === kind).length;
    const cap = resources?.[kind] ?? 0;
    return { kind, label: KIND[kind].label, n, cap, over: resources ? Math.max(0, n - cap) : 0 };
  }).filter((c) => c.n > 0 || c.cap > 0);
}
