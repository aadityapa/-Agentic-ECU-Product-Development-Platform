// Karnex VBS (VEH-SIM) from the page. Three routes behind one interface (VbsTransport):
//  - backend: AI Studio runs on the bench PC and reaches `vbs serve` itself (POST /api/test-env/vbs/call);
//  - agent:   the hosted site calls VEH-SIM's own agent (VbsAgent, http://127.0.0.1:5087) straight from the browser,
//             paired like K-Flash (vbsAgent.ts; contract docs/vbs/VbsAgent-Browser-Access.md, not in VbsAgent yet);
//  - bridge:  fallback when VbsAgent is too old or absent: the Karnex Bench Bridge on the PC
//             (http://127.0.0.1:5088, tools/bench_bridge), which forwards to vbs serve without an Origin header.
// The backend builds the project_create arguments and the update plan; the page only carries the calls through
// the agent or the bridge and reports the answers back.
import { testEnvClient, type VbsPlan, type VbsReport, type VbsResult } from "./testEnvClient";
import { VbsAgent, type VbsAgentHello, type VbsAgentStatus } from "./vbsAgent";

export interface VbsErrorBody { code: string; message: string; hint?: string; details?: unknown }
export interface VbsEnvelope<T = unknown> { ok: boolean; tool: string; result?: T; error?: VbsErrorBody | null; via?: string }

export class VbsCallError extends Error {
  constructor(readonly tool: string, readonly code: string, message: string, readonly hint = "") { super(message); }
}

export interface VbsTransport {
  kind: "backend" | "bridge" | "agent";
  call<T = unknown>(tool: string, args?: Record<string, unknown>): Promise<VbsEnvelope<T>>;
}

export function unwrap<T>(env: VbsEnvelope<T>): T {
  if (env.ok) return env.result as T;
  const e = env.error ?? { code: "internal_error", message: "VBS gave no answer." };
  throw new VbsCallError(env.tool, e.code, e.message, e.hint ?? "");
}

export const backendTransport = (): VbsTransport => ({
  kind: "backend",
  async call<T>(tool: string, args: Record<string, unknown> = {}) {
    const r = await fetch("/api/test-env/vbs/call", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, arguments: args }) });
    const data = await r.json().catch(() => null);
    if (!r.ok) {
      const msg = data && typeof data.detail === "string" ? data.detail : r.statusText;
      return { ok: false, tool, error: { code: r.status === 404 ? "not_found" : "conflict", message: msg } } as VbsEnvelope<T>;
    }
    return data as VbsEnvelope<T>;
  },
});

// ------------------------------------------------------------------ the Karnex Bench Bridge
const TOKEN = "karnex.benchbridge.token";
const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

export interface BridgeHello { product: string; version: string; api: number; paired: boolean; vbs: { reachable: boolean; via: string; port: number } }
export type BridgeStatus = "not-installed" | "not-paired" | "vbs-down" | "paired";

export class BenchBridge implements VbsTransport {
  kind = "bridge" as const;
  token: string | null;
  constructor(readonly base = "http://127.0.0.1:5088") { this.token = store()?.getItem(TOKEN) ?? null; }

