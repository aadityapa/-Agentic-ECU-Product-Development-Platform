import type { AppSignal, Application } from "../../api/workspaceClient";

// What a reviewer's edit of a function changes, what it touches elsewhere, and what looks wrong in it.
// Nothing is saved before the reviewer has seen this and confirmed.

export interface EditReview {
  /** what was changed, one line each (these lines go into the change record of the updated document) */
  changes: string[];
  /** what the change does to the rest of the system */
  impact: string[];
  /** looks wrong, but may be saved after confirming */
  warnings: string[];
  /** must be corrected before saving */
  blocking: string[];
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
export const BUS_TEXT: Record<string, string> = { hw: "Hardwired", can: "CAN", lin: "LIN", internal: "Internal", net: "Network" };
const bus = (s: AppSignal) => BUS_TEXT[s.via ?? "hw"] ?? "Hardwired";
const what = (s: AppSignal) => (s.info ?? "").split(" | ")[0];

/** The details a document gives a signal besides its description: "Start bit: 8", "Data type: uint8" … */
export interface Fact { key: string; value: string }
export const DETAIL_NAMES = ["Data type", "Start bit", "Length (bits)", "Byte order", "Range", "Resolution", "Unit", "Cycle time", "Initial value", "Message / ID", "Pin"];
export function factsOf(info: string | undefined): { text: string; facts: Fact[] } {
  const parts = (info ?? "").split(" | ").map((p) => p.trim()).filter(Boolean);
  const facts: Fact[] = [];
  let text = "";
  parts.forEach((p, i) => {
    const m = /^([^:]{1,40}):\s*(.*)$/.exec(p);
    if (m && !(i === 0 && !/^[A-Z][\w /().-]{1,38}$/.test(m[1]))) facts.push({ key: m[1].trim(), value: m[2].trim() });
    else if (!text) text = p;
    else facts.push({ key: "Note", value: p });
  });
  return { text, facts };
}
export const infoOf = (text: string, facts: Fact[]) => [text.trim(), ...facts.filter((f) => f.key.trim() || f.value.trim()).map((f) => `${f.key.trim() || "Note"}: ${f.value.trim()}`)].filter(Boolean).join(" | ");
const num = (v: string) => (/^\s*-?(0x[0-9a-f]+|\d+(\.\d+)?)\s*[a-z%°/]*\s*$/i.test(v) ? Number.parseFloat(v.trim().startsWith("0x") ? String(Number.parseInt(v, 16)) : v) : NaN);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** `uid` ties a row of the draft to the signal it started as, so a rename is seen as a rename. */
export type Draft = AppSignal & { uid?: string };

export function reviewEdit(before: Application, after: Application, others: Application[], network: Set<string>): EditReview {
  const r: EditReview = { changes: [], impact: [], warnings: [], blocking: [] };
  const rest = others.filter((a) => a.id !== before.id);
  const users = (name: string, side: "inputs" | "outputs") => rest.filter((a) => a[side].some((s) => key(s.name) === key(name))).map((a) => a.name);
  let wired = 0;
  const twice = new Set<string>();

  for (const side of ["inputs", "outputs"] as const) {
    const word = side === "inputs" ? "Input" : "Output";
    const was = before[side], now = after[side] as Draft[];
    const kept = new Set<string>();
    for (const s of now) {
      const old = was.find((o) => o.name === (s.uid ?? s.name));
      if (!s.name.trim()) { r.blocking.push(`An ${word.toLowerCase()} has no name.`); continue; }
      if (now.filter((x) => key(x.name) === key(s.name)).length > 1 && !twice.has(side + key(s.name))) {
        twice.add(side + key(s.name));
        r.blocking.push(`"${s.name}" is listed twice as an ${word.toLowerCase()} of this function.`);
      }
      if (!old) {
        r.changes.push(`${word} ${s.name} added (${bus(s)}).`);
        if ((s.via ?? "hw") === "hw") wired += 1;
      } else {
        kept.add(old.name);
        if (old.name !== s.name) {
          r.changes.push(`${word} ${old.name} renamed to ${s.name}.`);
          const also = [...users(old.name, "inputs"), ...users(old.name, "outputs")];
          if (also.length) r.impact.push(`${old.name} is also used by ${[...new Set(also)].join(", ")}: it keeps its old name there, so the two no longer connect. Rename it there too if it is the same signal.`);
        }
        if ((old.via ?? "hw") !== (s.via ?? "hw")) {
          r.changes.push(`${word} ${s.name}: type changed from ${bus(old)} to ${bus(s)}.`);
          if ((old.via ?? "hw") === "hw") wired -= 1;
          if ((s.via ?? "hw") === "hw") wired += 1;
        }
        if (what(old) !== what(s)) r.changes.push(`${word} ${s.name}: description changed.`);
        // the details: bit position, length, data type, range …
        const was2 = factsOf(old.info).facts, now2 = factsOf(s.info).facts;
        for (const f of now2) {
          const o = was2.find((x) => key(x.key) === key(f.key));
          if (!o) r.changes.push(`${word} ${s.name}: ${f.key} set to ${f.value || "(empty)"}.`);
          else if (o.value !== f.value) r.changes.push(`${word} ${s.name}: ${f.key} changed from ${o.value || "(empty)"} to ${f.value || "(empty)"}.`);
        }
        for (const o of was2) if (!now2.some((x) => key(x.key) === key(o.key))) r.changes.push(`${word} ${s.name}: ${o.key} removed.`);
      }
      {
        const facts = factsOf(s.info).facts;
        const get = (re: RegExp) => facts.find((f) => re.test(f.key));
        const start = get(/start\s*bit/i), len = get(/^(length|size|bit\s*length)/i), range = get(/^range/i);
        const touched = !old || old.info !== s.info;
        if (touched && start && Number.isNaN(num(start.value))) r.warnings.push(`${s.name}: the start bit "${start.value}" is not a number.`);
        if (touched && len && (Number.isNaN(num(len.value)) || num(len.value) < 1 || num(len.value) > 64)) r.warnings.push(`${s.name}: the length "${len.value}" should be 1 to 64 bits.`);
        if (touched && start && len && !Number.isNaN(num(start.value)) && !Number.isNaN(num(len.value)) && num(start.value) + num(len.value) > 64)
          r.warnings.push(`${s.name}: start bit ${start.value} with length ${len.value} does not fit in an 8-byte message (only a CAN FD message is longer).`);
        const m = range && /(-?[\d.]+)\s*(?:\.\.|to|–|-)\s*(-?[\d.]+)/.exec(range.value);
        if (touched && m && Number(m[1]) > Number(m[2])) r.warnings.push(`${s.name}: the range ${range!.value} has its minimum above its maximum.`);
        if (touched && (len || start) && rest.some((a) => [...a.inputs, ...a.outputs].some((x) => key(x.name) === key(s.name))) && old && old.info !== s.info && !r.impact.some((i) => i.startsWith(`${s.name} is also`)))
          r.impact.push(`${s.name} is also used by ${[...new Set([...users(s.name, "inputs"), ...users(s.name, "outputs")])].join(", ")}: the same signal keeps its old details there.`);
      }
      const via = s.via ?? "hw";
      const changed = !old || old.name !== s.name || (old.via ?? "hw") !== via;
      if (changed && (via === "can" || via === "lin") && network.size > 0 && !network.has(key(s.name)))
        r.warnings.push(`${s.name} is set to ${bus(s)}, but no signal of that name is in your network databases or signal matrix.`);
      if (changed && via === "internal" && side === "inputs" && !users(s.name, "outputs").length && !after.outputs.some((o) => key(o.name) === key(s.name)))
        r.warnings.push(`${s.name} is an internal input, but no ticked function provides it.`);
      if (changed && side === "outputs" && users(s.name, "outputs").length)
        r.warnings.push(`${s.name} is already provided by ${users(s.name, "outputs").join(", ")}: two functions would write the same signal.`);
    }
    for (const o of was) {
      if (kept.has(o.name)) continue;
      r.changes.push(`${word} ${o.name} removed.`);
      if ((o.via ?? "hw") === "hw") wired -= 1;
      if (side === "outputs") {
        const readers = users(o.name, "inputs");
        if (readers.length) r.impact.push(`${o.name} is read by ${readers.join(", ")}: after this change no function provides it.`);
      }
    }
  }
  if (wired) r.impact.push(`${plural(Math.abs(wired), "hardwired signal")} ${wired > 0 ? "more" : "fewer"} for this function: check the counts on the Inputs and outputs step, because the board is chosen from them.`);

  // requirements and preconditions the reviewer wrote
  const xWas = before.extra ?? [], xNow = (after.extra ?? []).map((x) => x.trim()).filter(Boolean);
  for (const x of xNow) if (!xWas.includes(x)) r.changes.push(`Requirement added: ${x}`);
  for (const x of xWas) if (!xNow.includes(x)) r.changes.push(`Requirement removed: ${x}`);

  // the state machine
  const states = after.states ?? [], was = before.states ?? [];
  const names = new Set(states.map((s) => key(s.name)));
  if (JSON.stringify(states) !== JSON.stringify(was)) {
    for (const s of states) if (!s.name.trim()) r.blocking.push("A state has no name.");
    const gone = was.filter((s) => !names.has(key(s.name))).map((s) => s.name);
    const added = states.filter((s) => s.name.trim() && !was.some((o) => key(o.name) === key(s.name))).map((s) => s.name);
    if (added.length) r.changes.push(`State${added.length === 1 ? "" : "s"} added or renamed: ${added.join(", ")}.`);
    if (gone.length) r.changes.push(`State${gone.length === 1 ? "" : "s"} removed or renamed: ${gone.join(", ")}.`);
    if (!added.length && !gone.length) r.changes.push("State descriptions changed.");
  }
  const tr = after.transitions ?? [], trWas = before.transitions ?? [];
  if (JSON.stringify(tr) !== JSON.stringify(trWas)) {
    const label = (t: { id: string; source: string; target: string }) => t.id || `${t.source} → ${t.target}`;
    tr.forEach((t, i) => {
      const old = trWas[i];
      if (!old) r.changes.push(`Transition ${label(t)} added (${t.source} → ${t.target}).`);
      else if (JSON.stringify(old) !== JSON.stringify(t)) r.changes.push(`Transition ${label(t)} changed.`);
    });
    if (tr.length < trWas.length) r.changes.push(`${plural(trWas.length - tr.length, "transition")} removed.`);
  }
  const any = (cell: string) => /^(any|all|\*)/i.test(cell.trim());
  for (const t of tr) {
    for (const [end, cell] of [["from", t.source], ["to", t.target]] as const) {
      if (!cell.trim()) { r.blocking.push(`Transition ${t.id || "(no ID)"} has no "${end}" state.`); continue; }
      const parts = any(cell) ? [] : cell.split(/\s*(?:\/|,|\bor\b)\s*/i);
      const unknown = parts.filter((p) => p.trim() && !names.has(key(p)));
      if (unknown.length && states.length) r.warnings.push(`Transition ${t.id || `${t.source} → ${t.target}`} goes ${end} "${unknown.join(", ")}", which is not one of the states.`);
    }
  }
  for (const s of was) {
    if (names.has(key(s.name))) continue;
    const left = tr.filter((t) => key(t.source) === key(s.name) || key(t.target) === key(s.name)).length;
    if (left) r.impact.push(`${plural(left, "transition")} still use${left === 1 ? "s" : ""} the state ${s.name}.`);
  }
  r.blocking = [...new Set(r.blocking)];
  r.warnings = [...new Set(r.warnings)];
  if (r.changes.length && !r.impact.length) r.impact.push("No other function and no hardware count is affected.");
  return r;
}

/** One function as the reviewer left it, with where each signal started. */
export interface FunctionEdit {
  app: Application;
  /** the function as the analysis gave it */
  base: Application;
  /** current signal name -> its name in `base` ("in:" / "out:" prefixed); absent = added by the reviewer */
  origin: Record<string, string>;
  /** every confirmed change, in order */
  log: string[];
}

/** Fold one more confirmed edit into the record of the function. */
export function applyEdit(prev: FunctionEdit | undefined, base: Application, after: Application, drafts: { inputs: Draft[]; outputs: Draft[] }, changes: string[]): FunctionEdit {
  const origin: Record<string, string> = {};
  for (const [side, pre] of [["inputs", "in:"], ["outputs", "out:"]] as const) {
    for (const d of drafts[side]) {
      if (!d.uid) continue;                                   // a new row
      const from = prev ? prev.origin[pre + d.uid] : (base[side].some((o) => o.name === d.uid) ? d.uid : undefined);
      if (from) origin[pre + d.name] = from;
    }
  }
  return { app: after, base: prev?.base ?? base, origin, log: [...(prev?.log ?? []), ...changes] };
}

/** The signals after the edits with where each comes from, and those that were removed: for the updated documents. */
export function sourcesOf(e: FunctionEdit): { inputs: { s: AppSignal; source: string }[]; outputs: { s: AppSignal; source: string }[]; removed: AppSignal[] } {
  const side = (k: "inputs" | "outputs", pre: string) => e.app[k].map((s) => {
    const old = e.base[k].find((o) => o.name === e.origin[pre + s.name]);
    const same = old && old.name === s.name && (old.via ?? "hw") === (s.via ?? "hw") && (old.info ?? "") === (s.info ?? "");
    return { s, source: !old ? "reviewer" : same ? (old.origin === "ai" ? "ai" : "document") : "changed" };
  });
  const removed = ([["inputs", "in:"], ["outputs", "out:"]] as const).flatMap(([k, pre]) =>
    e.base[k].filter((o) => !e.app[k].some((s) => e.origin[pre + s.name] === o.name)));
  return { inputs: side("inputs", "in:"), outputs: side("outputs", "out:"), removed };
}
