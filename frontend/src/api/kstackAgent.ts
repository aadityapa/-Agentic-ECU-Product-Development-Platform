// The KStack Local Agent: K-Stack on the PC the engineer sits at, driven from this page.
//
// The agent is a tray program of the K-Stack installation. It listens on this PC only
// (http://127.0.0.1:5085), answers only this site, and is paired once with a 6-digit code the PC
// shows too. It runs K-Stack's own engine without the K-Stack window, with this PC's licence.
// So the same page works from the team server and from a local installation, and K-Stack is
// always the one of the PC in front of the engineer.
import { verifyAgainstRequirements, type SentValue, type Verification } from "./kstackVerify";
import type { DbcFile, ProjectWorkspace } from "./workspaceClient";

const TOKEN = "kstack.agent.token";
const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

export interface AgentHello { product: string; version: string; api: number; paired: boolean; licensed: boolean; license?: { headline?: string; message?: string } }
export interface AgentProject { id: string; name: string; file: string; workspace: string; genFolder: string; part: string; package?: string; modules: string[]; networks: { name: string }[] }
/** A part of the device packs installed in K-Stack on this PC, with the packages K-Stack has data for. */
export interface AgentDevice { vendor: string; family: string; part: string; packages: string[] }
/** The device the engineer chose for the K-Stack project. `noMcal`: the package is not in K-Stack's
 *  device data, so no device is applied and the MCAL is left for the engineer. */
export interface DeviceChoice { vendor?: string; family?: string; part: string; package: string; noMcal?: boolean }
/** Modules that need K-Stack's data of the device and package (pins, clocks, peripherals). */
export const MCAL_HARDWARE = ["Mcu", "Port", "Dio", "Adc", "Pwm", "Icu", "Ocu", "Gpt", "Spi", "I2c", "Uart", "Wdg", "Fls", "Fee", "Eep", "Dma", "Hsm"];

/**
 * The project's own folder on this PC as the place of the K-Stack project. K-Stack's agent makes a
 * new project only in its own projects folder (Documents\KStack Projects); it does open a project
 * file that lies anywhere. So the page puts the new project's file into the project folder and
 * K-Stack opens it there: from then on K-Stack keeps everything in that folder.
 */
export interface KStackPlace {
  /** Full Windows paths, as K-Stack needs them. */
  kpa: string; workspace: string; input: string; config: string; gen: string;
  /** Writes the project file to `kpa` and makes the Input and Config folders. */
  write(kpaText: string): Promise<void>;
  /** K-Stack works there now (true); or it did not work out and the folder is given back (false). */
  settled(ok: boolean): Promise<void>;
}

/** The same folder or file, however Windows spells it. */
export const samePath = (a: string, b: string): boolean => {
  const n = (s: string) => (s ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return !!a && n(a) === n(b);
};

/**
 * A project file K-Stack made in its own folder, for another place: every path into the old
 * folder points into the new one, and the generated code goes to `gen`. The modules' configuration
 * lies in files next to the project file, which the agent does not hand out; so the project starts
 * without them and K-Stack adds them again (with the device applied) once it has opened it.
 */
export function relocateKpa(kpa: unknown, from: string, to: Pick<KStackPlace, "workspace" | "input" | "config" | "gen">): Record<string, unknown> {
  const old = (from ?? "").replace(/[\\/]+$/, "");
  const low = old.toLowerCase();
  const move = (v: unknown): unknown => {
    if (typeof v === "string")
      return low && v.toLowerCase().startsWith(low) && (v.length === old.length || v[old.length] === "\\" || v[old.length] === "/")
        ? to.workspace + v.slice(old.length) : v;
    if (Array.isArray(v)) return v.map(move);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as object).map(([key, x]) => [key, move(x)]));
    return v;
  };
  const out = move(kpa) as Record<string, unknown>;
  const set = (key: string, value: string) => { if (key in out) out[key] = value; };
  set("WorkspacePath", to.workspace); set("InputFolder", to.input); set("ConfigFolder", to.config); set("GenFolder", to.gen);
  if (Array.isArray(out.ModuleRefs)) out.ModuleRefs = [];
  return out;
}

/** The new project K-Stack made in its own folder, put into the project's folder: K-Stack opens it there and adds its modules. */
async function moveInto(k: KStackAgent, made: AgentProject, place: KStackPlace, say: (note: string, fraction: number) => void): Promise<AgentProject> {
  say("Reading the new project's file from K-Stack.", 0.45);
  let file = await k.get<unknown>(`/api/projects/${made.id}/download`);
  if (file instanceof Blob) { try { file = JSON.parse((await file.text()).replace(/^\uFEFF/, "")); } catch { file = null; } }
  if (!file || typeof file !== "object") throw new Error("K-Stack did not hand out the project file.");
  say(`Writing the project file to ${place.kpa}.`, 0.55);
  await place.write(JSON.stringify(relocateKpa(file, made.workspace, place), null, 2));
  say(`K-Stack opens the project in ${place.workspace}.`, 0.65);
  let here = await k.post<AgentProject>("/api/projects/open", { path: place.kpa });
  try {
    if (!samePath(here.workspace, place.workspace)) throw new Error(`K-Stack opened the project file but keeps the project in ${here.workspace}`);
    const missing = made.modules.filter((m) => !(here.modules ?? []).some((x) => x.toLowerCase() === m.toLowerCase()));
    if (missing.length) {
      say(`K-Stack adds the ${missing.length} modules there and applies the device.`, 0.75);
      await k.post(`/api/projects/${here.id}/modules`, { add: missing });
      here = await k.get<AgentProject>(`/api/projects/${here.id}`);
    }
  } catch (e) {
    await k.del(`/api/projects/${here.id}`).catch(() => undefined);      // off K-Stack's list again; no file is deleted
    throw e;
  }
  return here;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** The parts of K-Stack's device packs that are this device: the same part number, or the one it starts with. */
export function devicesFor(all: AgentDevice[], part: string): AgentDevice[] {
  const want = norm(part.split(/\s+/).pop() ?? part);
  if (!want) return [];
  const exact = all.filter((d) => norm(d.part) === want);
  if (exact.length) return exact;
  return all.filter((d) => { const p = norm(d.part); return p.length >= 4 && (want.startsWith(p) || p.startsWith(want)); })
    .sort((a, b) => b.part.length - a.part.length);
}
export interface AgentFinding { severity: string; module: string; path: string; field: string; rule: string; message: string }
export interface AgentValidation { errors: number; warnings: number; infos: number; findings: AgentFinding[] }
export interface AgentGenerate { success: boolean; output: string; modules: { module: string; success: boolean; errors: number; message: string; files: string[] }[]; log: string[] }
export class AgentError extends Error { status = 0; }

export class KStackAgent {
  token: string | null;
  constructor(readonly base = "http://127.0.0.1:5085") { this.token = store()?.getItem(TOKEN) ?? null; }

  private async call(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    // targetAddressSpace: Chrome and Edge ask the user once to let this site reach the PC itself
    const res = await fetch(this.base + path, { method: init.method ?? "GET", headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body), targetAddressSpace: "loopback" } as RequestInit);
    if (res.status === 401) { this.token = null; store()?.removeItem(TOKEN); }
    return res;
  }

  private async json<T>(res: Response): Promise<T> {
    const isJson = res.headers.get("Content-Type")?.includes("json");
    const body = isJson ? await res.json() : await res.blob();
    if (!res.ok) {
      const e = new AgentError((isJson && (body.error || body.message)) || res.statusText || `K-Stack answered ${res.status}`);
      e.status = res.status;
      throw e;
    }
    return body as T;
  }

  /** Is K-Stack's agent there? null: not installed, not running, or the browser was not allowed to reach this PC. */
  async detect(): Promise<AgentHello | null> {
    try {
      const res = await this.call("/api/hello");
      return res.ok ? ((await res.json()) as AgentHello) : null;
    } catch {
      return null;
    }
  }

  /** Start the agent when it is installed but not running (registered with KStack.Agent.exe -register). */
  launch(): void { window.location.href = "kstack://start"; }

  /** Pair this page once: the PC shows a dialog with the same code; Yes there gives the page its token. */
  async pair(showCode: (code: string) => void, wait = 1000): Promise<void> {
    const start = await this.json<{ pairingId: string; code: string }>(await this.call("/api/pair", { method: "POST", body: { client: "Karnex AI Studio" } }));
    showCode(start.code);
    for (;;) {
      await new Promise((r) => setTimeout(r, wait));
      const s = await this.json<{ status: string; token?: string }>(await this.call(`/api/pair/${start.pairingId}`));
      if (s.status === "pending") continue;
      if (s.status !== "approved" || !s.token) throw new AgentError(s.status === "denied" ? "The pairing was refused on the PC." : "The pairing was not confirmed in time. Try again.");
      this.token = s.token;
      store()?.setItem(TOKEN, s.token);
      return;
    }
  }

  get<T>(path: string) { return this.call(path).then((r) => this.json<T>(r)); }
  post<T>(path: string, body: unknown = {}) { return this.call(path, { method: "POST", body }).then((r) => this.json<T>(r)); }
  put<T>(path: string, body: unknown = {}) { return this.call(path, { method: "PUT", body }).then((r) => this.json<T>(r)); }
  del<T>(path: string) { return this.call(path, { method: "DELETE" }).then((r) => this.json<T>(r)); }
}