  private async raw(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    // targetAddressSpace: Chrome and Edge ask once to let this site reach the PC itself
    const res = await fetch(this.base + path, { method: init.method ?? "GET", headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body), targetAddressSpace: "loopback" } as RequestInit);
    if (res.status === 401) { this.token = null; store()?.removeItem(TOKEN); }
    return res;
  }

  async hello(): Promise<BridgeHello | null> {
    try {
      const r = await this.raw("/api/hello");
      return r.ok ? ((await r.json()) as BridgeHello) : null;
    } catch {
      return null;
    }
  }

  async status(): Promise<{ status: BridgeStatus; hello: BridgeHello | null }> {
    const hello = await this.hello();
    if (!hello) return { status: "not-installed", hello };
    if (!hello.paired) return { status: "not-paired", hello };
    return { status: hello.vbs?.reachable ? "paired" : "vbs-down", hello };
  }

  /** The PC shows a dialog with the same 6-digit code; Yes there gives this page its token. */
  async pair(showCode: (code: string) => void, wait = 1000, tries = 150): Promise<void> {
    const r = await this.raw("/api/pair", { method: "POST", body: { client: "Karnex AI Studio" } });
    if (!r.ok) throw new Error("The Bench Bridge refused this page (is this site on its list?).");
    const start = (await r.json()) as { pairingId: string; code: string };
    showCode(start.code);
    for (let i = 0; i < tries; i++) {
      await new Promise((res) => setTimeout(res, wait));
      const s = (await (await this.raw(`/api/pair/${start.pairingId}`)).json()) as { status: string; token?: string };
      if (s.status === "pending") continue;
      if (s.status !== "approved" || !s.token) throw new Error(s.status === "denied" ? "The pairing was refused on the PC." : "The pairing was not confirmed in time. Try again.");
      this.token = s.token;
      store()?.setItem(TOKEN, s.token);
      return;
    }
    throw new Error("The pairing was not confirmed in time. Try again.");
  }

  async call<T>(tool: string, args: Record<string, unknown> = {}): Promise<VbsEnvelope<T>> {
    let r: Response;
    try {
      r = await this.raw(`/vbs/tools/${encodeURIComponent(tool)}`, { method: "POST", body: args });
    } catch {
      return { ok: false, tool, error: { code: "unreachable", message: "The Karnex Bench Bridge is not running on this PC.", hint: "Run tools\\setup-bench-bridge.bat on the bench PC." } };
    }
    const data = await r.json().catch(() => null);
    if (data && typeof data === "object" && "ok" in data) return { ...(data as VbsEnvelope<T>), tool, via: "bridge" };
    if (r.status === 401) return { ok: false, tool, error: { code: "not_paired", message: "Pair this page with the Karnex Bench Bridge first." } };
    return { ok: false, tool, error: { code: "internal_error", message: `The bridge answered ${r.status}.` } };
  }

  /** Writes the bench files on the PC; the bridge picks the folder (<root>/<project>/05_TestEnv/VEH-SIM). */
  async files(project: string, files: { path: string; base64: string }[]): Promise<{ folder: string; written: string[]; kept: string[]; refused: string[] }> {
    const r = await this.raw("/files", { method: "POST", body: { project, files } });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data?.ok) throw new Error(data?.error?.message ?? `The bridge answered ${r.status}.`);
    return data;
  }
}

/** The backend when it reaches VBS itself (studio on the bench PC), else the Bench Bridge from the browser. */
export function pickTransport(reachable: boolean, bridge: BenchBridge): VbsTransport {
  return reachable ? backendTransport() : bridge;
}

/** Runs a plan the backend made, in the same order as the backend's run_ops. */
export async function runPlan(t: VbsTransport, plan: VbsPlan): Promise<VbsResult[]> {
  const out: VbsResult[] = [];
  const one = async (tool: string, args: Record<string, unknown>, key = "", why = "") => {
    const env = await t.call(tool, args);
    const r: VbsResult = { tool, key, why, ok: !!env.ok, via: t.kind, result: env.result, error: env.error ?? null };
    out.push(r);
    return r;
  };
  for (const o of plan.ops) {
    const r = await one(o.tool, o.arguments, o.key, o.why);
    if (o.tool === "project_create" && !r.ok) return out;
  }
  for (const o of plan.after) await one(o.tool, o.arguments, o.key, o.why);
  if (plan.reloadGui && plan.project) {
    const st = await t.call<{ project?: string; openProject?: string }>("gui_status", {});
    const open = st.ok ? String(st.result?.project ?? st.result?.openProject ?? "") : "";
    if (open && open.toLowerCase() === plan.project.toLowerCase()) await one("gui_open_project", { project: plan.project, reload: true }, "", "reload in the VBS window");
  }
  return out;
}

export type PageRoute = "agent" | "bridge" | "none";
export interface RouteChoice {
  route: PageRoute; agent: VbsAgentStatus; agentHello: VbsAgentHello | null; agentError: string;
  bridge: BridgeStatus | null; bridgeHello: BridgeHello | null;
}

/** Hosted site: VbsAgent first (it answers /api/hello with api >= 1); when it is old, absent or refuses this site,
 *  the Bench Bridge as before. "none": neither can be used yet (the card shows how to set one up). */
export async function chooseRoute(agent: VbsAgent, bridge: BenchBridge): Promise<RouteChoice> {
  const a = await agent.status();
  const base = { agent: a.status, agentHello: a.hello, agentError: a.error?.message ?? "" };
  if (a.status === "paired" || a.status === "not-paired") return { ...base, route: "agent", bridge: null, bridgeHello: null };
  const b = await bridge.status();
  return { ...base, route: b.status === "not-installed" ? "none" : "bridge", bridge: b.status, bridgeHello: b.hello };
}

