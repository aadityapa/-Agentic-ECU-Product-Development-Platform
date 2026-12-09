// The KStack Local Agent: K-Stack on the PC the engineer sits at, driven from this page.
//
// The agent is a tray program of the K-Stack installation. It listens on this PC only
// (http://127.0.0.1:5085), answers only this site, and is paired once with a 6-digit code the PC
// shows too. It runs K-Stack's own engine without the K-Stack window, with this PC's licence.
// So the same page works from the team server and from a local installation, and K-Stack is
// always the one of the PC in front of the engineer.
import { verifyAgainstRequirements, type SentValue, type Verification } from "./kstackVerify";
import type { DbcFile, ProjectWorkspace } from "./workspaceClient";
import { keepToSchema, loadKnowledge, notGenerated, routePins, type Knowledge } from "./kstackKnowledge";
import { recordPush, restoreKept, withoutKept } from "./kstackSync";

const TOKEN = "kstack.agent.token";
const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

export interface AgentHello { product: string; version: string; api: number; paired: boolean; licensed: boolean; license?: { headline?: string; message?: string }; features?: string[] }
export interface AgentProject { id: string; name: string; file: string; workspace: string; genFolder: string; part: string; package?: string; modules: string[]; networks: { name: string }[] }
/** A part of the device packs installed in K-Stack on this PC, with the packages K-Stack has data for. */
export interface AgentDevice { vendor: string; family: string; part: string; packages: string[] }
/** The device the engineer chose for the K-Stack project. `noMcal`: the package is not in K-Stack's
 *  device data, so no device is applied and the MCAL is left for the engineer. */
export interface DeviceChoice { vendor?: string; family?: string; part: string; package: string; noMcal?: boolean }
/** Modules that need K-Stack's data of the device and package (pins, clocks, peripherals). */
export const MCAL_HARDWARE = ["Mcu", "Port", "Dio", "Adc", "Pwm", "Icu", "Ocu", "Gpt", "Spi", "I2c", "Uart", "Wdg", "Fls", "Fee", "Eep", "Dma", "Hsm"];

/** The K-Stack modules the project's signals need (IDE Workspace & Build, Required modules); null when unknown. */
export async function requiredModules(projectId: string): Promise<string[] | null> {
  try {
    const r = await fetch(`/api/projects/${projectId}/ide/modules`);
    if (!r.ok) return null;
    const v = (await r.json()) as { kstackModules?: string[] };
    return Array.isArray(v?.kstackModules) && v.kstackModules.length ? v.kstackModules : null;
  } catch {
    return null;
  }
}

/** Generate only the hardware drivers and IoHwAb that are required; K-Stack's other modules stay. */
export function onlyRequired(all: string[], required: string[] | null): { modules: string[]; left: string[] } {
  if (!required) return { modules: all, left: [] };
  const left = all.filter((m) => (MCAL_HARDWARE.includes(m) || m === "IoHwAb") && !required.includes(m));
  return { modules: all.filter((m) => !left.includes(m)), left };
}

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
/** The K-Stack project this AI Studio project was pushed to on this PC, if any. */
export const kstackProjectOf = (projectId: string): string | null => store()?.getItem(KEY(projectId)) ?? null;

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
  Promise<{ operations: AgentOp[]; renamed: number; matched: number; added: number; unplaced: PortPinAsk[]; created: boolean; origin: Map<string, string>; placed: Map<string, string> }> {
  const same = { operations: ops, renamed: 0, matched: 0, added: 0, unplaced: [] as PortPinAsk[], created: true, origin: new Map<string, string>(), placed: new Map<string, string>() };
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
  return { operations, renamed, matched: where.size, added, unplaced: pins.filter((p) => !where.has(p.name)), created: false, origin, placed: where };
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
  Promise<{ operations: AgentOp[]; renamed: number; created: number; ports: number; unplaced: DioAsk[]; done: boolean; placed: Map<string, string> }> {
  const placed = new Map<string, string>();                  // channel -> its path in K-Stack
  const same = { operations: ops, renamed: 0, created: 0, ports: 0, unplaced: [] as DioAsk[], done: false, placed };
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
      placed.set(a.name, n.path);
      if (n.shortName !== a.name) {
        try {
          const out = await k.post<{ ok?: boolean; path?: string }>(`/api/projects/${id}/rename`, { path: n.path, name: a.name });
          if (out?.ok !== false) { renamed += 1; placed.set(a.name, out?.path ?? n.path.replace(/[^/]+$/, a.name)); }
        } catch { /* keeps K-Stack's name */ }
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
        placed.set(a.name, `${parent}/${a.name}`);
        if (!home) { madePorts += 1; const made = { path: parent, shortName: parent.split("/").pop()!, type: "DioPort" }; ports.push(made); }
      } else unplaced.push(a);
    } catch { unplaced.push(a); }
  }
  // the channels are placed here: the Dio ports and channels of AI Studio's own file are not sent as well
  const operations = ops.filter((op) => !/^Dio\/DioConfig(\/|$)/.test(op.path ?? op.parent ?? "") && !(op.op === "insert" && op.parent === "Dio" && op.name === "DioConfig"));
  return { operations, renamed, created, ports: madePorts, unplaced, done: true, placed };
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

/**
 * Where AI Studio's Port pins and Dio channels went in K-Stack (renamed or K-Stack's own): AI Studio's container
 * path -> K-Stack's. Sync from K-Stack compares the studio's plan under K-Stack's names with it.
 */
export function placedAliases(raw: AgentOp[], pins: Map<string, string>, chans: Map<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, path] of pins) if (`Port/PortConfigSet/${name}` !== path) out[`Port/PortConfigSet/${name}`] = path;
  if (chans.size) {
    const paths = new Set<string>();
    for (const o of raw) {
      const p = o.path ?? (o.parent && o.name ? `${o.parent}/${o.name}` : "");
      if (/^Dio\/DioConfig\//.test(p)) paths.add(p);
    }
    for (const p of paths) {
      const segs = p.split("/");
      for (let i = segs.length; i > 2; i--) {
        const to = chans.get(segs[i - 1]);
        if (to) { const from = segs.slice(0, i).join("/"); if (from !== to) out[from] = to; break; }
      }
    }
  }
  return out;
}

