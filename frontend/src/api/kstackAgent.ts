// The KStack Local Agent: K-Stack on the PC the engineer sits at, driven from this page.
//
// The agent is a tray program of the K-Stack installation. It listens on this PC only
// (http://127.0.0.1:5085), answers only this site, and is paired once with a 6-digit code the PC
// shows too. It runs K-Stack's own engine without the K-Stack window, with this PC's licence.
// So the same page works from the team server and from a local installation, and K-Stack is
// always the one of the PC in front of the engineer.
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
export interface AgentRun { project: AgentProject | null; steps: AgentStep[]; validation: AgentValidation | null; generated: AgentGenerate | null }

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
async function sendHardware(k: KStackAgent, id: string, projectId: string): Promise<{ detail: string; ok: boolean; linNad: string }> {
  const r = await fetch(`/api/projects/${projectId}/workspace/agent-ops`);
  if (!r.ok) throw new Error(`The pin and peripheral setup could not be read from the project (${r.status}).`);
  const plan = (await r.json()) as { modules: string[]; operations: AgentOp[]; truncated: boolean; linNad: string };
  let set = 0, refused: string[] = [];
  for (let i = 0; i < plan.operations.length; i += BATCH) {
    const part = plan.operations.slice(i, i + BATCH);
    const out = await k.post<{ results: { index: number; ok: boolean; message?: string }[] }>(`/api/projects/${id}/batch`, { operations: part, stopOnError: false });
    for (const res of out.results ?? []) {
      const op = part[res.index];
      if (!op || op.op === "insert") continue;            // K-Stack refuses an insert of what its own project already has
      if (res.ok) set += 1;
      else if (refused.length < 200) refused.push(`${op.path} / ${op.name}: ${res.message ?? "refused"}`);
    }
  }
  const detail = plan.operations.length === 0 ? "Nothing to send: the project has no pin or peripheral setup yet."
    : `${plan.modules.join(", ")}: ${set} value(s) set${refused.length ? `, ${refused.length} refused by K-Stack (first: ${refused[0]})` : ""}${plan.truncated ? ". The setup is larger than one run sends; the rest is left as K-Stack made it" : ""}.`;
  return { detail, ok: refused.length === 0, linNad: plan.linNad };
}

/** What K-Stack's import leaves open and can be completed without a choice: names that repeat, an address the
 *  LDF gives, a reference with exactly one possible target. Everything else stays for the engineer to check. */
