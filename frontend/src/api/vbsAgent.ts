// VbsAgent: Karnex VBS's (VEH-SIM's) own agent on the bench PC, called straight from this page.
//
// VbsAgent.exe listens on this PC only (http://127.0.0.1:5087). For the hosted site it answers listed web origins
// (%LOCALAPPDATA%\KarnexVbs\agent.json `allowedOrigins`) and is paired once with a 6-digit code the PC shows too,
// the same way as K-Flash's agent (kflashAgent.ts). The token lives only in this browser (localStorage) and is
// never sent to the studio's server. Contract: docs/vbs/VbsAgent-Browser-Access.md (VbsAgent API v1).
//
// NOTE: the VEH-SIM team has not implemented this contract yet. A VbsAgent of today answers every browser request
// with 403 "Browser requests are not accepted." (or the browser blocks it for lack of CORS headers): the page reads
// that as "too old for browser access" and falls back to the Karnex Bench Bridge (vbsTransport.ts).
import type { VbsEnvelope, VbsTransport } from "./vbsTransport";

export const VBSAGENT_BASE = "http://127.0.0.1:5087";
export const VBSAGENT_TOKEN = "karnex.vbsagent.token";
export const VBSAGENT_CONFIG = "%LOCALAPPDATA%\\KarnexVbs\\agent.json";
const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

export interface VbsAgentLicense { valid?: boolean; status?: string; edition?: string; expiry?: string; daysRemaining?: number; headline?: string }
export interface VbsAgentHello {
  product: string; agent?: string; version: string; automationVersion?: string; api: number; paired: boolean;
  licensed?: boolean; license?: VbsAgentLicense; gui?: { running?: boolean };
}
/** not-running: nothing answered (not started, or an old agent the browser blocked); too-old: an agent without browser access. */
export type VbsAgentStatus = "not-running" | "too-old" | "origin-not-allowed" | "not-paired" | "paired";

export class VbsAgentError extends Error {
  status: number; code: string; hint: string; body: unknown;
  constructor(status: number, body: unknown) {
    const b = (body && typeof body === "object" ? body : {}) as { error?: { code?: string; message?: string; hint?: string } | string; code?: string };
    const e = typeof b.error === "object" && b.error ? b.error : { code: b.code, message: typeof b.error === "string" ? b.error : undefined };
    const code = e.code ?? (status === 401 ? "not_paired" : "");
    super(vbsAgentText(code, e.message ?? "") || e.message || `VBS agent: HTTP ${status}`);
    this.status = status; this.code = code; this.hint = (e as { hint?: string }).hint ?? ""; this.body = body;
  }
}

/** What to tell the engineer for the contract's error codes ("" when the agent's own message should stand). */
export function vbsAgentText(code: string, message = ""): string {
  switch (code) {
    case "origin_not_allowed": return `VEH-SIM's agent does not accept this site yet: add its address to allowedOrigins in ${VBSAGENT_CONFIG} and restart VEH-SIM's agent.`;
    case "forbidden": return /browser/i.test(message) || !message
      ? "This VEH-SIM agent is too old for browser access: update VEH-SIM, or install the Karnex Bench Bridge."
      : "";
    case "not_paired": return "This browser is not paired with VEH-SIM's agent (any more). Pair again.";
    case "pairing_pending": return "Another pairing window is open on the PC. Answer it there first.";
    case "rate_limited": return "Too many pairing attempts. Wait a minute and try again.";
    default: return "";
  }
}

/** The agent.json line that lets this site in. */
export function allowLine(origin = typeof window !== "undefined" ? window.location.origin : ""): string {
  return `"allowedOrigins": ["${origin}"]`;
}

async function sha256Hex(b64: string): Promise<string> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return "";
  const h = await subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(h)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

export class VbsAgent implements VbsTransport {
  kind = "agent" as const;
  token: string | null;
  constructor(readonly base = VBSAGENT_BASE, readonly client = "Karnex AI Studio") {
    this.token = store()?.getItem(VBSAGENT_TOKEN) ?? null;
  }