async function sendHardware(k: KStackAgent, id: string, projectId: string,
  onPart?: (fraction: number, note: string) => void, kn: Knowledge | null = null, keep?: Record<string, string>): Promise<{ detail: string; ok: boolean; linNad: string; canFd: string[] | null; sent: SentValue[]; aliases: Record<string, string> }> {
  const r = await fetch(`/api/projects/${projectId}/workspace/agent-ops`);
  if (!r.ok) throw new Error(`The pin and peripheral setup could not be read from the project (${r.status}).`);
  const plan = (await r.json()) as { modules: string[]; operations: AgentOp[]; truncated: boolean; linNad: string; canFd?: string[]; skipped?: string[]; portPins?: PortPinAsk[]; dioChannels?: DioAsk[]; adcChannels?: AdcAsk[] };
  // K-Stack's device knowledge first: each pin routed from its pad's own functions, every value kept to what the part allows
  let knowNote = "";
  if (kn) {
    onPart?.(0.03, "Routing the pins from K-Stack's device knowledge and checking every value against what the part allows.");
    const routed = routePins(plan.operations, plan.portPins ?? [], kn);
    const kept = keepToSchema(routed.operations, kn);
    plan.operations = kept.operations;
    const left = [...routed.notes, ...kept.dropped];
    knowNote = ` Device knowledge: ${routed.routed} pin(s) routed from their pad's functions`
      + (left.length ? `; ${left.length} value(s) not sent because the part does not allow them (first: ${left[0]}).` : ".");
  }
  const raw = plan.operations;                              // AI Studio's own paths, before the pins and channels are placed
  const port = await placePortPins(k, id, plan.operations, plan.portPins ?? [], (note) => onPart?.(0.04, note));
  plan.operations = port.operations;
  const dio = await placeDioChannels(k, id, plan.operations, plan.dioChannels ?? [], port.origin, (note) => onPart?.(0.05, note));
  plan.operations = dio.operations;
  const adc = await placeAdcChannels(k, id, plan.operations, plan.adcChannels ?? [], port.origin, (note) => onPart?.(0.05, note));
  plan.operations = adc.operations;
  const aliases = placedAliases(raw, port.placed, dio.placed);
  // values the engineer adopted from K-Stack (Sync from K-Stack) are K-Stack's: not sent over
  const kept = withoutKept(plan.operations, keep);
  plan.operations = kept.operations;
  const keptNote = kept.kept.length ? ` ${kept.kept.length} value(s) adopted from your K-Stack edits were left as K-Stack has them (first: ${kept.kept[0].replace("#", " / ")}).` : "";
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
  const detail = plan.operations.length === 0 ? `${port.matched || dio.done || adc.done || kept.kept.length ? "No values to send." : "Nothing to send: the project has no pin or peripheral setup yet."}${knowNote}${pinNote}${dioNote}${adcNote}${skipped}${keptNote}`
    : `${plan.modules.join(", ")}: ${set} value(s) set${refusedCount ? `, ${refusedCount} refused by K-Stack (first: ${refused[0]})` : ""}${plan.truncated ? ". The setup is larger than one run sends; the rest is left as K-Stack made it" : ""}.${knowNote}${pinNote}${dioNote}${adcNote}${skipped}${keptNote}`;
  return { detail, ok: refusedCount === 0 && port.unplaced.length === 0 && dio.unplaced.length === 0 && adc.unplaced.length === 0, linNad: plan.linNad, canFd: plan.canFd ?? null, sent, aliases };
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
/** A planned port. `IoHwAb`: the IoHwAb entry that serves it (a client port); `TypeName`: its data type. */
export interface PlannedPort { Name: string; Direction?: number; InterfaceName?: string; InitValue?: string; IoHwAb?: string; TypeName?: string; Via?: string; Signal?: string;
  /** The Software Architecture's port mapping (backend app/generate/port_map.py): the network database signal the port
   *  carries, its message (frame / PDU), channel and database file; a wired port's hardware signal; Dcm / CanNm. */
  ComSignal?: string; ComMessage?: string; Channel?: string; Database?: string; Wired?: boolean; HwSignal?: string; OffBus?: string }
export interface PlannedSwc {
  Name: string; Provides: PlannedPort[]; Requires: PlannedPort[];
  Runnables: { Symbol: string; EventText?: string; MinimumStartInterval?: string }[];
  Pims?: { Name: string; TypeName?: string; InitValue?: string }[]; [key: string]: unknown;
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
  const kpaPort = ({ Name, Direction, InterfaceName, InitValue }: PlannedPort) => ({ Name, Direction, InterfaceName, InitValue });
  const added = plan.components.filter((c) => !have.has(c.Name))
    .map((c) => ({ ...c, Provides: c.Provides.map(kpaPort), Requires: c.Requires.map(kpaPort) }));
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

interface SwcView { components: { name: string; generated?: boolean }[]; interfaces: { name: string }[]; connectors: { provide: string; require: string }[] }
interface SwcDetail { name: string; generated?: boolean; ports: { name: string; direction: string; interface: string; connectedTo?: string[] }[]; runnables: { symbol: string }[] }
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** The sender-receiver interface of a port that has none planned: one per signal, shared by its writer and its readers. */
export const srInterface = (port: string) => `If_${port}`;
const periodMs = (r: PlannedSwc["Runnables"][number]) => Math.round(parseFloat(String(r.MinimumStartInterval ?? "0")) * 1000) || 10;

/** K-Stack's SWC rules (agent feature "swc-knowledge", K-Stack 0207: GET /api/swc/schema): every operation's fields and allowed values. */
export interface SwcSchema {
  operations: { op: string; fields: { name: string; type?: string; required?: boolean; values?: string[] | null; rule?: string }[] }[];
  platformTypes?: string[]; serviceInterfaces?: Record<string, string[]>; rteRules?: string[];
}
type KPort = { name: string; direction: string; interface: string; connected?: boolean; connectedTo?: string | null };
/** What this project's SWC edits can refer to (0207: GET /api/projects/{id}/swc/knowledge). */
export interface SwcKnowledge {
  interfaces?: { name: string; kind?: string; isService?: boolean }[];
  dataTypes?: { name: string }[];
  components?: { name: string; generated?: boolean; ports?: KPort[]; runnables?: { symbol: string; trigger?: string | null; periodMs?: number | null; task?: string }[] }[];
  servicePorts?: KPort[];
  unconnected?: { require: string; interface: string; provide: string[] }[];
  osTasks?: string[];
  rteBuckets?: { periodMs: number; mainFunction: string; runnables: string[]; osTask?: string | null }[];
  notes?: string[];
  // K-Stack 0209
  networkSignals?: { name: string; direction: string; comSignal?: string; mappedPort?: string; resolved?: boolean }[];
  ioHwAbSignals?: { signal: string; kind?: string; interface: string; channel?: string; servicePort?: string; usedBy?: string[] }[];
  pims?: { component: string; name: string }[];
}
/** What K-Stack's agent can do for the SWCs (features in GET /api/hello). */
export interface SwcAbilities { knowledge?: boolean; iohwabPorts?: boolean; signals?: boolean; pims?: boolean }

type NetSignal = NonNullable<SwcKnowledge["networkSignals"]>[number];
/** The planned network ports (CAN / LIN / other bus), each with the side it is on. */
const netPorts = (plan: SwcPlan) => plan.components.flatMap((c) => [...c.Requires.map((p) => ({ c, p, rx: true })), ...c.Provides.map((p) => ({ c, p, rx: false }))])
  .filter(({ p }) => p.Via && !p.InterfaceName);
/** What a port that has no Com signal is instead: network management, a diagnostic frame or a hardwired signal. */
function offBusKind(name: string): string | null {
  if (/(^|_)NM[A-Z]{0,2}_/.test(name)) return "network management (CanNm / ComM)";
  if (/^Diag_/i.test(name)) return "diagnostic frames (CanTp / Dcm)";
  if (/^HW_/i.test(name)) return "hardwired signals (IoHwAb)";
  return null;
}

/**
 * The signal.map operations (K-Stack 0209) for the planned network ports: each port to the network signal of its
 * direction whose name ends in the port's signal (Sig_CAN0_SKM_Sts_SKM_KnobPos for SKM_KnobPos), else the one that
 * contains it. A sent signal maps to its one writer's provide port. A received signal maps to its reader's require
 * port; K-Stack maps a received signal to one port only, so a signal several SWCs read is mapped to all of them when
 * K-Stack's signal.map takes `ports` (a list), and is listed otherwise. Nothing mapped elsewhere is moved.
 * A port the Software Architecture mapped (KARNEX, 2026-12-09: "During the KSTACK SWC interface, use that understanding
 * and map the ports") names its database signal and message (`ComSignal`, `ComMessage`, `Channel`): it goes to K-Stack's
 * network signal of exactly that message and name, and is listed when K-Stack has none (database not imported).
 * Diag_* and NM ports (`OffBus`) are served by Dcm and CanNm.
 */
export function networkSignalOps(plan: SwcPlan, signals: NetSignal[], schema: SwcSchema | null = null):
  { ops: Record<string, unknown>[]; shared: string[]; ambiguous: string[]; missing: string[]; offBus: string[] } {
  const fanOut = (schema?.operations ?? []).some((o) => o.op === "signal.map" && o.fields.some((f) => f.name === "ports"));
  const bare = (x: NetSignal) => plain((x.comSignal ?? "").split("/").pop()!.replace(/_0x[0-9a-f]+$/i, ""));
  const by = new Map<string, { sig: NetSignal; at: string[] }>();
  const ambiguous: string[] = [], missing: string[] = [];
  const off = new Map<string, number>();
  for (const { c, p, rx } of netPorts(plan)) {
    const at = `${c.Name}.${p.Name}`;
    if (p.OffBus) { const kind = p.OffBus === "Dcm" ? "diagnostic frames (CanTp / Dcm)" : "network management (CanNm / ComM)"; off.set(kind, (off.get(kind) ?? 0) + 1); continue; }
    const side = signals.filter((x) => /^rx/i.test(x.direction) === rx);
    let fit: NetSignal[];
    if (p.ComSignal) {
      // the Software Architecture mapped it to one database signal: K-Stack's network signal of that message and name
      // (Sig_<channel>_<message>_<signal>), else the one of that name in that message, else the one of that name
      const sig = plain(p.ComSignal), msg = plain(p.ComMessage ?? ""), ch = plain(p.Channel ?? "");
      const full = side.filter((x) => plain(x.name) === plain(`Sig_${p.Channel ?? ""}_${p.ComMessage ?? ""}_${p.ComSignal}`));
      const named = side.filter((x) => bare(x) === sig || plain(x.name).endsWith(sig));
      const inMsg = named.filter((x) => (!msg || plain(x.name).includes(msg)) && (!ch || plain(x.name).includes(ch)));
      fit = full.length ? full : inMsg.length ? inMsg : named;
      if (!fit.length) {
        missing.push(`${at}: K-Stack has no ${rx ? "received" : "sent"} network signal for ${p.ComMessage ? `${p.ComMessage}.` : ""}${p.ComSignal}`
          + (p.Database ? ` (${p.Database}): import ${p.Database} for this ECU's node in K-Stack` : ""));
        continue;
      }
    } else {
      const want = plain(p.Signal ?? p.Name);
      const exact = side.filter((x) => plain(x.name).endsWith(want) || bare(x).endsWith(want));
      fit = exact.length ? exact : side.filter((x) => plain(x.name).includes(want));
    }
    if (fit.length !== 1) {
      const kind = fit.length || p.ComSignal ? null : offBusKind(p.Signal ?? p.Name);
      if (kind) off.set(kind, (off.get(kind) ?? 0) + 1);
      else if (fit.length) ambiguous.push(`${at}: ${fit.length} ${rx ? "received" : "sent"} signals fit (${fit.slice(0, 3).map((x) => x.name).join(", ")}), map one in K-Stack`);
      else missing.push(`${at}: no ${rx ? "received" : "sent"} network signal named like ${p.Signal ?? p.Name}`);
      continue;
    }
    const e = by.get(fit[0].name) ?? { sig: fit[0], at: [] };
    e.at.push(at);
    by.set(fit[0].name, e);
  }
  const ops: Record<string, unknown>[] = [], shared: string[] = [];
  for (const [name, { sig, at }] of by) {
    const rx = /^rx/i.test(sig.direction);
    if (sig.mappedPort && !at.includes(sig.mappedPort)) { ambiguous.push(`${name} is mapped to ${sig.mappedPort} in K-Stack, not to ${at.join(", ")}: left as it is`); continue; }
    if (at.length === 1) { if (sig.mappedPort !== at[0]) ops.push({ op: "signal.map", name, port: at[0] }); continue; }
    if (!rx) { ambiguous.push(`${name} is written by ${at.length} SWCs (${at.join(", ")}): one must provide it`); continue; }
    if (fanOut) ops.push({ op: "signal.map", name, port: at[0], ports: at.join(", ") });
    else shared.push(`${name} is read by ${at.length} SWCs (${at.slice(0, 3).join(", ")}${at.length > 3 ? " …" : ""}) and K-Stack maps a received signal to one port`);
  }
  return { ops, shared, ambiguous, missing, offBus: [...off].map(([k, n]) => `${n} port(s) of ${k}`) };
}

/**
 * The SWC operations kept to K-Stack's SWC rules: an operation K-Stack does not know, or one whose required field is
 * missing or not one of its allowed values, is left out; a field it does not take, or an optional value that is not
 * allowed, is dropped so K-Stack's default applies. `types` are the data types an element can have in this project.
 */
export function keepToSwcSchema(ops: Record<string, unknown>[], schema: SwcSchema, types: string[] = []): { operations: Record<string, unknown>[]; dropped: string[] } {
  const rules = new Map((schema.operations ?? []).map((o) => [o.op, new Map(o.fields.map((f) => [f.name.toLowerCase(), f]))]));
  const typeSet = new Set([...(schema.platformTypes ?? []), ...types]);
  const dropped: string[] = [];
  const out: Record<string, unknown>[] = [];
  const what = (o: Record<string, unknown>) => `${String(o.op)} ${o.swc ? `${String(o.swc)}.` : ""}${String(o.name ?? o.require ?? "")}`;
  next: for (const o of ops) {
    const fields = rules.get(String(o.op));
    if (!fields) { dropped.push(`${what(o)}: K-Stack has no operation ${String(o.op)}`); continue; }
    const kept: Record<string, unknown> = { op: o.op };
    for (const [key, value] of Object.entries(o)) {
      if (key === "op") continue;
      const f = fields.get(key.toLowerCase());
      if (!f) { dropped.push(`${what(o)}: K-Stack takes no field ${key}`); continue; }
      const allowed = f.values && f.values.length ? f.values : /^type$/i.test(f.type ?? "") && typeSet.size ? [...typeSet] : null;
      if (allowed && !allowed.some((v) => v.toLowerCase() === String(value).toLowerCase())) {
        if (f.required) { dropped.push(`${what(o)}: ${key} ${String(value)} is not one of ${allowed.slice(0, 5).join(", ")}${allowed.length > 5 ? " …" : ""}`); continue next; }
        dropped.push(`${what(o)}: ${key} ${String(value)} is not one of ${allowed.slice(0, 5).join(", ")}${allowed.length > 5 ? " …" : ""}, K-Stack's default is kept`);
        continue;
      }
      kept[key] = value;
    }
    const lacking = [...fields.values()].filter((f) => f.required && kept[f.name] === undefined && !Object.keys(kept).some((k) => k.toLowerCase() === f.name.toLowerCase()));
    if (lacking.length) { dropped.push(`${what(o)}: needs ${lacking.map((f) => f.name).join(", ")}`); continue; }
    out.push(kept);
  }
  return { operations: out, dropped };
}

/** K-Stack's IoHwAb signal of an IoHwAb entry (0209 knowledge): the signal of that name, or of a channel ending in it. */
function ioHwAbSignalFor(know: SwcKnowledge | null, entry: string, iface?: string) {
  const want = plain(entry);
  const list = (know?.ioHwAbSignals ?? []).filter((x) => !iface || !x.interface || x.interface === iface);
  return list.find((x) => plain(x.signal) === want) ?? list.find((x) => plain(x.channel ?? "").endsWith(want)) ?? null;
}

/** The IoHwAb service port that serves an IoHwAb entry: same interface, named after the entry. */
function servicePortFor(ports: KPort[], iface: string | undefined, entry: string): string | null {
  const want = plain(entry);
  const name = (p: KPort) => plain(p.name.slice(p.name.lastIndexOf(".") + 1));
  const c = ports.filter((p) => /^p/i.test(p.direction) && (!iface || p.interface === iface));
  return (c.find((p) => name(p) === want) ?? c.find((p) => name(p).endsWith(want)) ?? c.find((p) => name(p).includes(want)))?.name ?? null;
}

/** K-Stack's licence answer (GET /api/license); `modules` only when K-Stack reports a licence per module. */
export interface LicenseReport { valid?: boolean; status?: string; headline?: string; message?: string; modules?: Record<string, string | { state?: string }> }
const UNLICENSED = /^(not[-_ ]?licen[cs]ed|unlicen[cs]ed|none|expired|invalid|denied)$/i;
/** The BSW modules this PC's K-Stack licence covers. Without a per-module report every module takes the PC's licence. */
export function licensedModules(modules: string[], lic: LicenseReport | null): { modules: string[]; left: string[]; why: string } {
  if (!lic) return { modules, left: [], why: "" };
  if (lic.valid === false) return { modules: [], left: modules, why: lic.headline || lic.message || lic.status || "K-Stack has no valid licence on this PC" };
  if (!lic.modules) return { modules, left: [], why: "" };
  const stateOf = (m: string) => {
    const key = Object.keys(lic.modules!).find((x) => x.toLowerCase() === m.toLowerCase());
    const v = key ? lic.modules![key] : undefined;
    return typeof v === "string" ? v : v?.state ?? "";
  };
  const left = modules.filter((m) => UNLICENSED.test(stateOf(m)));
  return { modules: modules.filter((m) => !left.includes(m)), left, why: left.length ? "not licensed on this PC" : "" };
}

const DIAG_GENERIC = new Set(["svc", "dem", "dcm", "event", "events", "dataservices", "data", "services", "service", "did", "dtc", "read", "write",
  "monitor", "diagnosticmonitor", "swc", "port", "if", "impl", "the", "of"]);
const diagWords = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !DIAG_GENERIC.has(w));
/** The feature SWC a Dem event or a Dcm DID belongs to: the one whose name and signals share the most words with it. */
export function diagOwner(name: string, plan: SwcPlan): { swc: string | null; tied: string[] } {
  const want = new Set(diagWords(name));
  let best = 0, who: string[] = [];
  for (const c of plan.components) {
    const mine = new Set([...diagWords(c.Name), ...[...c.Provides, ...c.Requires].flatMap((p) => diagWords(p.Name))]);
    const score = [...want].filter((w) => mine.has(w)).length;
    if (score > best) { best = score; who = [c.Name]; } else if (score > 0 && score === best) who.push(c.Name);
  }
  return best > 0 && who.length === 1 ? { swc: who[0], tied: [] } : { swc: null, tied: best > 0 ? who : [] };
}
type DiagIface = { name: string; operations?: { name: string }[] };
/**
 * The diagnostic ports (K-Stack 0207 service ports, after the CDD import): each Dem event's port is connected to a
 * require port of the feature SWC that reports it, and each Dcm DataServices port to a provide port of the SWC that
 * serves the DID, with a runnable for each of its operations. An event or DID no SWC fits is left to the engineer.
 */
export function diagnosticOps(plan: SwcPlan, know: SwcKnowledge | null): { ops: Record<string, unknown>[]; dem: number; dcm: number; open: string[] } {
  const out = { ops: [] as Record<string, unknown>[], dem: 0, dcm: 0, open: [] as string[] };
  if (!know?.servicePorts?.length) return out;
  const have = new Map((know.components ?? []).flatMap((c) => (c.ports ?? []).map((p) => [`${c.name}.${p.name}`, p] as const)));
  const runs = new Set((know.components ?? []).flatMap((c) => (c.runnables ?? []).map((r) => r.symbol)));
  const ifaces = (know.interfaces ?? []) as DiagIface[];
  for (const sp of know.servicePorts) {
    const short = sp.name.slice(sp.name.lastIndexOf(".") + 1);
    const dem = /^p/i.test(sp.direction) && /dem/i.test(sp.name) && /diagnostic|event/i.test(sp.interface);
    const dcm = /^r/i.test(sp.direction) && /^DataServices/i.test(sp.interface);
    if (!dem && !dcm) continue;
    const who = diagOwner(short, plan);
    if (!who.swc) {
      out.open.push(`${sp.name}: ${who.tied.length ? `${who.tied.length} SWCs fit (${who.tied.slice(0, 3).join(", ")})` : "no SWC fits by name"}, connect it in K-Stack`);
      continue;
    }
    const port = `${dem ? "Dem" : "Dcm"}_${short}`.replace(/[^A-Za-z0-9_]/g, "_");
    const full = `${who.swc}.${port}`;
    const mine = have.get(full as `${string}.${string}`);
    if (!mine) out.ops.push({ op: "port.add", swc: who.swc, name: port, direction: dem ? "Require" : "Provide", interface: sp.interface });
    if (dem) {
      if (!mine?.connected && !mine?.connectedTo) out.ops.push({ op: "connect", provide: sp.name, require: full });
      out.dem++;
      continue;
    }
    if (!sp.connected && !sp.connectedTo) out.ops.push({ op: "connect", provide: full, require: sp.name });
    for (const o of ifaces.find((i) => i.name === sp.interface)?.operations ?? []) {
      const run = `${who.swc.replace(/_SWC$/i, "")}_${port}_${o.name}`.replace(/[^A-Za-z0-9_]/g, "_");
      if (!runs.has(run)) out.ops.push({ op: "runnable.add", swc: who.swc, name: run, trigger: "OperationInvokedEvent", port, element: o.name });
    }
    out.dcm++;
  }
  return out;
}

/**
 * The SWC operations for K-Stack's agent (0204/0205): what the plan has and K-Stack's project lacks is
 * added (interfaces, components, ports, runnables), then every IoHwAb client port is connected to the
 * IoHwAb service component's port of its entry, and every feature-to-feature port to its writer. Nothing
 * K-Stack has is changed or deleted. `notes` gets what cannot be done.
 */
export function swcOperations(plan: SwcPlan, view: SwcView, detail: Map<string, SwcDetail>, io: SwcDetail | null, notes: string[],
  know: SwcKnowledge | null = null, can: SwcAbilities = {}): Record<string, unknown>[] {
  const ops: Record<string, unknown>[] = [];
  const haveIf = new Set([...view.interfaces.map((i) => i.name), ...(know?.interfaces ?? []).map((i) => i.name)]);
  const haveComp = new Set(view.components.map((c) => c.name));
  const wired = new Set(view.connectors.map((c) => c.require));
  const ports = (c: PlannedSwc) => [...c.Provides.map((p) => ({ ...p, provide: true })), ...c.Requires.map((p) => ({ ...p, provide: false }))];
  // sender-receiver interfaces first: a port needs its interface
  for (const c of plan.components) for (const p of ports(c)) {
    if (p.InterfaceName) continue;
    const name = srInterface(p.Name);
    if (haveIf.has(name)) continue;
    haveIf.add(name);
    ops.push({ op: "interface.add", name, kind: "SenderReceiver", element: "Value", elementType: p.TypeName || "uint8", elementInit: p.InitValue ?? "0" });
  }
  const skipped = new Set<string>();
  const viaIoHwAb = new Set<string>();                    // ports made and connected by iohwab.port (K-Stack 0209)
  for (const c of plan.components) {
    const has = detail.get(c.Name);
    if (!haveComp.has(c.Name)) ops.push({ op: "component.add", name: c.Name, ...(typeof c.Category === "string" && c.Category ? { category: c.Category } : {}), implementation: `${c.Name}_Impl` });
    const havePorts = new Set((has?.ports ?? []).map((p) => p.name));
    for (const p of ports(c)) {
      // K-Stack 0209: an IoHwAb port is made by iohwab.port, typed and connected to svc:IoHwAb by K-Stack;
      // a port K-Stack has for the same pin with another interface (a sender-receiver PWM port of an earlier run) is swapped
      const sig = can.iohwabPorts && p.IoHwAb ? ioHwAbSignalFor(know, p.IoHwAb, p.InterfaceName) : null;
      if (sig) {
        const old = (has?.ports ?? []).find((x) => x.name === p.Name);
        viaIoHwAb.add(`${c.Name}.${p.Name}`);
        if (!old) ops.push({ op: "iohwab.port", swc: c.Name, signal: sig.signal, name: p.Name });
        else if (old.interface !== sig.interface) ops.push({ op: "iohwab.port", swc: c.Name, signal: sig.signal, replace: p.Name });
        else viaIoHwAb.delete(`${c.Name}.${p.Name}`);     // already typed: connected below if it is open
        continue;
      }
      if (havePorts.has(p.Name)) continue;
      const iface = p.InterfaceName || srInterface(p.Name);
      if (p.InterfaceName && !haveIf.has(iface)) {
        skipped.add(`${c.Name}.${p.Name}`);
        notes.push(`${c.Name} / ${p.Name}: K-Stack has no interface ${iface} (it makes it from the IoHwAb module)`);
        continue;
      }
      ops.push({ op: "port.add", swc: c.Name, name: p.Name, direction: p.provide ? "Provide" : "Require", interface: iface,
        ...(p.InitValue !== undefined && !p.InterfaceName ? { initValue: p.InitValue } : {}) });
    }
    const haveRuns = new Set((has?.runnables ?? []).map((r) => r.symbol));
    for (const r of c.Runnables) {
      if (haveRuns.has(r.Symbol)) continue;
      const timing = r.EventText !== "InitEvent";
      ops.push({ op: "runnable.add", swc: c.Name, name: r.Symbol, trigger: timing ? "TimingEvent" : "InitEvent", ...(timing ? { period: periodMs(r) } : {}) });
    }
    // K-Stack 0209: the feature's state as per-instance memory (RAM)
    if (can.pims) for (const m of c.Pims ?? []) {
      if ((know?.pims ?? []).some((x) => x.component === c.Name && x.name === m.Name)) continue;
      ops.push({ op: "pim.add", swc: c.Name, name: m.Name, type: m.TypeName || "uint8", initValue: m.InitValue ?? "0", storage: "RAM" });
    }
  }
  // connectors: IoHwAb client ports to the service component, feature-to-feature ports to their writer
  const ioPorts = (io?.ports ?? []).filter((p) => /^p/i.test(p.direction));
  for (const c of plan.components) for (const p of c.Requires) {
    const req = `${c.Name}.${p.Name}`;
    if (wired.has(req) || skipped.has(req) || viaIoHwAb.has(req)) continue;
    if (p.IoHwAb && know?.servicePorts) {
      // K-Stack 0207 lists the BSW's service ports: the one of this IoHwAb entry, with the port's interface
      const hit = servicePortFor(know.servicePorts, p.InterfaceName, p.IoHwAb);
      if (hit) ops.push({ op: "connect", provide: hit, require: req });
      else notes.push(`${req}: K-Stack's IoHwAb has no ${p.InterfaceName ?? ""} service port for ${p.IoHwAb}`);
      continue;
    }
    if (p.IoHwAb) {
      const want = plain(p.IoHwAb);
      const hit = ioPorts.find((x) => plain(x.name) === want && x.interface === p.InterfaceName)
        ?? ioPorts.find((x) => plain(x.name).includes(want) && x.interface === p.InterfaceName);
      if (hit && io) ops.push({ op: "connect", provide: `${io.name}.${hit.name}`, require: req });
      else notes.push(`${req}: no port of ${io?.name ?? "the IoHwAb service component"} serves ${p.IoHwAb}`);
      continue;
    }
    if (p.InterfaceName) continue;
    const writer = plan.components.find((w) => w.Name !== c.Name && w.Provides.some((x) => x.Name === p.Name && !x.InterfaceName));
    if (writer) ops.push({ op: "connect", provide: `${writer.Name}.${p.Name}`, require: req });
  }
  return ops;
}

/** The SWCs through K-Stack's agent (features "swc"): added in one batch, then read back port by port. */
export async function addSwcsByAgent(k: KStackAgent, id: string, plan: SwcPlan, say: (note: string, fraction: number) => void,
  opts: SwcAbilities = {}): Promise<{ ok: boolean; detail: string }> {
  say("Reading K-Stack's application software.", 0.1);
  // K-Stack 0207: its SWC rules and what this project's edits can refer to, read before anything is sent
  let schema: SwcSchema | null = null, know: SwcKnowledge | null = null;
  const learn = () => k.get<SwcKnowledge>(`/api/projects/${id}/swc/knowledge`);
  if (opts.knowledge) {
    say("Reading K-Stack's SWC rules and this project's interfaces, service ports, OS tasks and RTE.", 0.15);
    try { schema = await k.get<SwcSchema>("/api/swc/schema"); } catch { schema = null; }
    try { know = await learn(); } catch { know = null; }
  }
  const view = await k.get<SwcView>(`/api/projects/${id}/swc`);
  const comp = (name: string) => k.get<SwcDetail>(`/api/projects/${id}/swc/components/${encodeURIComponent(name)}`);
  const detail = new Map<string, SwcDetail>();
  for (const c of plan.components) if (view.components.some((x) => x.name === c.Name)) detail.set(c.Name, await comp(c.Name));
  const ioName = view.components.find((c) => c.generated && /iohwab/i.test(c.name))?.name;
  const io = ioName ? await comp(ioName) : null;
  const notes: string[] = [];
  const planned = swcOperations(plan, view, detail, io, notes, know, know ? opts : {});
  const types = (know?.dataTypes ?? []).map((t) => t.name);
  const kept = schema ? keepToSwcSchema(planned, schema, types) : { operations: planned, dropped: [] };
  const ops = kept.operations;
  const leftOut = [...kept.dropped];
  const refused: string[] = [], refusedOps: string[] = [];
  const sentLater: Record<string, unknown>[] = [];
  const send = async (batch: Record<string, unknown>[]) => {
    if (!batch.length) return;
    const out = await k.post<{ results: { index: number; ok: boolean; message?: string }[] }>(`/api/projects/${id}/swc/batch`, { operations: batch, stopOnError: false });
    for (const r of out.results ?? []) if (!r.ok) {
      const o = batch[r.index] ?? {};
      refusedOps.push(String(o.op));
      refused.push(`${String(o.op)} ${String(o.swc ? `${o.swc}.` : "")}${String(o.name ?? o.require ?? "")}: ${r.message ?? "refused"}`);
    }
  };
  if (ops.length) say(`Sending ${ops.length} SWC edit(s): interfaces, components, ports, runnables and connectors.`, 0.4);
  await send(ops);
  // K-Stack 0207: every require port of ours still open is connected to the one provide port K-Stack lists for it;
  // then the RTE buckets and OS tasks of our runnables are checked
  const ours = new Set(plan.components.map((c) => c.Name));
  const rteMiss: string[] = [], rteUsed: string[] = [], open: string[] = [], unmapped: string[] = [], offBus: string[] = [];
  let after: SwcKnowledge | null = null;
  let demPorts = 0, dcmPorts = 0;
  const diagOpen: string[] = [];
  if (know) {
    say("Connecting the ports K-Stack still lists as open, from its candidates.", 0.6);
    try { after = await learn(); } catch { after = null; }
    const second: Record<string, unknown>[] = [];
    for (const u of after?.unconnected ?? []) {
      const [swc, port] = [u.require.slice(0, u.require.lastIndexOf(".")), u.require.slice(u.require.lastIndexOf(".") + 1)];
      if (!ours.has(swc)) continue;
      const want = plan.components.find((c) => c.Name === swc)?.Requires.find((p) => p.Name === port);
      if (want?.Via && opts.signals && !u.provide.length) continue;   // a received network signal: mapped below, no connector
      const byEntry = want?.IoHwAb ? servicePortFor(u.provide.map((name) => ({ name, direction: "Provide", interface: u.interface })), undefined, want.IoHwAb) : null;
      const pick = byEntry ?? (u.provide.length === 1 ? u.provide[0] : null);
      if (pick) second.push({ op: "connect", provide: pick, require: u.require });
      else open.push(u.provide.length ? `${u.require}: ${u.provide.length} possible sources (${u.provide.slice(0, 3).join(", ")}${u.provide.length > 3 ? " …" : ""}), pick one in K-Stack`
        : `${u.require}: nothing in K-Stack provides ${u.interface}`);
    }
    // the diagnostics: Dem events and Dcm DIDs (from the CDD import) connected to the feature SWCs
    const diag = diagnosticOps(plan, after ?? know);
    second.push(...diag.ops);
    demPorts = diag.dem; dcmPorts = diag.dcm; diagOpen.push(...diag.open);
    // K-Stack 0209: each network port of ours mapped to the network signal (from the DBC / LDF) it carries
    if (opts.signals) {
      const net = networkSignalOps(plan, after?.networkSignals ?? [], schema);
      second.push(...net.ops);
      unmapped.push(...net.shared, ...net.ambiguous, ...net.missing);
      offBus.push(...net.offBus);
    } else if (netPorts(plan).length) unmapped.push(`${netPorts(plan).length} network port(s) are not mapped: this K-Stack's agent has no signal mapping (K-Stack 0209, feature swc-signals)`);
    const secondKept = schema ? keepToSwcSchema(second, schema, types) : { operations: second, dropped: [] };
    leftOut.push(...secondKept.dropped);
    sentLater.push(...secondKept.operations);
    await send(secondKept.operations);
    for (const c of plan.components) for (const r of c.Runnables) {
      if (r.EventText === "InitEvent") continue;
      const ms = periodMs(r);
      const b = (after?.rteBuckets ?? []).find((x) => x.periodMs === ms);
      if (!b || !b.runnables.includes(`${c.Name}.${r.Symbol}`)) rteMiss.push(`${c.Name}.${r.Symbol} is in no Rte_MainFunction_${ms}ms`);
      else if (!rteUsed.includes(b.mainFunction)) rteUsed.push(b.mainFunction);
    }
  }
  say("Reading the SWCs back from K-Stack.", 0.8);
  const lacks: string[] = [];
  let ports = 0, runs = 0, linked = 0;
  for (const c of plan.components) {
    let got: SwcDetail;
    try { got = await comp(c.Name); } catch { lacks.push(c.Name); continue; }
    const have = new Map(got.ports.map((p) => [p.name, p]));
    const runSet = new Set(got.runnables.map((r) => r.symbol));
    const miss = [...[...c.Provides, ...c.Requires].filter((p) => !have.has(p.Name)).map((p) => `port ${p.Name}`),
      ...c.Runnables.filter((r) => !runSet.has(r.Symbol)).map((r) => `runnable ${r.Symbol}`)];
    ports += [...c.Provides, ...c.Requires].filter((p) => have.has(p.Name)).length;
    runs += c.Runnables.filter((r) => runSet.has(r.Symbol)).length;
    linked += c.Requires.filter((p) => (have.get(p.Name)?.connectedTo ?? []).length).length;
    if (miss.length) lacks.push(`${c.Name} (${miss.join(", ")})`);
  }
  const requires = plan.components.reduce((n, c) => n + c.Requires.length, 0);
  const added = ops.filter((o) => o.op === "component.add").length;
  const errors = plan.findings.filter((f) => f.level === "error");
  const buckets = (after?.rteBuckets ?? []).filter((b) => rteUsed.includes(b.mainFunction));
  const stale = view.components.filter((c) => !c.generated && !ours.has(c.name)).map((c) => c.name);
  const sent = [...ops, ...sentLater];
  const count = (op: string) => sent.filter((o) => o.op === op).length - refusedOps.filter((o) => o === op).length;
  const mapped = count("signal.map"), iohwabPorts = count("iohwab.port"), pims = count("pim.add");
  const rteText = !after ? "" : (buckets.length ? ` RTE: ${buckets.map((b) => `${b.mainFunction} (${b.runnables.filter((r) => ours.has(r.slice(0, r.lastIndexOf(".")))).length} runnable(s), ${b.osTask ? `OS task ${b.osTask}` : "no OS task yet"})`).join(", ")}.` : "")
    + (rteMiss.length ? ` Not in the RTE: ${rteMiss.slice(0, 3).join("; ")}${rteMiss.length > 3 ? " …" : ""}.` : "")
    + ((after.notes ?? []).length ? ` K-Stack notes: ${(after.notes ?? []).join(" ")}` : "");
  const detailText = `${plan.components.length} SWCs in K-Stack (${added} added now) with ${ports} ports and ${runs} runnables; `
    + `${linked} of ${requires} require ports connected.`
    + (lacks.length ? ` Missing: ${lacks.join("; ")}.` : "")
    + (refused.length ? ` K-Stack refused ${refused.length}: ${refused.slice(0, 4).join("; ")}${refused.length > 4 ? " …" : ""}.` : "")
    + (notes.length ? ` Not connected: ${notes.slice(0, 4).join("; ")}${notes.length > 4 ? " …" : ""}.` : "")
    + (open.length ? ` Still open: ${open.slice(0, 4).join("; ")}${open.length > 4 ? " …" : ""}.` : "")
    + (mapped ? ` ${mapped} network signal(s) mapped to their ports.` : "")
    + (unmapped.length ? ` Not mapped (${unmapped.length}): ${unmapped.slice(0, 4).join("; ")}${unmapped.length > 4 ? " …" : ""}.` : "")
    + (offBus.length ? ` Not Com signals, left to their BSW module: ${offBus.join("; ")}.` : "")
    + (stale.length ? ` K-Stack also has ${stale.length} SWC(s) that are no longer features (from an earlier run, never deleted by the studio): ${stale.slice(0, 5).join(", ")}${stale.length > 5 ? " …" : ""}.` : "")
    + (iohwabPorts ? ` ${iohwabPorts} IoHwAb port(s) made by K-Stack and connected to svc:IoHwAb.` : "")
    + (demPorts || dcmPorts ? ` Diagnostics: ${demPorts} Dem event port(s) and ${dcmPorts} Dcm data service port(s) connected to their SWC.` : "")
    + (diagOpen.length ? ` Diagnostics left to you (${diagOpen.length}): ${diagOpen.slice(0, 3).join("; ")}${diagOpen.length > 3 ? " …" : ""}.` : "")
    + (pims ? ` ${pims} per-instance memory(ies) added.` : "")
    + (leftOut.length ? ` Kept to K-Stack's SWC rules, left out: ${leftOut.slice(0, 4).join("; ")}${leftOut.length > 4 ? " …" : ""}.` : "")
    + rteText
    + (errors.length ? ` ${errors.length} port error(s): ${errors.slice(0, 3).map((f) => `${f.swc} / ${f.port}: ${f.text}`).join("; ")}.` : "");
  return { ok: !lacks.length && !refused.length && !errors.length && !rteMiss.length, detail: detailText };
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
export interface PushOptions {
  /** Values adopted from the engineer's K-Stack edits (Sync from K-Stack): not sent over, not corrected. */
  keep?: Record<string, string>;
  /** Read the project back afterwards as the baseline of the next sync (default true). */
  baseline?: boolean;
}

export async function buildInKStack(k: KStackAgent, ws: ProjectWorkspace, tell: (run: AgentRun) => void, generate = true, device?: DeviceChoice,
  place?: KStackPlace, opts: PushOptions = {}): Promise<AgentRun> {
  const keep = opts.keep ?? {};
  const baseline = opts.baseline !== false;
  const run: AgentRun = { project: null, steps: [], validation: null, generated: null };
  // every stage is known before the work starts, so the page can show what is done, what runs and what comes
  const netFiles = ws.dbcFiles.filter((d) => d.kind === "dbc" || d.kind === "ldf").sort((a, b) => a.channel.localeCompare(b.channel));
  const diagFiles = ws.dbcFiles.filter((x) => x.kind === "cdd");
  const swcs = await swcPlanOf(ws.projectId);                // one SWC per feature, planned by AI Studio
  const swcFeatures = swcs ? ((await k.detect())?.features ?? []) : [];
  const swcAgent = swcFeatures.includes("swc");             // K-Stack 0204/0205: SWC calls
  const swcKnow = swcAgent && swcFeatures.includes("swc-knowledge");   // K-Stack 0207: SWC rules, service ports, RTE
  const swcCan: SwcAbilities = { knowledge: swcKnow, iohwabPorts: swcKnow && swcFeatures.includes("iohwab-ports"),   // K-Stack 0209
    signals: swcKnow && swcFeatures.includes("swc-signals"), pims: swcKnow && swcFeatures.includes("swc-pim") };
  const stages: AgentStage[] = [
    { name: "Project", what: place ? `Create the K-Stack project in ${place.workspace}, for the device and package, with the licensed BSW modules`
      : "Create the K-Stack project for the device and package, with the licensed BSW modules, in K-Stack's own projects folder", state: "wait", note: "" },
    { name: "Pins and peripherals", what: device?.noMcal ? "Left out: no device data for this package" : "Send the pin and peripheral settings; K-Stack checks every value", state: "wait", note: "" },
    ...netFiles.map((d) => ({ name: `Network ${d.channel}`, what: `Import ${d.name}${d.node ? ` as node ${d.node}` : ""}: messages, signals, PDUs`, state: "wait" as const, note: "" })),
    ...diagFiles.map((d) => ({ name: "Diagnostics", what: `Import the diagnostic description ${d.name}`, state: "wait" as const, note: "" })),
    ...(netFiles.some((d) => d.kind === "dbc") ? [{ name: "Classic CAN", what: "Set CAN FD back to classic CAN where the set-up does not ask for FD (K-Stack turns it on when the chip can do FD)", state: "wait" as const, note: "" }] : []),
    ...(swcs ? [{ name: "Application SWCs", what: `Add ${swcs.components.length} SWC(s), one per feature, with their ports (IoHwAb client ports, network and feature-to-feature ports) and their Init and cyclic MainFunction runnables`
      + (swcAgent ? ", connect them to IoHwAb and to each other" : "") + (swcKnow ? ", kept to K-Stack's SWC rules, with the RTE buckets and OS tasks checked" : "")
      + (swcCan.signals ? ", network signals mapped to their ports" : "") + (swcKnow && diagFiles.length ? ", Dem events and Dcm DIDs connected to their SWC" : "") + "; read them back from K-Stack", state: "wait" as const, note: "" }] : []),
    ...(Object.keys(keep).length ? [{ name: "Your K-Stack edits", what: `Put back the ${Object.keys(keep).length} value(s) you adopted from K-Stack where the network, diagnostics or SWC imports changed them`, state: "wait" as const, note: "" }] : []),
    { name: "Verify", what: "Read every parameter back from K-Stack and compare it with the requirements (databases, LIN description, pin set-up); correct what differs", state: "wait", note: "" },
    { name: "Validate", what: "Check the whole configuration, complete what needs no decision, check again", state: "wait", note: "" },
    ...(baseline ? [{ name: "Baseline", what: "Read the configuration back as it is now, so Sync from K-Stack can tell your own K-Stack edits from this push", state: "wait" as const, note: "" }] : []),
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

  // 0. only the BSW modules this PC's K-Stack licence covers are configured and generated
  const lic = licensedModules(ws.modules, await k.get<LicenseReport>("/api/license").catch(() => null));
  if (!lic.modules.length && lic.left.length) {
    doing("Project", "Checking K-Stack's licence on this PC.");
    fail("Project", `Nothing was configured: ${lic.why}. Renew or activate the licence in K-Stack, then start again.`);
    stop();
    return run;
  }
  ws = { ...ws, modules: lic.modules };
  const unlicensed = lic.left.length ? ` Left out, ${lic.why}: ${lic.left.join(", ")}.` : "";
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
        step("Project", true, `Using ${old.name} in ${old.workspace}.${unlicensed}`);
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
        + (elsewhere && place ? ` The earlier K-Stack project in ${elsewhere} was left as it is.` : "") + unlicensed);
    } catch (e) { fail("Project", e); stop(); return run; }
  }
  let id = run.project.id;

  // 2. the pins and the peripheral settings from the hardware setup
  let linNad = "";
  let sent: SentValue[] = [];                               // what was sent for pins and peripherals, with K-Stack's answer
  let canFd: string[] | null = null;                        // the channels the set-up has as CAN FD; null: not known
  let kn: Knowledge | null = null;                          // K-Stack's device knowledge of the part, when the agent offers it
  let aliases: Record<string, string> = {};                  // AI Studio's pin and channel paths -> K-Stack's
  if (device?.noMcal) {
    const left = ws.modules.filter((m) => MCAL_HARDWARE.includes(m));
    step("Pins and peripherals", true, `Not configured by K-Stack: it has no data for package ${device.package}. Left out: ${left.join(", ") || "no MCAL module"}. Configure the MCAL with the vendor's tool.`);
  } else {
    doing("Pins and peripherals", "Reading the pin and peripheral setup from AI Studio.");
    try {
      doing("Pins and peripherals", `Reading K-Stack's device knowledge of ${run.project.part}${run.project.package ? ` (${run.project.package})` : ""}: pads, their functions, allowed values and limits.`, 0.01);
      kn = await loadKnowledge(k, run.project.part, run.project.package);
      const hw = await sendHardware(k, id, ws.projectId, (f, note) => doing("Pins and peripherals", note, f), kn, keep);
      linNad = hw.linNad;
      sent = hw.sent;
      canFd = hw.canFd;
      aliases = hw.aliases;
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
  // 4b. the application SWCs: one per feature with its ports and runnables (IoHwAb is configured by now,
  // so its service ports are there to connect to), read back from K-Stack
  if (swcs) {
    doing("Application SWCs", "Reading K-Stack's application software.", 0.05);
    try {
      if (swcAgent) {
        const r = await addSwcsByAgent(k, id, swcs, (note, f) => doing("Application SWCs", note, f), swcCan);
        step("Application SWCs", r.ok, r.detail);
      } else {
        const r = await addSwcs(k, run.project, swcs, place, (note, f) => doing("Application SWCs", note, f));
        if (r.project.id !== run.project.id) store()?.setItem(KEY(ws.projectId), r.project.id);
        run.project = r.project;
        id = r.project.id;
        step("Application SWCs", r.ok, r.detail + (/^Added/.test(r.detail) ? " (This K-Stack's agent has no SWC calls: the project file was edited and opened again.)" : ""));
      }
    } catch (e) { fail("Application SWCs", e); stop(); return run; }
  }
  // 4b'. the engineer's adopted K-Stack values: the network, diagnostics and SWC imports above may have replaced them
  if (Object.keys(keep).length) {
    doing("Your K-Stack edits", "Reading the values you adopted from K-Stack.", 0.1);
    try {
      const r = await restoreKept(k, id, keep, (note, f) => doing("Your K-Stack edits", note, f));
      step("Your K-Stack edits", r.refused.length === 0, r.restored.length === 0 && r.refused.length === 0
        ? `All ${r.checked} adopted value(s) are still as you left them in K-Stack.`
        : `${r.restored.length} adopted value(s) put back after the imports (first: ${r.restored[0] ?? "none"})`
          + (r.refused.length ? `; ${r.refused.length} could not be put back (first: ${r.refused[0]}).` : ".")
          + (r.skipped.length ? ` Not put back automatically: ${r.skipped.join(", ")}.` : ""));
    } catch (e) { fail("Your K-Stack edits", e); }
  }
  // 4c. every parameter against the requirements: corrected where K-Stack takes the value, listed where not
  doing("Verify", "Reading the requirements from the project files.", 0.02);
  try {
    const v = await verifyAgainstRequirements(k, id, ws.projectId, sent, (note, fraction) => doing("Verify", note, fraction), keep);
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
  // 5b. the baseline of Sync from K-Stack: K-Stack as this push left it
  if (baseline) {
    doing("Baseline", "Reading the configuration back from K-Stack.", 0.02);
    try {
      const n = await recordPush(k, ws.projectId, id, run.project.modules.length ? run.project.modules : ws.modules, swcAgent,
        run.validation, (note, f) => doing("Baseline", note, f), aliases);
      step("Baseline", true, `${n} value(s) read back and kept as the baseline. Edits you make in K-Stack from now on show up in Sync from K-Stack.`
        + (Object.keys(keep).length ? ` ${Object.keys(keep).length} value(s) you adopted from K-Stack stay K-Stack's.` : ""));
    } catch (e) { fail("Baseline", e); }
  }
  // 6. generate (K-Stack leaves out a module that still has errors, and says so)
  if (generate) {
    doing("Generate", `K-Stack generates the code of ${run.project.modules.length || ws.modules.length} modules. A module that still has errors is left out.`, 0.2);
    try {
      const g = await generateCode(k, run.project, ws, kn);
      run.generated = g.generated;
      step("Generate", g.ok, g.detail);
    } catch (e) { fail("Generate", e); }
  }
  stop();
  return run;
}

/** K-Stack generates the code of the licensed, required modules into the project's generated folder. */
export async function generateCode(k: KStackAgent, project: AgentProject, ws: Pick<ProjectWorkspace, "projectId" | "modules">, kn: Knowledge | null = null):
  Promise<{ generated: AgentGenerate; ok: boolean; detail: string }> {
  const lic = licensedModules(project.modules.length ? project.modules : ws.modules, await k.get<LicenseReport>("/api/license").catch(() => null));
  if (!lic.modules.length && lic.left.length) throw new AgentError(`Nothing was generated: ${lic.why}.`);
  // only what K-Stack generates for this family: a module without a generator would only write an #error
  const req = onlyRequired(lic.modules, await requiredModules(ws.projectId));
  const all = req.modules;
  const without = notGenerated(kn, all);
  const generated = await k.post<AgentGenerate>(`/api/projects/${project.id}/generate`,
    without.length || req.left.length || lic.left.length ? { modules: all.filter((m) => !without.includes(m)) } : {});
  const ok = generated.modules.filter((m) => m.success).length, bad = generated.modules.length - ok;
  return { generated, ok: bad === 0, detail: `${ok} module(s) generated${bad ? `, ${bad} not: ${generated.modules.filter((m) => !m.success).map((m) => m.module).join(", ")}` : ""}. Output: ${generated.output}`
    + (without.length ? ` Not generated: ${without.join(", ")} (K-Stack has no generator for them on ${project.part}).` : "")
    + (req.left.length ? ` Left out, no signal needs them (Required modules): ${req.left.join(", ")}.` : "")
    + (lic.left.length ? ` Left out, ${lic.why}: ${lic.left.join(", ")}.` : "") };
}