const b64 = (buf: Uint8Array) => { let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(bin); };

export interface AgentStep { name: string; ok: boolean; detail: string }
/** One stage of the work in K-Stack, for the progress display: what it is, where it stands, what is happening right now. */
export interface AgentStage { name: string; what: string; state: "wait" | "now" | "done" | "failed"; note: string }
export interface AgentProgress { stages: AgentStage[]; percent: number; current: string; note: string }
export interface AgentRun { project: AgentProject | null; steps: AgentStep[]; validation: AgentValidation | null; generated: AgentGenerate | null; progress?: AgentProgress; verification?: Verification | null }

/** The file of the project as K-Stack shall read it, from AI Studio. */
async function fileOf(projectId: string, d: DbcFile): Promise<{ fileName: string; contentBase64: string }> {
  const r = await fetch(`/api/projects/${projectId}/workspace/dbc/${encodeURIComponent(d.name)}/content`);
  if (!r.ok) throw new Error(`${d.name} could not be read from the project (${r.status}).`);
  return { fileName: d.name, contentBase64: b64(new Uint8Array(await r.arrayBuffer())) };
}

const KEY = (projectId: string) => `kstack.agent.project.${projectId}`;

interface AgentOp { op: "set" | "ref" | "insert" | "delete" | "rename"; path?: string; name?: string; value?: string; target?: string; parent?: string; type?: string }
interface TreeNode { path: string; shortName: string; type?: string; children?: TreeNode[] }
const BATCH = 150;

/** The pins and peripheral settings AI Studio worked out, replayed in K-Stack: K-Stack checks every value itself. */
interface ParamView { name: string; value?: unknown; readOnly?: unknown }
/**
 * Classic CAN where the set-up asks for classic CAN. K-Stack's Apply Device turns CAN FD on when the
 * chip can do it (TC4x MCAN can), whatever the databases say. Every CAN controller and hardware
 * object that K-Stack has as FD is set back; K-Stack checks each value as its own field does.
 */