async function complete(k: KStackAgent, id: string, v: AgentValidation, linNad: string): Promise<string[]> {
  const done: string[] = [];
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
  for (const f of v.findings.slice(0, 400)) {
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

/**
 * The project in K-Stack on this PC, from what AI Studio knows: the device and the BSW modules, every
 * network with its database and node, the diagnostic description; then validate and generate.
 * `tell` is called after every step, so the page shows the progress.
 */
export async function buildInKStack(k: KStackAgent, ws: ProjectWorkspace, tell: (run: AgentRun) => void, generate = true, device?: DeviceChoice): Promise<AgentRun> {
  const run: AgentRun = { project: null, steps: [], validation: null, generated: null };
  const step = (name: string, ok: boolean, detail: string) => { run.steps.push({ name, ok, detail }); tell({ ...run, steps: [...run.steps] }); };
  const fail = (name: string, e: unknown) => step(name, false, e instanceof Error ? e.message : String(e));

  // 1. the project: the one made before for this AI Studio project, or a new one
  const known = store()?.getItem(KEY(ws.projectId));
  if (known) {
    try {
      const old = await k.get<AgentProject>(`/api/projects/${known}`);
      // another device or package was chosen since: that needs a new K-Stack project
      const same = !device || (device.noMcal ? !old.part : norm(old.part) === norm(device.part) && (!old.package || norm(old.package) === norm(device.package)));
      if (same) { run.project = old; step("Project", true, `Using ${old.name} in ${old.workspace}.`); }
    }
    catch { store()?.removeItem(KEY(ws.projectId)); }
  }
  if (!run.project) {
    try {
      const ecuNode = ws.dbcFiles.find((d) => d.node)?.node || undefined;
      const made = await k.post<{ project: AgentProject }>("/api/projects", device?.noMcal ? {
        // no device applied: K-Stack has no data for this package, the MCAL is configured by hand
        name: ws.projectName, modules: ws.modules.filter((m) => !MCAL_HARDWARE.includes(m)), ecuNode,
        description: `Created from Karnex AI Studio. Device ${device.part}, package ${device.package}: not in K-Stack's device data, MCAL to be configured by hand.`,
      } : {
        name: ws.projectName, part: device?.part ?? ws.device.part, vendor: device?.vendor ?? ws.device.vendor, family: device?.family ?? ws.device.family,
        package: (device ? device.package : ws.device.package) || undefined,
        modules: ws.modules, ecuNode, description: "Created from Karnex AI Studio",
      });
      run.project = made.project;
      store()?.setItem(KEY(ws.projectId), made.project.id);
      step("Project", true, device?.noMcal
        ? `Created ${made.project.name} without a device (package ${device.package} is not in K-Stack's device data), with ${made.project.modules.length} modules, in ${made.project.workspace}.`
        : `Created ${made.project.name} for ${made.project.part}${made.project.package ? ` (${made.project.package})` : ""} with ${made.project.modules.length} modules, in ${made.project.workspace}.`);
    } catch (e) { fail("Project", e); return run; }
  }
  const id = run.project.id;

  // 2. the pins and the peripheral settings from the hardware setup
  let linNad = "";
  if (device?.noMcal) {
    const left = ws.modules.filter((m) => MCAL_HARDWARE.includes(m));
    step("Pins and peripherals", true, `Not configured by K-Stack: it has no data for package ${device.package}. Left out: ${left.join(", ") || "no MCAL module"}. Configure the MCAL with the vendor's tool.`);
  } else {
    try {
      const hw = await sendHardware(k, id, ws.projectId);
      linNad = hw.linNad;
      step("Pins and peripherals", hw.ok, hw.detail);
    } catch (e) { fail("Pins and peripherals", e); }
  }

  // 3. the networks, each with its database and the node this ECU is
  const nets = ws.dbcFiles.filter((d) => d.kind === "dbc" || d.kind === "ldf").sort((a, b) => a.channel.localeCompare(b.channel));
  for (const d of nets) {
    const name = d.network || d.name.replace(/\.[a-z]+$/i, "");
    try {
      if (run.project.networks?.some((n) => n.name === name)) await k.del(`/api/projects/${id}/networks/${encodeURIComponent(name)}`);
      const out = await k.post<{ log: string[] }>(`/api/projects/${id}/networks`, { name, channel: d.channel, node: d.node || undefined, database: await fileOf(ws.projectId, d) });
      step(`Network ${d.channel}`, true, `${d.name}${d.node ? `, node ${d.node}` : ""}. ${(out.log ?? []).slice(-1)[0] ?? ""}`.trim());
    } catch (e) { fail(`Network ${d.channel}`, e); }
  }
  // 4. diagnostics
  for (const d of ws.dbcFiles.filter((x) => x.kind === "cdd")) {
    try {
      await k.post(`/api/projects/${id}/diagnostics`, { file: await fileOf(ws.projectId, d), node: d.node || undefined });
      step("Diagnostics", true, `${d.name} imported.`);
    } catch (e) { fail("Diagnostics", e); }
  }
  // 5. validate, complete what needs no decision, validate again: what is left is for the engineer
  try {
    run.validation = await k.post<AgentValidation>(`/api/projects/${id}/validate`);
    const first = run.validation;
    const fixed = await complete(k, id, first, linNad);
    if (fixed.length) {
      fixed.forEach((line) => step("Complete the configuration", true, line));
      run.validation = await k.post<AgentValidation>(`/api/projects/${id}/validate`);
    }
    step("Validate", run.validation.errors === 0, `${run.validation.errors} error(s), ${run.validation.warnings} warning(s)`
      + (fixed.length ? ` (before completing: ${first.errors} error(s), ${first.warnings} warning(s)).` : "."));
  } catch (e) { fail("Validate", e); }
  // 6. generate (K-Stack leaves out a module that still has errors, and says so)
  if (generate) {
    try {
      run.generated = await k.post<AgentGenerate>(`/api/projects/${id}/generate`);
      const ok = run.generated.modules.filter((m) => m.success).length, bad = run.generated.modules.length - ok;
      step("Generate", bad === 0, `${ok} module(s) generated${bad ? `, ${bad} not: ${run.generated.modules.filter((m) => !m.success).map((m) => m.module).join(", ")}` : ""}. Output: ${run.generated.output}`);
    } catch (e) { fail("Generate", e); }
  }
  tell({ ...run, steps: [...run.steps] });
  return run;
}
