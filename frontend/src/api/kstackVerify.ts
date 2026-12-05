// After K-Stack has been configured: its configuration is read back through the agent and checked,
// value by value, against what the requirement files state (the CAN databases, the LIN description)
// and against what AI Studio sent (pins, peripherals). A value that differs is set to the
// requirement when K-Stack takes it; what cannot be settled is listed for the engineer.
import type { KStackAgent } from "./kstackAgent";

export interface Finding {
  /** error: differs from the requirement and could not be corrected. warning: unclear, to be checked. fixed: corrected to the requirement. */
  severity: "error" | "warning" | "fixed";
  module: string;
  /** The message, signal, channel, pin … it is about. */
  item: string;
  parameter: string;
  expected: string;
  actual: string;
  note: string;
}
export interface Verification { checked: number; findings: Finding[] }

interface ExpSignal { name: string; start: number; size: number; little: boolean; signed: boolean }
interface ExpMessage { id: number; extended: boolean; name: string; dlc: number; tx: boolean; cycleMs: number | null; sendType: string; signals: ExpSignal[] }
interface ExpFrame { name: string; id: number; publisher: string; length: number; tx: boolean }
interface ExpNetwork {
  kind: "can" | "lin"; channel: string; file: string; node: string; fd?: boolean; bitrate: number | null;
  messages?: ExpMessage[]; frames?: ExpFrame[]; notes: string[];
}
interface Node { path: string; shortName: string; type?: string; children?: Node[] }
export interface SentValue { path: string; name: string; value: string; refused?: string }

