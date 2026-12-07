// The K-Flash Local Agent: K-Flash on the PC the engineer sits at, driven from this page.
//
// KFlash.Agent.exe is a tray program of the K-Flash installation. It listens on this PC only
// (http://127.0.0.1:5086), answers only listed web origins, and is paired once with a 6-digit code
// the PC shows too (same approach as the K-Stack agent, kstackAgent.ts). It flashes ECUs through
// their bootloader over CAN, CAN FD and LIN (UDS, ISO 14229) with Vector, PEAK, Kvaser or the
// built-in Virtual bus (a simulated ECU).
//
// Rules (K-Flash AI_Studio_Guide.md):
//  * never start a flash on our own: preflight, show the plan, and start only after the engineer
//    confirms it, sending the plan's planHash and their name (confirmedBy);
//  * 409 plan_changed: run preflight again and ask again, never retry with a new hash by ourselves;
//  * show warnings and problems word for word; canStart false: do not offer the flash;
//  * the pairing token lives only in this browser (localStorage) and is never sent anywhere else.

export const KFLASH_BASE = "http://127.0.0.1:5086";
export const KFLASH_TOKEN = "kflash.agent.token";
const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

export interface KFlashHello {
  product: string; agent?: string; version: string; api: number; paired: boolean; licensed: boolean;
  license?: { headline?: string; message?: string; enforced?: boolean }; features?: string[]; port?: number;
}
export interface KFlashChannel {
  displayName: string; hardwareOem: string; hwType?: string; hardwareIndex?: number; hardwareChannelId: number;
  channelIndex?: number; serialNumber?: string; supportsCan?: boolean; supportsFd?: boolean; supportsLin?: boolean; transceiver?: string;
}
export interface KFlashVendor { vendor: string; available: boolean; error?: string | null; channels: KFlashChannel[] }
export interface KFlashProjectSummary {
  id: string; name: string; file?: string; folder?: string; open?: boolean; connected?: boolean; busy?: boolean;
  hardware?: string; mode?: string; flashFiles?: number; steps?: number; modified?: string;
}
export type KFlashMode = "CAN" | "CANFD" | "LIN";
export interface KFlashNetwork {
  hardwareOem?: string; hardwareChannelId?: number; serialNumber?: string; mode?: KFlashMode;
  baud?: number; dataBaud?: number; linBaudRate?: number; channel?: string; [key: string]: unknown;
}
export interface KFlashDiagnostic {
  interface?: string; txId?: string; rxId?: string; functionalId?: string; txDataLength?: number; brs?: boolean;
  p2Ms?: number; p2StarMs?: number; paddingEnabled?: boolean; paddingByte?: string; linNad?: number; [key: string]: unknown;
}
export interface KFlashSecurity { dll?: string | null; variant?: string; options?: string; dllFound?: boolean }
export interface KFlashSegment { index: number; address: string; end?: string; size: number; crc32: string; source?: string }
export interface KFlashImage {
  loaded?: boolean; format?: string; totalBytes?: number; startAddress?: string; endAddress?: string;
  signatureLength?: number; segments: KFlashSegment[]; error?: string | null;
}
export interface KFlashFile { index: number; fileName: string; path?: string; format?: string; baseAddress?: string; exists?: boolean; bytes?: number }
export interface KFlashStep {
  stepIndex?: number; name: string; actionType: string; actionCommand: string; expectedResult: string;
  isMandatory?: boolean; enabled?: boolean; forEachSegment?: boolean; timeoutMs?: number; retries?: number;
  suppressResponse?: boolean; functional?: boolean; delayAfterMs?: number; comment?: string;
}
export interface KFlashSequence { name?: string; steps: KFlashStep[] }
export interface KFlashProject {
  id: string; name: string; file?: string; folder?: string; connected?: boolean; busy?: boolean;
  network?: KFlashNetwork; diagnostic?: KFlashDiagnostic; security?: KFlashSecurity;
  files?: KFlashFile[]; image?: KFlashImage; sequence?: KFlashSequence;
}
export interface KFlashPlanRequest {
  stepIndex: number; name: string; actionType: string; segment?: number; region?: string;
  request: string; expectedResult: string; functional?: boolean; mandatory?: boolean;
}
export interface KFlashPlan {
  planHash: string; canStart: boolean; problems: string[]; warnings: string[];
  channel?: string; transport?: string; txId?: string; rxId?: string; securityDll?: string | null;
  image?: { totalBytes?: number; segments: KFlashSegment[] }; stepsEnabled?: number; transferBytes?: number;
  requests: KFlashPlanRequest[];
}
export interface KFlashProgress {
  percent: number; bytesDone?: number; bytesTotal?: number; stepsDone?: number; stepsTotal?: number;
  kBps?: number; etaSeconds?: number; currentStep?: number | null; currentStepName?: string | null; segment?: number;
}
export interface KFlashStepResult {
  stepIndex: number; name: string; actionType?: string; segment?: number; verdict: string;
  elapsedMs?: number; request?: string; response?: string; message?: string | null;
}
export type KFlashJobState = "Running" | "Passed" | "Failed" | "Aborted";
export interface KFlashJob {
  id: string; projectId: string; projectName?: string; state: KFlashJobState; planHash?: string; confirmedBy?: string;
  startedAt?: string; finishedAt?: string | null; elapsedSeconds?: number; error?: string | null; channel?: string;
  progress?: KFlashProgress; steps?: KFlashStepResult[]; reportFile?: string; traceFile?: string;
}
export interface KFlashEvent { id?: number; type: string; data: any; polled?: boolean } // eslint-disable-line @typescript-eslint/no-explicit-any
export interface KFlashFilePayload { fileName: string; contentBase64: string }