async function classicCan(k: KStackAgent, id: string, onPart?: (note: string) => void): Promise<{ changed: string[]; refused: string[] }> {
  const changed: string[] = [], refused: string[] = [];
  const tree = await k.get<TreeNode[] | TreeNode>(`/api/projects/${id}/tree?path=Can&depth=0`);
  const nodes: TreeNode[] = [];
  const walk = (n: TreeNode) => { if (/^Can(Controller|HardwareObject)$/i.test(n.type ?? "")) nodes.push(n); (n.children ?? []).forEach(walk); };
  (Array.isArray(tree) ? tree : [tree]).forEach(walk);
  const isOn = (v: unknown) => String(v).toLowerCase() === "true";
  for (const [i, n] of nodes.slice(0, 400).entries()) {
    if (i % 20 === 0) onPart?.(`Checking ${i + 1} of ${nodes.length} CAN controllers and hardware objects for CAN FD.`);
    let params: ParamView[] = [];
    try { params = (await k.get<{ parameters?: ParamView[] }>(`/api/projects/${id}/container?path=${encodeURIComponent(n.path)}`)).parameters ?? []; } catch { continue; }
    for (const p of params.filter((x) => /^(FDBaudRateSupported|IsFD|IsBRS|CanControllerTxBitRateSwitch)$/i.test(x.name) && isOn(x.value) && !x.readOnly)) {
      try {
        const out = await k.put<{ ok: boolean; message?: string }>(`/api/projects/${id}/parameter`, { path: n.path, name: p.name, value: false });
        if (out.ok === false) refused.push(`${n.path} / ${p.name}: ${out.message ?? "refused"}`); else changed.push(`${n.shortName}.${p.name}`);
      } catch (e) { refused.push(`${n.path} / ${p.name}: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
  return { changed, refused };
}

interface PortPinAsk { name: string; rename?: string; pad: string; port?: string; keys: string[] }
const normKey = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Every node of a module's tree in K-Stack; the whole depth (K-Stack's Port: PortConfigSet/PortContainers/
 *  PortContainer_P00/PortPins/PortPin_P00_0), read again deeper when the first answer stops short. */
async function readTree(k: KStackAgent, id: string, module: string, want: (n: TreeNode, parent?: TreeNode) => boolean): Promise<{ all: TreeNode[]; parent: Map<string, TreeNode> } | null> {
  let out: { all: TreeNode[]; parent: Map<string, TreeNode> } | null = null;
  for (const depth of [0, 12]) {
    let tree: TreeNode[] | TreeNode;
    try { tree = await k.get<TreeNode[] | TreeNode>(`/api/projects/${id}/tree?path=${module}&depth=${depth}`); } catch { return out; }
    const all: TreeNode[] = [];
    const parent = new Map<string, TreeNode>();
    const walk = (n: TreeNode, up?: TreeNode) => { all.push(n); if (up) parent.set(n.path, up); (n.children ?? []).forEach((c) => walk(c, n)); };
    (Array.isArray(tree) ? tree : [tree]).forEach((n) => walk(n));
    out = { all, parent };
    if (all.some((n) => want(n, parent.get(n.path)))) return out;
  }
  return out;
}

/**
 * Port pins as K-Stack has them (engineer's rule, 2026-12-06). K-Stack creates every pin of the MCU when the
 * device is chosen (PortContainer_P00/PortPins/PortPin_P00_0), and a port takes no more pins than the chip has.
 * So each pin AI Studio assigned is matched to K-Stack's own pin of its port pin (ball L1 -> P00.0 from the
 * package table, then by name and by what the pin's values say), renamed to the requirement's name
 * (PortPin_HW_BrakeLamp) and configured there. Only a pin K-Stack does not have is created, under the
 * PortContainer of its port. A pin whose port is not known is listed, never added somewhere.
 */
async function placePortPins(k: KStackAgent, id: string, ops: AgentOp[], pins: PortPinAsk[], onPart?: (note: string) => void):
  Promise<{ operations: AgentOp[]; renamed: number; matched: number; added: number; unplaced: PortPinAsk[]; created: boolean; origin: Map<string, string> }> {
  const same = { operations: ops, renamed: 0, matched: 0, added: 0, unplaced: [] as PortPinAsk[], created: true, origin: new Map<string, string>() };
  if (!pins.length) return same;
  const kindOf = (n: TreeNode) => (n.type ?? "").split("/").pop() ?? "";
  const isPin = (n: TreeNode, up?: TreeNode) => kindOf(n) === "PortPin" || /^PortPin_/i.test(n.shortName) || up?.shortName === "PortPins";
  const read = await readTree(k, id, "Port", isPin);
  if (!read) return same;
  const ks = read.all.filter((n) => isPin(n, read.parent.get(n.path)) && !(n.children ?? []).some((c) => isPin(c, n)));
  if (!ks.length && !read.all.some((n) => kindOf(n) === "PortConfigSet" || n.shortName === "PortConfigSet")) return same;   // no Port set up: pins are added
  const finalName = (p: PortPinAsk) => p.rename || p.name;

  onPart?.(`Matching ${pins.length} assigned pins to the ${ks.length} pins K-Stack made for the MCU.`);
  const taken = new Set<string>();
  const place = new Map<string, TreeNode>();
  const portKey = (n: TreeNode) => normKey(n.shortName.replace(/^PortPin_?/i, ""));
  const tokens = new Map<string, Set<string>>(ks.map((n) => [n.path, new Set([n.shortName, n.shortName.replace(/^PortPin_?/i, "")].map(normKey).filter((x) => x.length >= 2))]));
  const match = (pin: PortPinAsk) => {
    const keys = new Set(pin.keys.map(normKey).filter((x) => x.length >= 2));
    return ks.find((n) => !taken.has(n.path) && [...tokens.get(n.path)!].some((t) => keys.has(t)));
  };
  const take = (pin: PortPinAsk, n: TreeNode | undefined) => { if (n) { taken.add(n.path); place.set(pin.name, n); } };
  for (const pin of pins) take(pin, ks.find((n) => !taken.has(n.path) && (n.shortName === finalName(pin) || n.shortName === pin.name)));
  // the port pin of the pad (L1 -> P00_0): K-Stack's default name for it, the surest match
  for (const pin of pins.filter((p) => !place.has(p.name) && p.port)) take(pin, ks.find((n) => !taken.has(n.path) && portKey(n) === normKey(pin.port!)));
  for (const pin of pins.filter((p) => !place.has(p.name) && !p.port)) take(pin, match(pin));
  if (pins.some((p) => !place.has(p.name) && !p.port)) {     // what the pins' own values say (pad, ball, signal)
    const open = ks.filter((n) => !taken.has(n.path)).slice(0, 800);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(6, open.length) }, async () => {
      for (let i = next++; i < open.length; i = next++) {
        try {
          const c = await k.get<{ parameters?: { name: string; value?: unknown }[] }>(`/api/projects/${id}/container?path=${encodeURIComponent(open[i].path)}`);
          for (const p of c.parameters ?? []) if (p.value !== null && p.value !== undefined && String(p.value).length >= 2) tokens.get(open[i].path)!.add(normKey(String(p.value)));
        } catch { /* unreadable pin: matched by name only */ }
      }
    }));
    for (const pin of pins.filter((p) => !place.has(p.name) && !p.port)) take(pin, match(pin));
  }

  let renamed = 0, added = 0;
  const where = new Map<string, string>();                 // assignment name -> K-Stack path after the rename
  for (const pin of pins) {
    const n = place.get(pin.name);
    if (!n) continue;
    let path = n.path;
    const to = finalName(pin);
    if (n.shortName !== to) {
      try {
        const out = await k.post<{ ok?: boolean; path?: string }>(`/api/projects/${id}/rename`, { path: n.path, name: to });
        if (out?.ok !== false) { path = out?.path ?? n.path.replace(/[^/]+$/, to); renamed += 1; }
      } catch { /* the pin keeps K-Stack's name; it is still configured */ }
    }
    where.set(pin.name, path);
  }
  // a pin K-Stack does not have (its port is known): created under the PortContainer of its port
  const containers = read.all.filter((n) => kindOf(n) === "PortContainer" || /^PortContainer_/i.test(n.shortName));
  const holder = read.all.find((n) => n.shortName === "PortContainers");
  for (const pin of pins.filter((p) => !where.has(p.name) && p.port)) {
    const label = pin.port!.split("_")[0];                  // P00_0 -> P00
    let pc = containers.find((c) => normKey(c.shortName.replace(/^PortContainer_?/i, "")) === normKey(label));
    try {
      const steps: AgentOp[] = [];
      let pcPath = pc?.path;
      if (!pcPath && holder) { steps.push({ op: "insert", parent: holder.path, type: "PortContainer", name: `PortContainer_${label}` }); pcPath = `${holder.path}/PortContainer_${label}`; }
      if (!pcPath) continue;
      const pinsPath = (pc?.children ?? []).find((c) => c.shortName === "PortPins")?.path ?? `${pcPath}/PortPins`;
      steps.push({ op: "insert", parent: pinsPath, type: "PortPin", name: finalName(pin) });
      const out = await k.post<{ results?: { index: number; ok: boolean; message?: string }[] }>(`/api/projects/${id}/batch`, { operations: steps, stopOnError: true });
      if ((out.results ?? []).length === steps.length && (out.results ?? []).every((r) => r.ok)) {
        where.set(pin.name, `${pinsPath}/${finalName(pin)}`); added += 1;
        if (!pc) { pc = { path: pcPath, shortName: `PortContainer_${label}`, children: [{ path: pinsPath, shortName: "PortPins" }] }; containers.push(pc); }
      }
    } catch { /* listed below as not placed */ }
  }
  const ours = new Set(pins.map((p) => p.name));
  const pinOf = (path?: string) => { const m = /^Port\/PortConfigSet\/([^/]+)/.exec(path ?? ""); return m && ours.has(m[1]) ? m[1] : null; };
  // IoHwAb refers to a pin by the name AI Studio gave it: it follows the pin to its name in K-Stack
  const finalOf = new Map(pins.filter((p) => where.has(p.name)).map((p) => [p.name, where.get(p.name)!.split("/").pop()!]));
  const operations: AgentOp[] = [];
  for (const op of ops) {
    if (op.op === "insert" && ((op.parent === "Port" && op.name === "PortConfigSet") || (op.name && ours.has(op.name)))) continue;   // never add pins blindly
    if ((op.op === "ref" || op.op === "set") && /PortPin|DioChannelRef/.test(op.name ?? "") && !op.path?.startsWith("Port/")) {
      const key = op.target !== undefined ? "target" : "value";
      const t = op[key] ?? "";
      const m = /\/(PortPin_[^/]+)$/.exec(t);
      const to = m ? finalOf.get(m[1]) : undefined;
      operations.push(m && to && to !== m[1] ? { ...op, [key]: t.slice(0, t.length - m[1].length) + to } : op);
      continue;
    }
    const pin = pinOf(op.path);
    if (!pin) { operations.push(op); continue; }
    const path = where.get(pin);
    if (!path) continue;                                    // no K-Stack pin for this pad: listed, not sent
    if (op.op === "set" && op.name === "PortPinId") continue;   // K-Stack's own pin keeps its own id
    operations.push({ ...op, path: path + op.path!.slice(`Port/PortConfigSet/${pin}`.length) });
  }
  const origin = new Map([...place].map(([name, n]) => [name, n.shortName]));
  return { operations, renamed, matched: where.size, added, unplaced: pins.filter((p) => !where.has(p.name)), created: false, origin };
}

interface DioAsk { name: string; pad: string; portPin: string; port: [number, number, string] | null; keys: string[] }
/** The port of a pin by its port name: P02.5 / P02_5 (AURIX), PTB3 (S32K). */
function portOf(text: string): [number, number, string] | null {
  const a = /(?:^|[^A-Za-z0-9])P(\d{1,2})[._](\d{1,2})(?:$|[^0-9])/.exec(text) ?? /^P(\d{1,2})[._](\d{1,2})$/.exec(text);
  if (a) return [Number(a[1]), Number(a[2]), `P${a[1].padStart(2, "0")}`];
  const b = /(?:^|_)PT([A-E])(\d{1,2})(?:$|_)/.exec(text);
  if (b) return [b[1].charCodeAt(0) - 65, Number(b[2]), `PT${b[1]}`];
  return null;
}

/**
 * Dio channels as K-Stack has them, by the same rule as the Port pins: the channel of each GPIO pad is K-Stack's
 * own channel for that pad's pin, renamed to the assignment; when K-Stack has none, it is created under the Dio
 * port of that pin (the port first, when K-Stack has no such port). A pad whose port is not known is listed, and
 * never put into some other port.
 */
async function placeDioChannels(k: KStackAgent, id: string, ops: AgentOp[], asks: DioAsk[], origin: Map<string, string>, onPart?: (note: string) => void):
  Promise<{ operations: AgentOp[]; renamed: number; created: number; ports: number; unplaced: DioAsk[]; done: boolean }> {
  const same = { operations: ops, renamed: 0, created: 0, ports: 0, unplaced: [] as DioAsk[], done: false };
  if (!asks.length) return same;
  let tree: TreeNode[] | TreeNode;
  try { tree = await k.get<TreeNode[] | TreeNode>(`/api/projects/${id}/tree?path=Dio&depth=0`); } catch { return same; }
  const all: TreeNode[] = [];
  const walk = (n: TreeNode) => { all.push(n); (n.children ?? []).forEach(walk); };
  (Array.isArray(tree) ? tree : [tree]).forEach(walk);
  const kind = (n: TreeNode) => (n.type ?? "").split("/").pop() || n.shortName.split("_")[0];
  const chans = all.filter((n) => kind(n) === "DioChannel");
  const ports = all.filter((n) => kind(n) === "DioPort");
  const config = all.find((n) => kind(n) === "DioConfig")?.path ?? "Dio/DioConfig";
  onPart?.(`Placing ${asks.length} Dio channels on the ports of their pins (K-Stack has ${chans.length} channels in ${ports.length} ports).`);

  const read = async (n: TreeNode) => {
    try { return (await k.get<{ parameters?: { name: string; value?: unknown }[] }>(`/api/projects/${id}/container?path=${encodeURIComponent(n.path)}`)).parameters ?? []; }
    catch { return []; }
  };
  const keysOf = (a: DioAsk) => {
    const pin = origin.get(a.portPin);
    return new Set([...a.keys, ...(pin ? [pin.replace(/^PortPin_?/i, "")] : [])].map(normKey).filter((x) => x.length >= 2));
  };
  const tokens = new Map<string, Set<string>>(chans.map((n) => [n.path, new Set([n.shortName, n.shortName.replace(/^DioChannel_?/i, "")].map(normKey).filter((x) => x.length >= 2))]));
  const taken = new Set<string>();
  const found = new Map<string, TreeNode>();
  const match = (a: DioAsk) => { const ks = keysOf(a); return chans.find((n) => !taken.has(n.path) && [...tokens.get(n.path)!].some((t) => ks.has(t))); };
  const take = (a: DioAsk, n?: TreeNode) => { if (n) { taken.add(n.path); found.set(a.name, n); } };
  for (const a of asks) take(a, chans.find((n) => n.shortName === a.name));
  for (const a of asks.filter((x) => !found.has(x.name))) take(a, match(a));
  if (asks.some((a) => !found.has(a.name)) && chans.length) {
    for (const n of chans.filter((c) => !taken.has(c.path)).slice(0, 400))
      for (const p of await read(n)) if (p.value !== null && p.value !== undefined && String(p.value).length >= 2) tokens.get(n.path)!.add(normKey(String(p.value)));
    for (const a of asks.filter((x) => !found.has(x.name))) take(a, match(a));
  }

  let renamed = 0, created = 0, madePorts = 0;
  const unplaced: DioAsk[] = [];
  for (const a of asks) {
    const n = found.get(a.name);
    if (n) {
      if (n.shortName !== a.name) {
        try { const out = await k.post<{ ok?: boolean }>(`/api/projects/${id}/rename`, { path: n.path, name: a.name }); if (out?.ok !== false) renamed += 1; } catch { /* keeps K-Stack's name */ }
      }
      continue;
    }
    const pin = origin.get(a.portPin) ?? "";
    const port = a.port ?? portOf(pin.replace(/^PortPin_?/i, "")) ?? portOf(pin);
    if (!port) { unplaced.push(a); continue; }
    const [no, , label] = port;
    let home: TreeNode | undefined = ports.find((p) => normKey(p.shortName).endsWith(normKey(label)));
    if (!home) for (const p of ports) if ((await read(p)).some((x) => x.name === "DioPortId" && String(x.value) === String(no))) { home = p; break; }
    const batch: AgentOp[] = [];
    let parent = home?.path;
    if (!parent) {                                          // no Dio port for this MCU port yet: the port first
      const name = `DioPort_${label}`;
      batch.push({ op: "insert", parent: config, type: "DioPort", name }, { op: "set", path: `${config}/${name}`, name: "DioPortId", value: String(no) });
      parent = `${config}/${name}`;
    }
    batch.push({ op: "insert", parent, type: "DioChannel", name: a.name });
    try {
      const out = await k.post<{ results?: { index: number; ok: boolean; message?: string }[] }>(`/api/projects/${id}/batch`, { operations: batch, stopOnError: true });
      const res = out.results ?? [];
      if (res.length && res.every((r) => r.ok)) {
        created += 1;
        if (!home) { madePorts += 1; const made = { path: parent, shortName: parent.split("/").pop()!, type: "DioPort" }; ports.push(made); }
      } else unplaced.push(a);
    } catch { unplaced.push(a); }
  }
  // the channels are placed here: the Dio ports and channels of AI Studio's own file are not sent as well
  const operations = ops.filter((op) => !/^Dio\/DioConfig(\/|$)/.test(op.path ?? op.parent ?? "") && !(op.op === "insert" && op.parent === "Dio" && op.name === "DioConfig"));
  return { operations, renamed, created, ports: madePorts, unplaced, done: true };
}

interface AdcAsk { signal: string; pad: string; mux: string; portPin: string; name: string; unit: string; keys: string[] }
/**
 * An Adc channel for every analog hardware signal, from the pad it is mapped to: K-Stack's own channel for that
 * input when it has one (it keeps K-Stack's name: the IoHwAb entries point at K-Stack's device names), else a new
 * channel under the ADC unit of that input (or the only unit there is). Its channel id is K-Stack's to give.
 */
async function placeAdcChannels(k: KStackAgent, id: string, ops: AgentOp[], asks: AdcAsk[], origin: Map<string, string>, onPart?: (note: string) => void):
  Promise<{ found: string[]; created: string[]; unplaced: { ask: AdcAsk; why: string }[]; done: boolean; operations: AgentOp[]; remapped: number }> {
  const none = { found: [] as string[], created: [] as string[], unplaced: [] as { ask: AdcAsk; why: string }[], done: false, operations: ops, remapped: 0 };
  if (!asks.length) return none;
  let tree: TreeNode[] | TreeNode;
  try { tree = await k.get<TreeNode[] | TreeNode>(`/api/projects/${id}/tree?path=Adc&depth=0`); } catch { return none; }
  const all: TreeNode[] = [];
  const walk = (n: TreeNode) => { all.push(n); (n.children ?? []).forEach(walk); };
  (Array.isArray(tree) ? tree : [tree]).forEach(walk);
  const kind = (n: TreeNode) => (n.type ?? "").split("/").pop() || n.shortName.split("_")[0];
  const chans = all.filter((n) => kind(n) === "AdcChannel");
  const units = all.filter((n) => kind(n) === "AdcHwUnit");
  onPart?.(`Finding or adding the Adc channels of ${asks.length} analog inputs (K-Stack has ${chans.length} channels in ${units.length} ADC units).`);
  const tokens = new Map<string, Set<string>>(chans.map((n) => [n.path, new Set([n.shortName, n.shortName.replace(/^AdcChannel_?/i, "")].map(normKey).filter((x) => x.length >= 2))]));
  const keysOf = (a: AdcAsk) => { const pin = origin.get(a.portPin); return new Set([...a.keys, ...(pin ? [pin.replace(/^PortPin_?/i, "")] : [])].map(normKey).filter((x) => x.length >= 2)); };
  const taken = new Set<string>();
  const found = new Map<string, TreeNode>();
  const match = (a: AdcAsk) => { const ks = keysOf(a); return chans.find((n) => !taken.has(n.path) && [...tokens.get(n.path)!].some((t) => ks.has(t))); };
  const take = (a: AdcAsk, n?: TreeNode) => { if (n) { taken.add(n.path); found.set(a.signal, n); } };
  for (const a of asks) if (a.name) take(a, chans.find((n) => n.shortName === a.name));
  for (const a of asks.filter((x) => !found.has(x.signal))) take(a, match(a));
  if (asks.some((a) => !found.has(a.signal)) && chans.length) {
    for (const n of chans.filter((c) => !taken.has(c.path)).slice(0, 400)) {
      try {
        const c = await k.get<{ parameters?: { name: string; value?: unknown }[] }>(`/api/projects/${id}/container?path=${encodeURIComponent(n.path)}`);
        for (const p of c.parameters ?? []) if (p.value !== null && p.value !== undefined && String(p.value).length >= 2) tokens.get(n.path)!.add(normKey(String(p.value)));
      } catch { /* matched by name only */ }
    }
    for (const a of asks.filter((x) => !found.has(x.signal))) take(a, match(a));
  }
  const created: string[] = [];
  const unplaced: { ask: AdcAsk; why: string }[] = [];
  for (const a of asks.filter((x) => !found.has(x.signal))) {
    const unit = (a.unit ? units.find((u) => normKey(u.shortName).endsWith(normKey(a.unit))) : undefined) ?? (units.length === 1 ? units[0] : undefined);
    if (!unit) { unplaced.push({ ask: a, why: units.length ? `which of K-Stack's ${units.length} ADC units reads ${a.mux || a.pad} is not known` : "K-Stack's Adc has no ADC unit" }); continue; }
    const name = a.name || `AdcChannel_${unit.shortName.replace(/^AdcHwUnit_?/i, "") || "ADC"}_${(a.mux || a.signal).replace(/[^A-Za-z0-9]+/g, "_")}`;
    try {
      const out = await k.post<{ results?: { index: number; ok: boolean; message?: string }[] }>(`/api/projects/${id}/batch`,
        { operations: [{ op: "insert", parent: unit.path, type: "AdcChannel", name }], stopOnError: true });
      const r0 = (out.results ?? [])[0];
      if (r0?.ok) created.push(`${a.signal} -> ${name}`); else unplaced.push({ ask: a, why: r0?.message ?? "K-Stack refused the channel" });
    } catch (e) { unplaced.push({ ask: a, why: e instanceof Error ? e.message : String(e) }); }
  }
  // IoHwAb points at our channel name; where K-Stack's own channel was kept, point it there instead.
  const rename = new Map<string, string>();
  for (const a of asks) { const n = found.get(a.signal); if (n && a.name && n.shortName !== a.name) rename.set(a.name, n.shortName); }
  let remapped = 0;
  const operations = !rename.size ? ops : ops.map((o) => {
    if (o.name !== "IoHwAbAdcChannelRef") return o;
    const key = o.target !== undefined ? "target" : "value";
    const t = o[key] ?? "";
    const m = /\/AdcChannel\/([^/]+)$/.exec(t);
    const to = m ? rename.get(m[1]) : undefined;
    if (!m || !to) return o;
    remapped += 1;
    return { ...o, [key]: `${t.slice(0, t.length - m[1].length)}${to}` };
  });
  return { found: [...found].map(([sig, n]) => `${sig} -> ${n.shortName}`), created, unplaced, done: true, operations, remapped };
}

async function sendHardware(k: KStackAgent, id: string, projectId: string,
  onPart?: (fraction: number, note: string) => void): Promise<{ detail: string; ok: boolean; linNad: string; canFd: string[] | null; sent: SentValue[] }> {
  const r = await fetch(`/api/projects/${projectId}/workspace/agent-ops`);
  if (!r.ok) throw new Error(`The pin and peripheral setup could not be read from the project (${r.status}).`);
  const plan = (await r.json()) as { modules: string[]; operations: AgentOp[]; truncated: boolean; linNad: string; canFd?: string[]; skipped?: string[]; portPins?: PortPinAsk[]; dioChannels?: DioAsk[]; adcChannels?: AdcAsk[] };
  const port = await placePortPins(k, id, plan.operations, plan.portPins ?? [], (note) => onPart?.(0.04, note));
  plan.operations = port.operations;
  const dio = await placeDioChannels(k, id, plan.operations, plan.dioChannels ?? [], port.origin, (note) => onPart?.(0.05, note));
  plan.operations = dio.operations;
  const adc = await placeAdcChannels(k, id, plan.operations, plan.adcChannels ?? [], port.origin, (note) => onPart?.(0.05, note));
  plan.operations = adc.operations;
  let set = 0, refusedCount = 0;
  const refused: string[] = [];
  const sent: SentValue[] = [];
  const notCreated = new Map<string, string>();         // a container K-Stack would not add, and why
  onPart?.(0.05, `${plan.operations.length} settings for ${plan.modules.join(", ") || "no module"} read from AI Studio.`);
  for (let i = 0; i < plan.operations.length; i += BATCH) {
    const part = plan.operations.slice(i, i + BATCH);
    const mods = [...new Set(part.map((o) => (o.path ?? o.parent ?? "").split("/")[0]).filter(Boolean))];
    onPart?.(Math.max(0.05, i / plan.operations.length),
      `Sending settings ${i + 1} to ${Math.min(i + BATCH, plan.operations.length)} of ${plan.operations.length} (${mods.join(", ")}); K-Stack checks each value. ${set} set, ${refusedCount} refused so far.`);
    const out = await k.post<{ results: { index: number; ok: boolean; message?: string }[] }>(`/api/projects/${id}/batch`, { operations: part, stopOnError: false });
    for (const res of out.results ?? []) {
      const op = part[res.index];
      if (!op) continue;
      if (op.op === "insert") {                          // K-Stack refuses an insert of what its own project already has
        if (!res.ok && op.parent && op.name) notCreated.set(`${op.parent}/${op.name}`, res.message ?? "refused");
        continue;
      }
      let why = res.ok ? undefined : (res.message ?? "refused");
      const under = why && op.path ? [...notCreated.keys()].find((p) => op.path === p || op.path!.startsWith(`${p}/`)) : undefined;
      if (why && under && /no container/i.test(why)) why = `${why} (adding ${under.split("/").pop()} was refused: ${notCreated.get(under)})`;
      if (op.op === "set" && op.path && op.name) sent.push({ path: op.path, name: op.name, value: String(op.value ?? ""), refused: why });
      if (res.ok) set += 1;
      else {
        refusedCount += 1;
        if (refused.length < 200) refused.push(`${op.path} / ${op.name}: ${why}`);
      }
    }
  }
  const pinNote = port.created ? "" : ` Port: ${port.matched} assigned pin(s) configured on K-Stack's own pins (${port.renamed} renamed to the requirement's name${port.added ? `, ${port.added} K-Stack did not have added under the container of their port` : ""})`
    + (port.unplaced.length ? `; ${port.unplaced.length} were not placed: ${port.unplaced.some((p) => !p.port) ? "the port pin of their ball is not in the package table" : "K-Stack has no pin for their port pin and would not add one"} (first: ${port.unplaced[0].name}, pad ${port.unplaced[0].pad}${port.unplaced[0].port ? `, ${port.unplaced[0].port}` : ""}).` : ".");
  const dioNote = !dio.done ? "" : ` Dio: ${dio.renamed} of K-Stack's channels renamed to the assignment, ${dio.created} created on the port of their pin${dio.ports ? ` (${dio.ports} Dio port(s) added first)` : ""}`
    + (dio.unplaced.length ? `; ${dio.unplaced.length} not placed because the port of their pad is not known (first: ${dio.unplaced[0].name}, pad ${dio.unplaced[0].pad}).` : ".");
  const adcNote = !adc.done ? "" : ` Adc: ${adc.found.length} analog input(s) on K-Stack's own channels, ${adc.created.length} channel(s) added${adc.created.length ? ` (${adc.created.slice(0, 3).join(", ")}${adc.created.length > 3 ? " …" : ""}; their channel id is K-Stack's to set, check it)` : ""}${adc.remapped ? `, ${adc.remapped} IoHwAb channel reference(s) pointed at K-Stack's channel names` : ""}`
    + (adc.unplaced.length ? `; ${adc.unplaced.length} not added (first: ${adc.unplaced[0].ask.signal}: ${adc.unplaced[0].why}).` : ".");
  const skipped = plan.skipped?.length ? ` ${plan.skipped.length} value(s) that are not AUTOSAR parameters were not sent (first: ${plan.skipped[0]}).` : "";
  const detail = plan.operations.length === 0 ? `${port.matched || dio.done || adc.done ? "No values to send." : "Nothing to send: the project has no pin or peripheral setup yet."}${pinNote}${dioNote}${adcNote}${skipped}`
    : `${plan.modules.join(", ")}: ${set} value(s) set${refusedCount ? `, ${refusedCount} refused by K-Stack (first: ${refused[0]})` : ""}${plan.truncated ? ". The setup is larger than one run sends; the rest is left as K-Stack made it" : ""}.${pinNote}${dioNote}${adcNote}${skipped}`;
  return { detail, ok: refusedCount === 0 && port.unplaced.length === 0 && dio.unplaced.length === 0 && adc.unplaced.length === 0, linNad: plan.linNad, canFd: plan.canFd ?? null, sent };
}

/** What K-Stack's import leaves open and can be completed without a choice: names that repeat, an address the
 *  LDF gives, a reference with exactly one possible target. Everything else stays for the engineer to check. */
async function complete(k: KStackAgent, id: string, v: AgentValidation, linNad: string, onPart?: (note: string) => void): Promise<string[]> {
  const done: string[] = [];
  onPart?.("Looking for network-management PDUs that share one name.");
  try {                                                    // one "CanNmTxPdu" per NM channel under the same name
    const tree = await k.get<TreeNode[] | TreeNode>(`/api/projects/${id}/tree?path=CanNm&depth=6`);
    const hits: { node: TreeNode; parent: string }[] = [];
    const walk = (n: TreeNode, parent: string) => { if (n.shortName === "CanNmTxPdu") hits.push({ node: n, parent }); (n.children ?? []).forEach((c) => walk(c, n.shortName)); };
    (Array.isArray(tree) ? tree : [tree]).forEach((n) => walk(n, ""));
    if (hits.length > 1) {
      for (const h of hits) await k.post(`/api/projects/${id}/rename`, { path: h.node.path, name: `CanNmTxPdu_${h.parent.replace(/^CanNmChannel_?/, "") || hits.indexOf(h)}` });
      done.push(`${hits.length} NM transmit PDUs had the same name; each now carries its channel.`);
    }
  } catch { /* no CanNm in this project, or nothing to rename */ }
  let nad = 0, refs = 0;
  const unsetRef = /^Reference '([^']+)'.*is not set/i;
  const open = v.findings.slice(0, 400);
  for (const [n, f] of open.entries()) {
    if (n % 10 === 0) onPart?.(`Going through K-Stack's findings: ${n + 1} of ${open.length} (${f.module}). ${nad} LIN address(es) and ${refs} reference(s) completed so far.`);
    try {
      if (linNad && /NodeAddress$/.test(f.field) && /mandatory but not set/i.test(f.message)) {
        const out = await k.put<{ ok: boolean }>(`/api/projects/${id}/parameter`, { path: f.path, name: f.field, value: linNad });
        if (out.ok !== false) nad += 1;
        continue;
      }
      const m = unsetRef.exec(f.message);
      if (m && refs < 150) {
        const name = f.field || m[1];
        const list = await k.get<(string | { target?: string; path?: string })[]>(`/api/projects/${id}/candidates?path=${encodeURIComponent(f.path)}&name=${encodeURIComponent(name)}`);
        const targets = (list ?? []).map((c) => (typeof c === "string" ? c : c.target ?? c.path ?? "")).filter(Boolean);
        if (targets.length === 1) {                        // only when there is no choice to make
          const out = await k.put<{ ok: boolean }>(`/api/projects/${id}/reference`, { path: f.path, name, target: targets[0] });
          if (out.ok !== false) refs += 1;
        }
      }
    } catch { /* K-Stack refused it: it stays in the findings */ }
  }
  if (nad) done.push(`${nad} LIN node address(es) set to ${linNad}, the address of the first slave in the LDF: check them.`);
  if (refs) done.push(`${refs} reference(s) that had exactly one possible target were set.`);
  return done;
}

/** An application SWC as AI Studio plans it: one per feature, in the shape of the .kpa's Composition. */
export interface PlannedSwc {
  Name: string; Provides: { Name: string; InterfaceName?: string }[]; Requires: { Name: string; InterfaceName?: string }[];
  Runnables: { Symbol: string; EventText?: string; MinimumStartInterval?: string }[]; [key: string]: unknown;
}
export interface SwcPlan { components: PlannedSwc[]; interfaces: { Name: string; [key: string]: unknown }[]; findings: { level: string; swc: string; port: string; text: string }[] }

/** The SWCs AI Studio plans for the features; null when there are none (or the server has no plan). */
export async function swcPlanOf(projectId: string): Promise<SwcPlan | null> {
  try {
    const r = await fetch(`/api/projects/${projectId}/workspace/autoconfig`);
    if (!r.ok) return null;
    const body = (await r.json()) as Partial<SwcPlan>;
    return Array.isArray(body?.components) && body.components.length
      ? { components: body.components, interfaces: body.interfaces ?? [], findings: body.findings ?? [] } : null;
  } catch { return null; }
}

type Kpa = Record<string, unknown> & { Composition?: Record<string, unknown> };
const listOf = (comp: Record<string, unknown> | undefined, key: string): Record<string, unknown>[] =>
  Array.isArray(comp?.[key]) ? (comp![key] as Record<string, unknown>[]) : [];

/** The project file with the planned SWCs added: a component or interface K-Stack already has (made there,
 *  or changed by the engineer) is left as it is. */
export function withSwcs(kpa: Kpa, plan: SwcPlan): { file: Kpa; added: string[]; present: string[] } {
  const comp: Record<string, unknown> = { Name: `${String(kpa.Name ?? "Project")}_Composition`, DataTypes: [], Interfaces: [], Components: [], Connectors: [], NetworkSignals: [],
    ...(kpa.Composition ?? {}) };
  const have = new Set(listOf(comp, "Components").map((c) => String(c.Name)));
  const added = plan.components.filter((c) => !have.has(c.Name));
  const present = plan.components.filter((c) => have.has(c.Name)).map((c) => c.Name);
  const ifaces = new Set(listOf(comp, "Interfaces").map((i) => String(i.Name)));
  comp.Components = [...listOf(comp, "Components"), ...added];
  comp.Interfaces = [...listOf(comp, "Interfaces"), ...plan.interfaces.filter((i) => !ifaces.has(i.Name))];
  return { file: { ...kpa, Composition: comp }, added: added.map((c) => c.Name), present };
}

/** What of the planned SWCs K-Stack's project lacks: a whole SWC, or ports and runnables of one. */
export function swcsMissing(kpa: Kpa, plan: SwcPlan): string[] {
  const have = new Map(listOf(kpa.Composition, "Components").map((c) => [String(c.Name), c]));
  const out: string[] = [];
  for (const want of plan.components) {
    const c = have.get(want.Name);
    if (!c) { out.push(want.Name); continue; }
    const names = (key: string, field: string) => new Set((Array.isArray(c[key]) ? (c[key] as Record<string, unknown>[]) : []).map((x) => String(x[field])));
    const ports = new Set([...names("Provides", "Name"), ...names("Requires", "Name")]);
    const runs = names("Runnables", "Symbol");
    const lack = [...[...want.Provides, ...want.Requires].map((p) => p.Name).filter((n) => !ports.has(n)).map((n) => `port ${n}`),
      ...want.Runnables.map((r) => r.Symbol).filter((n) => !runs.has(n)).map((n) => `runnable ${n}`)];
    if (lack.length) out.push(`${want.Name} (${lack.join(", ")})`);
  }
  return out;
}

async function projectFile(k: KStackAgent, id: string): Promise<Kpa> {
  let file = await k.get<unknown>(`/api/projects/${id}/download`);
  if (file instanceof Blob) { try { file = JSON.parse((await file.text()).replace(/^\uFEFF/, "")); } catch { file = null; } }
  if (!file || typeof file !== "object") throw new Error("K-Stack did not hand out the project file.");
  return file as Kpa;
}

/**
 * The application SWCs into K-Stack's project: the agent has no call for components, so the page adds
 * them to the project file in the project folder and K-Stack opens the file again (as it does after the
 * move into the folder). Then the project file is read back from K-Stack and every SWC, port and runnable
 * is looked for.
 */
export async function addSwcs(k: KStackAgent, project: AgentProject, plan: SwcPlan, place: KStackPlace | undefined,
  say: (note: string, fraction: number) => void): Promise<{ project: AgentProject; ok: boolean; detail: string }> {
  say("Reading K-Stack's project file.", 0.1);
  const before = await projectFile(k, project.id);
  const { file, added, present } = withSwcs(before, plan);
  const ports = plan.components.reduce((n, c) => n + c.Provides.length + c.Requires.length, 0);
  const runs = plan.components.reduce((n, c) => n + c.Runnables.length, 0);
  const errors = plan.findings.filter((f) => f.level === "error");
  const waits = plan.findings.filter((f) => f.level !== "error");
  const tail = (errors.length ? ` ${errors.length} port error(s): ${errors.slice(0, 3).map((f) => `${f.swc} / ${f.port}: ${f.text}`).join("; ")}.` : "")
    + (waits.length ? ` ${waits.length} port(s) not yet connected to IoHwAb: ${waits.slice(0, 3).map((f) => `${f.swc} / ${f.port}`).join(", ")}${waits.length > 3 ? " …" : ""}.` : "");
  if (!added.length) {
    const miss = swcsMissing(before, plan);
    return { project, ok: !miss.length && !errors.length,
      detail: (miss.length ? `K-Stack's ${plan.components.length} SWCs lack: ${miss.join("; ")}. They were changed in K-Stack and are left as they are.`
        : `All ${plan.components.length} SWCs are in K-Stack with their ${ports} ports and ${runs} runnables.`) + tail };
  }
  if (!place || !samePath(project.file, place.kpa))
    return { project, ok: false, detail: `K-Stack keeps the project in ${project.workspace}, where this page cannot write. Add these SWCs in K-Stack by hand: ${added.join(", ")}.${tail}` };
  say(`Writing ${added.length} SWC(s) with their ports and runnables into ${place.kpa}.`, 0.3);
  await k.del(`/api/projects/${project.id}`);                 // off K-Stack's list (no file is deleted), so it reads the file again
  let here: AgentProject;
  try {
    await place.write(JSON.stringify(file, null, 2));
    say("K-Stack opens the project again, with the SWCs.", 0.55);
    here = await k.post<AgentProject>("/api/projects/open", { path: place.kpa });
  } catch (e) {
    // the project goes back on K-Stack's list as it was before, then the step fails
    await place.write(JSON.stringify(before, null, 2)).catch(() => undefined);
    await k.post<AgentProject>("/api/projects/open", { path: place.kpa }).catch(() => undefined);
    throw e;
  }
  const lost = project.modules.filter((m) => !(here.modules ?? []).some((x) => x.toLowerCase() === m.toLowerCase()));
  if (lost.length) {
    say(`K-Stack adds the ${lost.length} modules again.`, 0.7);
    await k.post(`/api/projects/${here.id}/modules`, { add: lost });
    here = await k.get<AgentProject>(`/api/projects/${here.id}`);
  }
  say("Reading the SWCs back from K-Stack.", 0.85);
  const miss = swcsMissing(await projectFile(k, here.id), plan);
  const made = `Added ${added.length} SWC(s): ${added.join(", ")}${present.length ? `; ${present.length} already in K-Stack` : ""}. `
    + `${plan.components.length} SWCs with ${ports} ports and ${runs} runnables (Init and a cyclic MainFunction each).`;
  return { project: here, ok: !miss.length && !errors.length,
    detail: (miss.length ? `${made} K-Stack's project still lacks: ${miss.join("; ")}.` : made) + tail };
}

/**
 * The project in K-Stack on this PC, from what AI Studio knows: the device and the BSW modules, every
 * network with its database and node, the diagnostic description; then validate and generate.
 * `tell` is called after every step, so the page shows the progress.
 */
export async function buildInKStack(k: KStackAgent, ws: ProjectWorkspace, tell: (run: AgentRun) => void, generate = true, device?: DeviceChoice,
  place?: KStackPlace): Promise<AgentRun> {
  const run: AgentRun = { project: null, steps: [], validation: null, generated: null };
  // every stage is known before the work starts, so the page can show what is done, what runs and what comes
  const netFiles = ws.dbcFiles.filter((d) => d.kind === "dbc" || d.kind === "ldf").sort((a, b) => a.channel.localeCompare(b.channel));
  const diagFiles = ws.dbcFiles.filter((x) => x.kind === "cdd");
  const swcs = await swcPlanOf(ws.projectId);                // one SWC per feature, planned by AI Studio
  const stages: AgentStage[] = [
    { name: "Project", what: place ? `Create the K-Stack project in ${place.workspace}, for the device and package, with the BSW modules`
      : "Create the K-Stack project for the device and package, with the BSW modules, in K-Stack's own projects folder", state: "wait", note: "" },
    ...(swcs ? [{ name: "Application SWCs", what: `Add ${swcs.components.length} SWC(s), one per feature, with their ports (IoHwAb client ports, network and feature-to-feature ports) and their Init and cyclic MainFunction runnables; read them back from K-Stack`, state: "wait" as const, note: "" }] : []),
    { name: "Pins and peripherals", what: device?.noMcal ? "Left out: no device data for this package" : "Send the pin and peripheral settings; K-Stack checks every value", state: "wait", note: "" },
    ...netFiles.map((d) => ({ name: `Network ${d.channel}`, what: `Import ${d.name}${d.node ? ` as node ${d.node}` : ""}: messages, signals, PDUs`, state: "wait" as const, note: "" })),
    ...diagFiles.map((d) => ({ name: "Diagnostics", what: `Import the diagnostic description ${d.name}`, state: "wait" as const, note: "" })),
    ...(netFiles.some((d) => d.kind === "dbc") ? [{ name: "Classic CAN", what: "Set CAN FD back to classic CAN where the set-up does not ask for FD (K-Stack turns it on when the chip can do FD)", state: "wait" as const, note: "" }] : []),
    { name: "Verify", what: "Read every parameter back from K-Stack and compare it with the requirements (databases, LIN description, pin set-up); correct what differs", state: "wait", note: "" },
    { name: "Validate", what: "Check the whole configuration, complete what needs no decision, check again", state: "wait", note: "" },
    ...(generate ? [{ name: "Generate", what: "Generate the code of every module", state: "wait" as const, note: "" }] : []),
  ];
  let part = 0;                                             // how far the running stage is, 0..1
  const show = () => {
    const done = stages.filter((s) => s.state === "done" || s.state === "failed").length;
    const now = stages.find((s) => s.state === "now");
    run.progress = { stages: stages.map((s) => ({ ...s })), percent: Math.min(100, Math.round(((done + (now ? part : 0)) / stages.length) * 100)),
      current: now?.name ?? "", note: now?.note ?? "" };
    tell({ ...run, steps: [...run.steps] });
  };
  /** A stage starts, or says what it is doing right now. */
  const doing = (name: string, note: string, fraction = 0) => {
    const s = stages.find((x) => x.name === name && (x.state === "wait" || x.state === "now"));
    if (s) { s.state = "now"; s.note = note; part = fraction; }
    show();
  };
  const step = (name: string, ok: boolean, detail: string) => {
    run.steps.push({ name, ok, detail });
    const s = stages.find((x) => x.name === name && x.state === "now") ?? stages.find((x) => x.name === name && x.state === "wait");
    if (s) { s.state = ok ? "done" : "failed"; s.note = detail; part = 0; }
    show();
  };
  const fail = (name: string, e: unknown) => step(name, false, e instanceof Error ? e.message : String(e));
  const stop = () => { for (const s of stages) if (s.state === "now") s.state = "failed"; show(); };

  // 1. the project: the one made before for this AI Studio project, or a new one
  const known = store()?.getItem(KEY(ws.projectId));
  doing("Project", known ? "Asking K-Stack for the project made earlier." : "Asking K-Stack to create the project.");
  let elsewhere = "";                                       // an earlier K-Stack project of this set-up, in another folder
  if (known) {
    try {
      const old = await k.get<AgentProject>(`/api/projects/${known}`);
      // another device or package was chosen since: that needs a new K-Stack project
      const same = !device || (device.noMcal ? !old.part : norm(old.part) === norm(device.part) && (!old.package || norm(old.package) === norm(device.package)));
      // ...and so does a project that is not in the project's own folder, when that is where it shall be
      const there = !place || samePath(old.workspace, place.workspace);
      if (same && there) {
        run.project = old;
        if (place) await place.settled(true).catch(() => undefined);
        step("Project", true, `Using ${old.name} in ${old.workspace}.`);
      } else if (!there) elsewhere = old.workspace;
    }
    catch { store()?.removeItem(KEY(ws.projectId)); }
  }
  if (!run.project) {
    doing("Project", device?.noMcal ? "Creating the project without a device." : `Creating the project for ${device?.part ?? ws.device.part}${(device?.package ?? ws.device.package) ? `, package ${device?.package ?? ws.device.package}` : ""}: K-Stack applies the device and adds ${ws.modules.length} modules.`, 0.3);
    try {
      const ecuNode = ws.dbcFiles.find((d) => d.node)?.node || undefined;
      // `workspace` and `genFolder` say where the project shall be. The agent of K-Stack 2.0.50 does not
      // read them and makes the project in its own folder; one that does needs no move afterwards.
      const at = place ? { workspace: place.workspace, genFolder: place.gen } : {};
      const made = await k.post<{ project: AgentProject }>("/api/projects", device?.noMcal ? {
        // no device applied: K-Stack has no data for this package, the MCAL is configured by hand
        name: ws.projectName, modules: ws.modules.filter((m) => !MCAL_HARDWARE.includes(m)), ecuNode, ...at,
        description: `Created from Karnex AI Studio. Device ${device.part}, package ${device.package}: not in K-Stack's device data, MCAL to be configured by hand.`,
      } : {
        name: ws.projectName, part: device?.part ?? ws.device.part, vendor: device?.vendor ?? ws.device.vendor, family: device?.family ?? ws.device.family,
        package: (device ? device.package : ws.device.package) || undefined,
        modules: ws.modules, ecuNode, description: "Created from Karnex AI Studio", ...at,
      });
      let project = made.project;
      let notThere = "";                                    // why the project is not in the project's own folder
      if (place && samePath(made.project.workspace, place.workspace)) {
        await place.settled(true).catch(() => undefined);   // made right there
      } else if (place) {
        try {
          project = await moveInto(k, made.project, place, (note, f) => doing("Project", note, f));
          // the copy in K-Stack's own folder was only the way there
          await k.del(`/api/projects/${made.project.id}?deleteFiles=true`).catch(() => undefined);
          await place.settled(true).catch(() => undefined);
        } catch (e) {
          await place.settled(false).catch(() => undefined);
          notThere = e instanceof Error ? e.message : String(e);
          if (/^No project file at/i.test(notThere)) {
            // the path K-Stack was given does not lead to the folder the page wrote into: the engineer corrects it
            await k.del(`/api/projects/${made.project.id}?deleteFiles=true`).catch(() => undefined);
            fail("Project", `K-Stack did not find the project file at ${place.kpa}. This path does not lead to the folder the project was written into. `
              + "Correct the full path of the folder, or choose the folder again, and start again. K-Stack's own projects folder can be chosen instead.");
            stop();
            return run;
          }
        }
      }
      run.project = project;
      store()?.setItem(KEY(ws.projectId), project.id);
      const what = device?.noMcal
        ? `${project.name} without a device (package ${device.package} is not in K-Stack's device data), with ${project.modules.length} modules`
        : `${project.name} for ${project.part}${project.package ? ` (${project.package})` : ""} with ${project.modules.length} modules`;
      if (notThere) step("Project", false, `Created ${what}, in ${project.workspace}, K-Stack's own projects folder: it could not be put into ${place?.workspace} (${notThere.replace(/\.$/, "")}).`);
      else step("Project", true, `Created ${what}, in ${project.workspace}.${place && project.genFolder ? ` Generated code goes to ${project.genFolder}.` : ""}`
        + (elsewhere && place ? ` The earlier K-Stack project in ${elsewhere} was left as it is.` : ""));
    } catch (e) { fail("Project", e); stop(); return run; }
  }
  // 2. the application SWCs: one per feature with its ports and runnables, read back from K-Stack
  if (swcs) {
    try {
      const r = await addSwcs(k, run.project, swcs, place, (note, f) => doing("Application SWCs", note, f));
      if (r.project.id !== run.project.id) store()?.setItem(KEY(ws.projectId), r.project.id);
      run.project = r.project;
      step("Application SWCs", r.ok, r.detail);
    } catch (e) { fail("Application SWCs", e); stop(); return run; }
  }
  const id = run.project.id;

  // 2. the pins and the peripheral settings from the hardware setup
  let linNad = "";
  let sent: SentValue[] = [];                               // what was sent for pins and peripherals, with K-Stack's answer
  let canFd: string[] | null = null;                        // the channels the set-up has as CAN FD; null: not known
  if (device?.noMcal) {
    const left = ws.modules.filter((m) => MCAL_HARDWARE.includes(m));
    step("Pins and peripherals", true, `Not configured by K-Stack: it has no data for package ${device.package}. Left out: ${left.join(", ") || "no MCAL module"}. Configure the MCAL with the vendor's tool.`);
  } else {
    doing("Pins and peripherals", "Reading the pin and peripheral setup from AI Studio.");
    try {
      const hw = await sendHardware(k, id, ws.projectId, (f, note) => doing("Pins and peripherals", note, f));
      linNad = hw.linNad;
      sent = hw.sent;
      canFd = hw.canFd;
      step("Pins and peripherals", hw.ok, hw.detail);
    } catch (e) { fail("Pins and peripherals", e); }
  }

  // 3. the networks, each with its database and the node this ECU is
  const nets = netFiles;
  for (const d of nets) {
    const name = d.network || d.name.replace(/\.[a-z]+$/i, "");
    doing(`Network ${d.channel}`, `Reading ${d.name} from AI Studio.`);
    try {
      if (run.project.networks?.some((n) => n.name === name)) { doing(`Network ${d.channel}`, `Removing the earlier import of ${name}.`, 0.2); await k.del(`/api/projects/${id}/networks/${encodeURIComponent(name)}`); }
      const file = await fileOf(ws.projectId, d);
      doing(`Network ${d.channel}`, `K-Stack imports ${d.name}${d.node ? ` for node ${d.node}` : ""}: it builds the ${d.kind === "ldf" ? "LIN" : "CAN"} stack (driver, interface, PDU router, COM) from the messages and signals.`, 0.4);
      const out = await k.post<{ log: string[] }>(`/api/projects/${id}/networks`, { name, channel: d.channel, node: d.node || undefined, database: file });
      step(`Network ${d.channel}`, true, `${d.name}${d.node ? `, node ${d.node}` : ""}. ${(out.log ?? []).slice(-1)[0] ?? ""}`.trim());
    } catch (e) { fail(`Network ${d.channel}`, e); }
  }
  // 4. diagnostics
  for (const d of diagFiles) {
    doing("Diagnostics", `K-Stack imports ${d.name}: services, DIDs and DTCs into Dcm and Dem.`, 0.3);
    try {
      await k.post(`/api/projects/${id}/diagnostics`, { file: await fileOf(ws.projectId, d), node: d.node || undefined });
      step("Diagnostics", true, `${d.name} imported.`);
    } catch (e) { fail("Diagnostics", e); }
  }
  // 4b. CAN FD only where the set-up asks for it
  if (stages.some((s) => s.name === "Classic CAN")) {
    if (canFd === null) {
      try { canFd = ((await (await fetch(`/api/projects/${ws.projectId}/workspace/agent-ops`)).json()) as { canFd?: string[] }).canFd ?? null; } catch { canFd = null; }
    }
    if (canFd === null) step("Classic CAN", true, "Left as K-Stack made it: the set-up's CAN FD choice could not be read.");
    else if (canFd.length) step("Classic CAN", true, `Left as K-Stack made it: the set-up has ${canFd.join(", ")} as CAN FD, and K-Stack's controllers cannot be told apart from here. Check the other channels in K-Stack.`);
    else {
      doing("Classic CAN", "Reading K-Stack's CAN controllers and hardware objects.", 0.1);
      try {
        const out = await classicCan(k, id, (note) => doing("Classic CAN", note, 0.5));
        step("Classic CAN", out.refused.length === 0, out.changed.length === 0 && out.refused.length === 0 ? "Nothing to change: K-Stack has no CAN FD setting switched on."
          : `${out.changed.length} CAN FD setting(s) K-Stack had switched on were set to classic CAN (${[...new Set(out.changed.map((c) => c.split(".").pop()))].join(", ") || "none"}): your databases and set-up are CAN 2.0.`
            + (out.refused.length ? ` ${out.refused.length} refused by K-Stack (first: ${out.refused[0]}).` : ""));
      } catch (e) { fail("Classic CAN", e); }
    }
  }
  // 4c. every parameter against the requirements: corrected where K-Stack takes the value, listed where not
  doing("Verify", "Reading the requirements from the project files.", 0.02);
  try {
    const v = await verifyAgainstRequirements(k, id, ws.projectId, sent, (note, fraction) => doing("Verify", note, fraction));
    run.verification = v;
    const n = (sev: string) => v.findings.filter((f) => f.severity === sev).length;
    step("Verify", n("error") === 0, `${v.checked} value(s) compared with the requirements: ${n("fixed")} corrected, ${n("error")} could not be corrected, ${n("warning")} to check${n("refused") ? `; ${n("refused")} value(s) K-Stack refused are listed on their own` : ""}.`);
  } catch (e) { fail("Verify", e); }
  // 5. validate, complete what needs no decision, validate again: what is left is for the engineer
  doing("Validate", "K-Stack checks every module of the configuration.", 0.1);
  try {
    run.validation = await k.post<AgentValidation>(`/api/projects/${id}/validate`);
    const first = run.validation;
    doing("Validate", `K-Stack reports ${first.errors} error(s) and ${first.warnings} warning(s). Completing what needs no decision.`, 0.35);
    const fixed = await complete(k, id, first, linNad, (note) => doing("Validate", note, 0.5));
    if (fixed.length) {
      fixed.forEach((line) => run.steps.push({ name: "Complete the configuration", ok: true, detail: line }));
      doing("Validate", "Checking the configuration again after completing it.", 0.8);
      run.validation = await k.post<AgentValidation>(`/api/projects/${id}/validate`);
    }
    step("Validate", run.validation.errors === 0, `${run.validation.errors} error(s), ${run.validation.warnings} warning(s)`
      + (fixed.length ? ` (before completing: ${first.errors} error(s), ${first.warnings} warning(s)).` : "."));
    // on the page, the stage also says what was completed
    const v = stages.find((s) => s.name === "Validate");
    if (v && fixed.length) { v.note = `${v.note} Completed: ${fixed.join(" ")}`; show(); }
  } catch (e) { fail("Validate", e); }
  // 6. generate (K-Stack leaves out a module that still has errors, and says so)
  if (generate) {
    doing("Generate", `K-Stack generates the code of ${run.project.modules.length || ws.modules.length} modules. A module that still has errors is left out.`, 0.2);
    try {
      run.generated = await k.post<AgentGenerate>(`/api/projects/${id}/generate`);
      const ok = run.generated.modules.filter((m) => m.success).length, bad = run.generated.modules.length - ok;
      step("Generate", bad === 0, `${ok} module(s) generated${bad ? `, ${bad} not: ${run.generated.modules.filter((m) => !m.success).map((m) => m.module).join(", ")}` : ""}. Output: ${run.generated.output}`);
    } catch (e) { fail("Generate", e); }
  }
  stop();
  return run;
}