const hex = (n: number) => `0x${n.toString(16).toUpperCase()}`;
const num = (v: string | undefined): number | null => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = Number(String(v).trim());                      // takes 0x… too
  return Number.isFinite(n) ? n : null;
};
/** A container of this kind: by the type the agent gives (a name or a definition path), else by K-Stack's naming (Kind_Name). */
const is = (n: Node, kind: string): boolean => {
  const t = (n.type ?? "").split("/").pop()!.toLowerCase(), k = kind.toLowerCase(), s = n.shortName.toLowerCase();
  return t ? t === k || (t === "container" && (s === k || s.startsWith(`${k}_`))) : s === k || s.startsWith(`${k}_`);
};
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export async function verifyAgainstRequirements(
  k: KStackAgent, id: string, projectId: string, sent: SentValue[], say?: (note: string, fraction: number) => void,
): Promise<Verification> {
  const findings: Finding[] = [];
  let checked = 0;
  const r = await fetch(`/api/projects/${projectId}/workspace/agent-expect`);
  if (!r.ok) throw new Error(`The requirements could not be read from AI Studio (${r.status}).`);
  const nets = ((await r.json()) as { networks: ExpNetwork[] }).networks ?? [];

  // ---- reading K-Stack ----
  const flat = async (module: string): Promise<Node[] | null> => {
    try {
      const t = await k.get<Node | Node[]>(`/api/projects/${id}/tree?path=${module}&depth=0`);
      const out: Node[] = [];
      const walk = (n: Node) => { out.push(n); (n.children ?? []).forEach(walk); };
      (Array.isArray(t) ? t : [t]).forEach(walk);
      return out;
    } catch { return null; }                                // the project has no such module
  };
  const cache = new Map<string, Promise<Map<string, string>>>();
  const params = (path: string): Promise<Map<string, string>> => {
    let p = cache.get(path);
    if (!p) {
      p = k.get<{ parameters?: { name: string; value?: unknown }[] }>(`/api/projects/${id}/container?path=${encodeURIComponent(path)}`)
        .then((c) => new Map((c.parameters ?? []).map((x) => [x.name, x.value === null || x.value === undefined ? "" : String(x.value)])))
        .catch(() => new Map<string, string>());
      cache.set(path, p);
    }
    return p;
  };
  /** A few containers at a time: quick, without flooding the agent. */
  const each = async <T,>(items: T[], work: (item: T, i: number) => Promise<void>) => {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(6, items.length) }, async () => {
      for (let i = next++; i < items.length; i = next++) await work(items[i], i);
    }));
  };
  /** One value against the requirement: equal, or set to it, or listed. */
  const check = async (module: string, item: string, path: string, name: string, actual: string | undefined, expected: string,
    equal: (a: string) => boolean, note = "") => {
    checked += 1;
    if (actual === undefined) { findings.push({ severity: "warning", module, item, parameter: name, expected, actual: "(no such parameter)", note: note || "K-Stack has no parameter of this name here: check it by hand." }); return; }
    if (equal(actual)) return;
    try {
      const out = await k.put<{ ok?: boolean; message?: string }>(`/api/projects/${id}/parameter`, { path, name, value: expected });
      if (out && out.ok === false) throw new Error(out.message ?? "refused");
      cache.delete(path);
      // read back: only what K-Stack really has now counts as corrected
      const now = (await params(path)).get(name);
      if (now === undefined || !equal(now)) throw new Error(`it still has ${now ?? "no value"}`);
      findings.push({ severity: "fixed", module, item, parameter: name, expected, actual, note: note || "Set to the value of the requirement." });
    } catch (e) {
      findings.push({ severity: "error", module, item, parameter: name, expected, actual,
        note: `K-Stack did not take the requirement's value: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const can = nets.filter((n) => n.kind === "can");
  const lin = nets.filter((n) => n.kind === "lin");
  for (const n of nets) for (const text of n.notes ?? []) findings.push({ severity: "warning", module: n.kind === "can" ? "Can" : "Lin", item: n.file, parameter: "", expected: "", actual: "", note: text });

  // ---- CAN: controllers ----
  if (can.length) {
    say?.("Reading K-Stack's CAN controllers.", 0.05);
    const tree = await flat("Can");
    if (!tree) findings.push({ severity: "error", module: "Can", item: "Can", parameter: "", expected: "CAN driver", actual: "none", note: "The project has CAN networks but K-Stack has no Can module." });
    const ctrls = (tree ?? []).filter((x) => is(x, "CanController"));
    for (const [i, net] of can.entries()) {
      const c = ctrls.find((x) => new RegExp(`(^|_)${net.channel}($|_)`, "i").test(x.shortName)) ?? (ctrls.length === can.length ? ctrls[i] : undefined);
      if (!c) { findings.push({ severity: "error", module: "Can", item: net.channel, parameter: "", expected: `a controller for ${net.file}`, actual: "none", note: "K-Stack has no CAN controller that can be told to be this channel." }); continue; }
      const p = await params(c.path);
      await check("Can", `${net.channel} (${c.shortName})`, c.path, "FDBaudRateSupported", p.get("FDBaudRateSupported"), net.fd ? "true" : "false",
        (a) => same(a, net.fd ? "true" : "false"), net.fd ? "" : "The databases and the set-up are classic CAN: CAN FD switched off.");
      if (net.bitrate) {
        const kbps = net.bitrate / 1000;
        for (const b of (tree ?? []).filter((x) => is(x, "CanControllerBaudrateConfig") && x.path.startsWith(`${c.path}/`))) {
          const bp = await params(b.path);
          // K-Stack keeps the rate in kbit/s; a rate in bit/s is the same statement
          await check("Can", `${net.channel} (${b.shortName})`, b.path, "CanControllerBaudRate", bp.get("CanControllerBaudRate"), String(kbps),
            (a) => num(a) === kbps || num(a) === net.bitrate);
        }
      }
    }

    // ---- CAN: the messages this ECU sends and receives ----
    say?.("Reading every CAN message K-Stack has for this ECU.", 0.15);
    const ifTree = (await flat("CanIf")) ?? [];
    const pdus = ifTree.filter((x) => (is(x, "CanIfRxPduCfg") || is(x, "CanIfTxPduCfg")));
    const got: { node: Node; tx: boolean; id: number | null; p: Map<string, string> }[] = [];
    await each(pdus, async (n) => {
      const tx = is(n, "CanIfTxPduCfg");
      const p = await params(n.path);
      got.push({ node: n, tx, id: num(p.get(tx ? "CanIfTxPduCanId" : "CanIfRxPduCanId")), p });
    });
    const used = new Set<string>();
    const wantIds = new Set<string>();
    for (const net of can) for (const m of net.messages ?? []) {
      wantIds.add(`${m.tx}:${m.id}`);
      const hits = got.filter((g) => g.tx === m.tx && g.id === m.id);
      const hit = hits.find((g) => !used.has(g.node.path) && g.node.shortName.toLowerCase().includes(m.name.toLowerCase())) ?? hits.find((g) => !used.has(g.node.path)) ?? hits[0];
      const item = `${net.channel} ${m.name} (${hex(m.id)})`;
      checked += 1;
      if (!hit) {
        findings.push({ severity: "error", module: "CanIf", item, parameter: m.tx ? "transmit PDU" : "receive PDU", expected: `${m.tx ? "sent" : "received"} by ${net.node}, ${m.dlc} bytes`, actual: "not configured",
          note: `${net.file} has this message for ${net.node}, but K-Stack has no ${m.tx ? "transmit" : "receive"} PDU with this identifier.` });
        continue;
      }
      used.add(hit.node.path);
      const len = m.tx ? "CanIfTxPduDataLength" : (hit.p.has("CanIfRxPduDataLength") ? "CanIfRxPduDataLength" : "CanIfRxPduDlc");
      await check("CanIf", item, hit.node.path, len, hit.p.get(len), String(m.dlc), (a) => num(a) === m.dlc);
      const type = m.tx ? "CanIfTxPduCanIdType" : "CanIfRxPduCanIdType";
      const have = hit.p.get(type);
      if (have !== undefined) {
        checked += 1;
        if (/EXT/i.test(have) !== m.extended) findings.push({ severity: "error", module: "CanIf", item, parameter: type, expected: m.extended ? "extended (29-bit)" : "standard (11-bit)", actual: have,
          note: "The identifier type differs from the database. Correct it in K-Stack." });
      }
    }
    for (const g of got) if (g.id !== null && !wantIds.has(`${g.tx}:${g.id}`))
      findings.push({ severity: "warning", module: "CanIf", item: `${g.node.shortName} (${hex(g.id)})`, parameter: g.tx ? "transmit PDU" : "receive PDU", expected: "not in the databases for this ECU", actual: "configured",
        note: "K-Stack has this PDU, and no CAN database of the project gives this identifier to this ECU in this direction (diagnostic and network-management PDUs K-Stack adds itself can be such)." });

    // ---- CAN: the signals and the cycle times ----
    say?.("Reading every signal and cycle time K-Stack has.", 0.4);
    const com = (await flat("Com")) ?? [];
    const sigs = com.filter((x) => is(x, "ComSignal"));
    const ipdus = com.filter((x) => is(x, "ComIPdu"));
    const modes = com.filter((x) => is(x, "ComTxModeTrue"));
    const jobs: { net: ExpNetwork; m: ExpMessage; s: ExpSignal }[] = [];
    for (const net of can) for (const m of net.messages ?? []) for (const s of m.signals) jobs.push({ net, m, s });
    let done = 0;
    await each(jobs, async ({ net, m, s }) => {
      if (++done % 25 === 0) say?.(`Checking signal ${done} of ${jobs.length} (${net.channel} ${m.name}).`, 0.4 + 0.4 * (done / jobs.length));
      const item = `${net.channel} ${m.name}.${s.name}`;
      const exact = `comsignal_${net.channel}_${m.name}_${s.name}_${hex(m.id)}`.toLowerCase();
      const tail = `_${m.name}_${s.name}_`.toLowerCase();
      const n = sigs.find((x) => x.shortName.toLowerCase() === exact)
        ?? sigs.find((x) => x.shortName.toLowerCase().includes(tail) && x.shortName.toLowerCase().includes(net.channel.toLowerCase()))
        ?? sigs.find((x) => x.shortName.toLowerCase().includes(tail));
      if (!n) {
        checked += 1;
        findings.push({ severity: "error", module: "Com", item, parameter: "signal", expected: `bit ${s.start}, ${s.size} bit`, actual: "not configured",
          note: `${net.file} has this signal for ${net.node}, but K-Stack has no Com signal for it.` });
        return;
      }
      const p = await params(n.path);
      await check("Com", item, n.path, "ComBitSize", p.get("ComBitSize"), String(s.size), (a) => num(a) === s.size);
      await check("Com", item, n.path, "ComSignalEndianness", p.get("ComSignalEndianness"), s.little ? "LITTLE_ENDIAN" : "BIG_ENDIAN", (a) => /LITTLE/i.test(a) === s.little);
      if (s.little) await check("Com", item, n.path, "ComBitPosition", p.get("ComBitPosition"), String(s.start), (a) => num(a) === s.start);
      const type = p.get("ComSignalType") ?? "";
      if (/^[su]int\d+$/i.test(type)) {
        checked += 1;
        if (/^s/i.test(type) !== s.signed) findings.push({ severity: "warning", module: "Com", item, parameter: "ComSignalType", expected: s.signed ? "signed" : "unsigned", actual: type,
          note: "The sign of the signal differs from the database. Check the type in K-Stack." });
      }
    });
    for (const net of can) for (const m of (net.messages ?? []).filter((x) => x.tx)) {
      const item = `${net.channel} ${m.name} (${hex(m.id)})`;
      const cyclic = !m.sendType || /cyclic/i.test(m.sendType);
      if (cyclic && !m.cycleMs) {
        if (m.sendType) findings.push({ severity: "warning", module: "Com", item, parameter: "cycle time", expected: "", actual: "", note: `${net.file} calls this message ${m.sendType} but gives no cycle time: the requirement is not clear.` });
        continue;
      }
      if (!cyclic || !m.cycleMs) continue;
      const ipdu = ipdus.find((x) => x.shortName.toLowerCase().includes(`_${m.name}_`.toLowerCase()) && x.shortName.toLowerCase().includes(net.channel.toLowerCase()))
        ?? ipdus.find((x) => x.shortName.toLowerCase().endsWith(`_${m.name}_${hex(m.id)}`.toLowerCase()));
      const mode = ipdu && modes.find((x) => x.path.startsWith(`${ipdu.path}/`));
      if (!mode) { checked += 1; findings.push({ severity: "warning", module: "Com", item, parameter: "ComTxModeTimePeriod", expected: `${m.cycleMs} ms`, actual: "(no transmission mode found)", note: "The cycle time of this message could not be read from K-Stack: check it by hand." }); continue; }
      const mp = await params(mode.path);
      const sec = m.cycleMs / 1000;
      await check("Com", item, mode.path, "ComTxModeTimePeriod", mp.get("ComTxModeTimePeriod"), String(sec), (a) => { const v = num(a); return v !== null && Math.abs(v - sec) < 1e-9; });
    }
  }

  // ---- LIN ----
  if (lin.length) {
    say?.("Reading K-Stack's LIN channels and frames.", 0.85);
    const tree = await flat("Lin");
    const chans = (tree ?? []).filter((x) => is(x, "LinChannel"));
    const frames = ((await flat("LinIf")) ?? []).filter((x) => is(x, "LinIfFrame"));
    for (const [i, net] of lin.entries()) {
      const c = chans.find((x) => new RegExp(`(^|_)${net.channel}($|_)`, "i").test(x.shortName)) ?? (chans.length === lin.length ? chans[i] : undefined);
      if (!c) findings.push({ severity: "error", module: "Lin", item: net.channel, parameter: "", expected: `a channel for ${net.file}`, actual: "none", note: "K-Stack has no LIN channel that can be told to be this one." });
      else if (net.bitrate) await check("Lin", `${net.channel} (${c.shortName})`, c.path, "LinChannelBaudRate", (await params(c.path)).get("LinChannelBaudRate"), String(net.bitrate), (a) => num(a) === net.bitrate);
      for (const f of net.frames ?? []) {
        const item = `${net.channel} ${f.name} (${hex(f.id)})`;
        const n = frames.find((x) => x.shortName.toLowerCase() === `linifframe_${f.name}`.toLowerCase()) ?? frames.find((x) => x.shortName.toLowerCase().endsWith(`_${f.name}`.toLowerCase()));
        if (!n) { checked += 1; findings.push({ severity: "error", module: "LinIf", item, parameter: "frame", expected: `${f.length} bytes, published by ${f.publisher}`, actual: "not configured", note: `${net.file} has this frame, but K-Stack has no LinIf frame for it.` }); continue; }
        const p = await params(n.path);
        await check("LinIf", item, n.path, "LinIfFrameId", p.get("LinIfFrameId"), hex(f.id), (a) => num(a) === f.id);
        await check("LinIf", item, n.path, "LinIfFrameDl", p.get("LinIfFrameDl"), String(f.length), (a) => num(a) === f.length);
      }
    }
  }

  // ---- what AI Studio sent (pins, peripheral settings): is it what K-Stack has now? ----
  say?.("Reading back the pin and peripheral settings.", 0.9);
  for (const s of sent.filter((x) => x.refused))
    findings.push({ severity: "error", module: s.path.split("/")[0], item: s.path.split("/").slice(1).join("/") || s.path, parameter: s.name, expected: s.value, actual: "not set", note: `K-Stack refused it: ${s.refused}` });
  const kept = sent.filter((x) => !x.refused);
  await each([...new Set(kept.map((x) => x.path))], async (path) => {
    const p = await params(path);
    for (const s of kept.filter((x) => x.path === path)) {
      checked += 1;
      const now = p.get(s.name);
      if (now !== undefined && !same(now, s.value) && !(num(now) !== null && num(now) === num(s.value)))
        findings.push({ severity: "warning", module: path.split("/")[0], item: path.split("/").slice(1).join("/") || path, parameter: s.name, expected: s.value, actual: now,
          note: "K-Stack took the value AI Studio sent and has another one now (K-Stack's own rules follow a value with others). Check which is right." });
    }
  });
  const order = { error: 0, warning: 1, fixed: 2 } as const;
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.module.localeCompare(b.module) || a.item.localeCompare(b.item));
  return { checked, findings };
}

/** The list as a file for Excel. */
export function findingsCsv(findings: Finding[]): string {
  const q = (v: string) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return ["Severity,Module,Item,Parameter,Requirement,K-Stack,Note", ...findings.map((f) => [f.severity, f.module, f.item, f.parameter, f.expected, f.actual, f.note].map(q).join(","))].join("\r\n");
}