/** An error of the agent: `error` is a sentence to show, `code` and `field` say what to fix. */
export class KFlashError extends Error {
  status: number; code?: string; field?: string; body: unknown;
  constructor(status: number, body: unknown) {
    const b = (body && typeof body === "object" ? body : {}) as { error?: string; code?: string; field?: string };
    super(b.error || `K-Flash agent: HTTP ${status}`);
    this.status = status; this.code = b.code; this.field = b.field; this.body = body;
  }
}

/** What to tell the engineer for the error codes the guide names (null: show the error as is). */
export function adviceFor(e: unknown): string | null {
  if (!(e instanceof KFlashError)) return null;
  switch (e.code) {
    case "no_license": return "K-Flash is not licensed on this PC.";
    case "not_paired": return "This browser is not paired with K-Flash any more. Pair again.";
    case "origin_not_allowed": return "K-Flash does not accept this site yet: add its address to allowedOrigins in %LOCALAPPDATA%\\KarnexKFlash\\agent.json and restart the K-Flash agent.";
    case "pairing_pending": return "Another pairing window is open on the PC. Answer it there first.";
    case "channel_in_use": return "The interface is used by another program (the K-Flash window or kflash.exe). Disconnect it there first.";
    case "connect_failed": return "The interface could not be opened: driver missing, interface unplugged or wrong channel.";
    case "connected": return "Disconnect the project before changing network or diagnostic settings.";
    case "busy": return "A flash is running on this project. Wait until it ends.";
    case "plan_changed": return "The project changed after the plan was shown. Check the new plan and confirm again.";
    case "not_owner": return "Only the page that started the flash can abort it (the K-Flash tray can always abort).";
    default: return null;
  }
}

export class KFlashAgent {
  token: string | null;
  constructor(readonly base = KFLASH_BASE, readonly client = "Karnex AI Studio") {
    this.token = store()?.getItem(KFLASH_TOKEN) ?? null;
  }