/** Hosted route: files through the agent (into `folder`) or the bridge (it picks the folder), then project_get,
 *  the backend's plan, the calls, and the record. */
export async function createThroughBridge(projectId: string, t: BenchBridge | VbsAgent, folder = "") {
  const bundle = await testEnvClient.vbsBundle(projectId);
  const written = t instanceof VbsAgent
    ? await t.files(folder, bundle.files)
    : await t.files(bundle.project, bundle.files);
  const sep = written.folder.includes("\\") ? "\\" : "/";
  const kvbs = written.folder.replace(/[\\/]+$/, "") + sep + bundle.kvbs;
  const got = await t.call<Record<string, unknown>>("project_get", { project: kvbs, detail: "full" });
  if (!got.ok && got.error?.code !== "not_found") unwrap(got);
  const plan = await testEnvClient.vbsPlan(projectId, { action: "project", folder: written.folder, current: got.ok ? (got.result ?? {}) : null });
  const results = await runPlan(t, plan);
  const rec = await testEnvClient.vbsRecord(projectId, "project", results);
  return { ...rec, results, plan, files: written };
}

export async function mapHardwareThroughBridge(projectId: string, t: BenchBridge | VbsAgent) {
  const plan = await testEnvClient.vbsPlan(projectId, { action: "hardware" });
  const results = await runPlan(t, { ...plan, reloadGui: true });
  return { ...(await testEnvClient.vbsRecord(projectId, "hardware", results)), results, plan };
}

export interface SmokeSignal { network: string; message: string; signal: string; value: number }

/** Sets one panel signal in the running simulation and reads it back. */
export async function smokeCheck(t: VbsTransport, s: SmokeSignal): Promise<{ ok: boolean; read: number | null; text: string }> {
  unwrap(await t.call("simulation_set_signal", { network: s.network, message: s.message, signal: s.signal, value: s.value }));
  const res = unwrap(await t.call<unknown>("simulation_read_signals", { signals: [{ network: s.network, message: s.message, signal: s.signal }] }));
  const read = findValue(res, s.signal);
  const ok = read !== null && Math.abs(read - s.value) <= Math.max(1e-6, Math.abs(s.value) * 0.01);
  return { ok, read, text: ok ? `${s.signal} set to ${s.value} and read back ${read}.` : `${s.signal} set to ${s.value}, read back ${read ?? "nothing"}.` };
}

function findValue(x: unknown, signal: string): number | null {
  if (Array.isArray(x)) {
    for (const i of x) { const v = findValue(i, signal); if (v !== null) return v; }
    return null;
  }
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    if ((o.signal === signal || o.name === signal) && typeof (o.value ?? o.physical) === "number") return (o.value ?? o.physical) as number;
    if (typeof o[signal] === "number") return o[signal] as number;
    for (const v of Object.values(o)) { const f = findValue(v, signal); if (f !== null) return f; }
  }
  return null;
}

/** project_validate's report, read as the backend's vbs_project.report_of reads it. TODO(VBS): confirm the key names. */
export function reportOf(result: unknown): VbsReport {
  const r = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  const rep = (r.validation ?? r.startValidation ?? r.report ?? r) as Record<string, unknown>;
  type Raw = Record<string, unknown> | string;
  const norm = (i: Raw, sev: string) => typeof i === "string"
    ? { severity: sev, code: "", message: i, where: "" }
    : { severity: String(i.severity ?? i.level ?? sev).toLowerCase(), code: String(i.code ?? i.id ?? ""), message: String(i.message ?? i.text ?? ""), where: String(i.where ?? i.path ?? i.item ?? "") };
  let items: ReturnType<typeof norm>[];
  if (Array.isArray(rep.errors) || Array.isArray(rep.warnings)) {
    items = [...((rep.errors as Raw[] | undefined) ?? []).map((e) => ({ ...norm(e, "error"), severity: "error" })),
      ...((rep.warnings as Raw[] | undefined) ?? []).map((w) => ({ ...norm(w, "warning"), severity: "warning" }))];
  } else {
    items = (((rep.issues ?? rep.items ?? rep.findings) as Raw[] | undefined) ?? []).map((i) => norm(i, "info"));
  }
  const errors = items.filter((i) => i.severity.startsWith("err")).length;
  const warnings = items.filter((i) => i.severity.startsWith("warn")).length;
  const ok = typeof rep.ok === "boolean" ? rep.ok : typeof rep.valid === "boolean" ? rep.valid : errors === 0;
  return { ok, errors, warnings, items: items.slice(0, 200) };
}