  forgetToken() { this.token = null; store()?.removeItem(VBSAGENT_TOKEN); }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    // targetAddressSpace: Chrome and Edge ask the user once to let this site reach the PC itself
    const r = await fetch(this.base + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), targetAddressSpace: "loopback",
    } as RequestInit);
    const text = await r.text();
    let data: unknown = null;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    if (!r.ok) {
      if (r.status === 401) this.forgetToken();
      throw new VbsAgentError(r.status, data);
    }
    return data as T;
  }

  /** /api/hello and what it means for this page. */
  async status(): Promise<{ status: VbsAgentStatus; hello: VbsAgentHello | null; error?: VbsAgentError }> {
    let hello: VbsAgentHello;
    try {
      hello = await this.request<VbsAgentHello>("GET", "/api/hello");
    } catch (e) {
      if (!(e instanceof VbsAgentError)) return { status: "not-running", hello: null };
      return { status: e.code === "origin_not_allowed" ? "origin-not-allowed" : "too-old", hello: null, error: e };
    }
    if (!hello || typeof hello !== "object" || !(Number(hello.api) >= 1)) return { status: "too-old", hello: null };
    if (!hello.paired && this.token) this.forgetToken();
    return { status: hello.paired && this.token ? "paired" : "not-paired", hello };
  }

  /** The PC shows a dialog with the same 6-digit code; Allow there gives this page its token. */
  async pair(showCode: (code: string) => void, wait = 1000, tries = 150): Promise<void> {
    const start = await this.request<{ pairingId: string; code: string }>("POST", "/api/pair", { client: this.client });
    showCode(start.code);
    for (let i = 0; i < tries; i++) {
      await new Promise((res) => setTimeout(res, wait));
      const s = await this.request<{ status: string; token?: string }>("GET", `/api/pair/${encodeURIComponent(start.pairingId)}`);
      if (s.status === "pending") continue;
      if (s.status === "approved" && s.token) {
        this.token = s.token;
        store()?.setItem(VBSAGENT_TOKEN, s.token);
        return;
      }
      if (s.status === "denied") throw new Error("The pairing was refused on the PC.");
      throw new Error("The pairing was not confirmed in time. Try again.");
    }
    throw new Error("The pairing was not confirmed in time. Try again.");
  }

  /** Forget this PC: the agent drops the token, this browser too (even when the agent cannot be reached). */
  async forget(): Promise<void> {
    try { await this.request("DELETE", "/api/pair"); } catch { /* forgotten here anyway */ }
    this.forgetToken();
  }

  async call<T>(tool: string, args: Record<string, unknown> = {}): Promise<VbsEnvelope<T>> {
    try {
      const data = await this.request<VbsEnvelope<T>>("POST", `/tools/${encodeURIComponent(tool)}`, args);
      return { ...data, tool, via: "agent" };
    } catch (e) {
      if (e instanceof VbsAgentError) {
        const b = e.body as Partial<VbsEnvelope<T>> | null;
        if (b && typeof b === "object" && "ok" in b && b.error) return { ...(b as VbsEnvelope<T>), tool, via: "agent" };
        return { ok: false, tool, via: "agent", error: { code: e.code || "internal_error", message: e.message, hint: e.hint } };
      }
      return { ok: false, tool, via: "agent", error: { code: "unreachable", message: "VEH-SIM's agent is not running on this PC.", hint: "Start VEH-SIM (VbsAgent) on the bench PC." } };
    }
  }

  async tools(): Promise<unknown> { return this.request("GET", "/tools"); }

  /** Writes the bench files into `folder` on the PC (the agent asks on the PC before its first write there). */
  async files(folder: string, files: { path: string; base64: string }[]): Promise<{ folder: string; written: string[]; kept: string[]; refused: { path: string; reason: string }[] }> {
    const body = { folder, files: await Promise.all(files.map(async (f) => ({ path: f.path, contentBase64: f.base64, sha256: await sha256Hex(f.base64) }))) };
    const r = await this.request<{ written?: string[]; kept?: string[]; refused?: { path: string; reason: string }[] }>("POST", "/api/files", body);
    return { folder, written: r.written ?? [], kept: r.kept ?? [], refused: r.refused ?? [] };
  }
}