  async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    // targetAddressSpace: Chrome and Edge ask the user once to let this site reach the PC itself
    const r = await fetch(this.base + path, {
      method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body), targetAddressSpace: "loopback",
    } as RequestInit);
    const text = await r.text();
    let data: unknown = null;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    if (!r.ok) {
      if (r.status === 401) this.forgetToken();
      throw new KFlashError(r.status, data);
    }
    return data as T;
  }
  get<T>(path: string) { return this.request<T>("GET", path); }
  post<T>(path: string, body: unknown = {}) { return this.request<T>("POST", path, body); }
  put<T>(path: string, body: unknown) { return this.request<T>("PUT", path, body); }
  patch<T>(path: string, body: unknown) { return this.request<T>("PATCH", path, body); }
  del<T>(path: string) { return this.request<T>("DELETE", path); }

  forgetToken() { this.token = null; store()?.removeItem(KFLASH_TOKEN); }

  /** The agent's hello, or null: not installed, not running, or the browser blocked local network access. */
  async detect(): Promise<KFlashHello | null> {
    try { return await this.get<KFlashHello>("/api/hello"); } catch { return null; }
  }

  /** Starts the agent through kflash://start (registered by the K-Flash setup). */
  launch() { window.location.href = "kflash://start"; }

  /** Pairs this browser: onCode shows the 6-digit code; the engineer clicks Allow on the PC for the same code. */
  async pair(onCode: (code: string) => void, { timeoutMs = 5 * 60 * 1000, pollMs = 1000 } = {}): Promise<void> {
    const { pairingId, code } = await this.post<{ pairingId: string; code: string }>("/api/pair", { client: this.client });
    onCode(code);
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await new Promise((res) => setTimeout(res, pollMs));
      const s = await this.get<{ status: string; token?: string }>(`/api/pair/${encodeURIComponent(pairingId)}`);
      if (s.status === "approved" && s.token) {
        this.token = s.token;
        store()?.setItem(KFLASH_TOKEN, s.token);
        return;
      }
      if (s.status === "denied" || s.status === "expired") throw new KFlashError(403, { error: `Pairing ${s.status} on the PC.`, code: `pairing_${s.status}` });
    }
    throw new KFlashError(408, { error: "Pairing timed out.", code: "pairing_timeout" });
  }

  /** A File from an <input type=file> as {fileName, contentBase64}. */
  static async file(f: File | Blob, name?: string): Promise<KFlashFilePayload> {
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { fileName: name ?? (f as File).name ?? "file.bin", contentBase64: btoa(bin) };
  }

  // ------------------------------------------------------------------ the common calls
  private p(id: string) { return `/api/projects/${encodeURIComponent(id)}`; }
  channels() { return this.get<KFlashVendor[]>("/api/hardware/channels"); }
  projects() { return this.get<KFlashProjectSummary[]>("/api/projects"); }
  async createProject(body: { name: string; template?: "uds-default" | "empty"; network?: KFlashNetwork; diagnostic?: KFlashDiagnostic }) {
    const r = await this.post<{ project?: KFlashProject } & KFlashProject>("/api/projects", body);
    return (r.project ?? r) as KFlashProject;
  }
  openProject(path: string) { return this.post<KFlashProject>("/api/projects/open", { path }); }
  project(id: string) { return this.get<KFlashProject>(this.p(id)); }
  setNetwork(id: string, body: KFlashNetwork) { return this.put<KFlashNetwork>(`${this.p(id)}/network`, body); }
  setDiagnostic(id: string, body: KFlashDiagnostic) { return this.put<KFlashDiagnostic>(`${this.p(id)}/diagnostic`, body); }
  async setSecurity(id: string, body: { variant?: string; options?: string; dll?: string }, dll?: File) {
    return this.put<KFlashSecurity>(`${this.p(id)}/security`, dll ? { ...body, file: await KFlashAgent.file(dll) } : body);
  }
  async addFile(id: string, file: File, { baseAddress, replace }: { baseAddress?: string; replace?: boolean } = {}) {
    return this.post<{ files: KFlashFile[]; image: KFlashImage }>(`${this.p(id)}/files`, { file: await KFlashAgent.file(file), baseAddress, replace });
  }
  removeFile(id: string, n: number) { return this.del<{ files: KFlashFile[]; image: KFlashImage }>(`${this.p(id)}/files/${n}`); }
  sequence(id: string) { return this.get<KFlashSequence>(`${this.p(id)}/sequence`); }
  /** Replaces the whole sequence (K-Flash checks every step and answers 400 with the field on a bad one). */
  setSequence(id: string, seq: KFlashSequence) { return this.put<KFlashSequence>(`${this.p(id)}/sequence`, seq); }
  patchStep(id: string, n: number, step: Partial<KFlashStep>) { return this.patch<KFlashSequence>(`${this.p(id)}/sequence/steps/${n}`, step); }
  defaultSequence(id: string) { return this.post<KFlashSequence>(`${this.p(id)}/sequence/default`); }
  async importSequence(id: string, xml: File) { return this.post<KFlashSequence>(`${this.p(id)}/sequence/import`, { file: await KFlashAgent.file(xml) }); }
  disconnect(id: string) { return this.post(`${this.p(id)}/disconnect`); }
  /** The dry run: nothing is sent to the ECU. */
  preflight(id: string) { return this.post<KFlashPlan>(`${this.p(id)}/flash/preflight`); }

  /**
   * Starts a flash with the plan the engineer confirmed. Never call this from an automated step:
   * pass the planHash of the plan the engineer saw and the name they typed.
   */
  startFlash(id: string, planHash: string, confirmedBy: string) {
    if (!planHash || !confirmedBy.trim()) throw new KFlashError(400, { error: "A flash needs the confirmed plan and the engineer's name.", code: "invalid" });
    return this.post<{ jobId: string; state: KFlashJobState }>(`${this.p(id)}/flash-jobs`, { planHash, confirmedBy: confirmedBy.trim() });
  }
  job(jobId: string) { return this.get<KFlashJob>(`/api/flash-jobs/${encodeURIComponent(jobId)}`); }
  jobs(projectId?: string) { return this.get<KFlashJob[]>(`/api/flash-jobs${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`); }
  abort(jobId: string) { return this.post(`/api/flash-jobs/${encodeURIComponent(jobId)}/abort`); }
  /** The saved report (JSON) or the bus trace (.asc) of a job, as a Blob to save. */
  async download(jobId: string, what: "report" | "trace"): Promise<Blob> {
    const headers: Record<string, string> = this.token ? { Authorization: `Bearer ${this.token}` } : {};
    const r = await fetch(`${this.base}/api/flash-jobs/${encodeURIComponent(jobId)}/${what}`, { headers, targetAddressSpace: "loopback" } as RequestInit);
    if (!r.ok) throw new KFlashError(r.status, await r.json().catch(() => null));
    return r.blob();
  }

  /**
   * Live events of a flash job: Server-Sent Events read with fetch (so the Bearer token is sent),
   * resumed with Last-Event-ID after a dropped connection, polling after three failures.
   * Resolves with the finished job.
   */
  async watchJob(jobId: string, onEvent: (ev: KFlashEvent) => void, { signal, pollMs = 1000 }: { signal?: AbortSignal; pollMs?: number } = {}): Promise<KFlashJob> {
    let lastId: number | null = null, finished = false, failures = 0;
    const wait = () => new Promise((res) => setTimeout(res, pollMs));
    while (!finished && !signal?.aborted) {
      try {
        const headers: Record<string, string> = { Authorization: `Bearer ${this.token ?? ""}` };
        if (lastId != null) headers["Last-Event-ID"] = String(lastId);
        const r = await fetch(`${this.base}/api/flash-jobs/${encodeURIComponent(jobId)}/events`, { headers, signal, targetAddressSpace: "loopback" } as RequestInit);
        if (!r.ok) throw new KFlashError(r.status, await r.json().catch(() => null));
        if (!r.body) throw new Error("no stream");
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const ev = parseSse(buf.slice(0, i));
            buf = buf.slice(i + 2);
            if (!ev) continue;
            if (ev.id != null) lastId = ev.id;
            onEvent(ev);
            if (ev.type === "job.finished") finished = true;
          }
          if (finished) { try { await reader.cancel(); } catch { /* closed */ } break; }
        }
        failures = 0;
        if (!finished) { const j = await this.job(jobId); if (j.state !== "Running") finished = true; }
      } catch (e) {
        if (signal?.aborted) break;
        if (e instanceof KFlashError && (e.status === 401 || e.status === 404)) throw e;
        if (++failures >= 3) {
          for (;;) {
            const j = await this.job(jobId);
            if (j.progress) onEvent({ type: "progress", data: j.progress, polled: true });
            if (j.state !== "Running") { finished = true; break; }
            await wait();
          }
        } else await wait();
      }
    }
    return this.job(jobId);
  }
}

/** One Server-Sent Event block (id/event/data lines); null for comments such as keep-alive. */
export function parseSse(block: string): KFlashEvent | null {
  let id: number | undefined, type = "", data = "";
  for (const line of block.split("\n")) {
    if (line.startsWith("id:")) id = Number(line.slice(3).trim());
    else if (line.startsWith("event:")) type = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (!type) return null;
  let payload: unknown = null;
  try { const d = JSON.parse(data); payload = d && typeof d === "object" && "data" in d ? d.data : d; } catch { payload = data; }
  return { id, type, data: payload };
}

/** A UDS negative response in a step's answer: "7F 27 35" → NRC 0x35 with its ISO 14229 name. */
const NRC: Record<string, string> = {
  "10": "generalReject", "11": "serviceNotSupported", "12": "subFunctionNotSupported", "13": "incorrectMessageLengthOrInvalidFormat",
  "14": "responseTooLong", "21": "busyRepeatRequest", "22": "conditionsNotCorrect", "24": "requestSequenceError",
  "25": "noResponseFromSubnetComponent", "26": "failurePreventsExecutionOfRequestedAction", "31": "requestOutOfRange",
  "33": "securityAccessDenied", "35": "invalidKey", "36": "exceedNumberOfAttempts", "37": "requiredTimeDelayNotExpired",
  "70": "uploadDownloadNotAccepted", "71": "transferDataSuspended", "72": "generalProgrammingFailure", "73": "wrongBlockSequenceCounter",
  "78": "requestCorrectlyReceivedResponsePending", "7E": "subFunctionNotSupportedInActiveSession", "7F": "serviceNotSupportedInActiveSession",
};
export function negativeResponse(response: string | undefined | null): string | null {
  const b = (response ?? "").toUpperCase().replace(/[^0-9A-F]/g, "").match(/.{2}/g) ?? [];
  if (b[0] !== "7F" || b.length < 3) return null;
  return `NRC ${b[2]} ${NRC[b[2]] ?? "unknown"} (service ${b[1]})`;
}

export const kflash = new KFlashAgent();
