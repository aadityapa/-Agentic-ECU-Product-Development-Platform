import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "../../types/project";
import { authClient } from "../../api/authClient";
import {
  adviceFor, kflash as defaultAgent, KFlashError, negativeResponse,
  type KFlashAgent, type KFlashDiagnostic, type KFlashEvent, type KFlashHello, type KFlashJob, type KFlashMode,
  type KFlashNetwork, type KFlashPlan, type KFlashProject, type KFlashProjectSummary, type KFlashStepResult, type KFlashVendor,
} from "../../api/kflashAgent";
import { FlashReleaseLine, recordReleaseFlash } from "../Tabs/FlashReleaseLine";
import { flashDifferences, reprogrammingClient, type FlashOption, type ForFlash } from "../../api/reprogrammingClient";
import "./flash.css";

// Flashing: the software binary goes to the ECU through its bootloader (UDS over CAN, CAN FD or LIN)
// with K-Flash on the engineer's PC. Five steps: K-Flash, project, files, plan, flash.
// The page never starts a flash by itself: it runs the preflight, shows the plan word for word,
// and starts only after the engineer ticks the check and clicks Flash, sending the plan's hash
// and their name.

const STEPS = ["K-Flash on this PC", "Interface & diagnostics", "Flash files", "Plan", "Flash"];
const ADDRESSING = ["Bits11Normal", "Bits11Extended", "Bits29NormalIso", "Bits29NormalJ1939"];
const VERDICT_CLS: Record<string, string> = { Passed: "kfl__pill--ok", Failed: "kfl__pill--err", Aborted: "kfl__pill--err", Skipped: "kfl__pill--warn", Running: "kfl__pill--info" };

const message = (e: unknown): string => {
  const advice = adviceFor(e);
  const text = e instanceof Error ? e.message : String(e);
  const field = e instanceof KFlashError && e.field ? ` (field ${e.field})` : "";
  return advice && advice !== text ? `${text}${field} ${advice}` : `${text}${field}`;
};
const bytes = (n?: number) => n == null ? "" : n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} kB` : `${n} B`;
const kflashName = (s: string) => s.replace(/[^\w .-]/g, "").trim().slice(0, 60) || "ECU";

interface Form {
  hardwareOem: string; hardwareChannelId: number; serialNumber: string; mode: KFlashMode; baud: number; dataBaud: number; linBaudRate: number;
  interface: string; txId: string; rxId: string; functionalId: string; txDataLength: number; brs: boolean;
}
const emptyForm: Form = {
  hardwareOem: "Virtual", hardwareChannelId: 1, serialNumber: "", mode: "CAN", baud: 500000, dataBaud: 2000000, linBaudRate: 19200,
  interface: "Bits11Normal", txId: "", rxId: "", functionalId: "", txDataLength: 8, brs: false,
};
const formFrom = (p: KFlashProject): Form => ({
  hardwareOem: p.network?.hardwareOem ?? "Virtual", hardwareChannelId: p.network?.hardwareChannelId ?? 1, serialNumber: p.network?.serialNumber ?? "",
  mode: (p.network?.mode as KFlashMode) ?? "CAN", baud: p.network?.baud ?? 500000, dataBaud: p.network?.dataBaud ?? 2000000,
  linBaudRate: p.network?.linBaudRate ?? 19200, interface: p.diagnostic?.interface ?? "Bits11Normal", txId: p.diagnostic?.txId ?? "",
  rxId: p.diagnostic?.rxId ?? "", functionalId: p.diagnostic?.functionalId ?? "", txDataLength: p.diagnostic?.txDataLength ?? 8, brs: !!p.diagnostic?.brs,
});

/** One choice of the "Sequence from" list. */
const optionText = (o: FlashOption) =>
  `${o.label} · ${o.usable ? o.procedureLabel : o.procedureStatus === "not_required" ? "no reprogramming" : "no procedure"}`
  + `${o.stageBaseline ? " · this stage's baseline" : ""}${o.baselineStatus === "review" ? " · baseline in review" : ""}`;

export function FlashPage({ project, agent = defaultAgent, stage = "swdesign" }: { project: Project; agent?: KFlashAgent; stage?: "swdesign" | "vv" }) {
  const [hello, setHello] = useState<KFlashHello | null | undefined>(undefined); // undefined: not checked yet
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [list, setList] = useState<KFlashProjectSummary[]>([]);
  const [hardware, setHardware] = useState<KFlashVendor[]>([]);
  const [kp, setKp] = useState<KFlashProject | null>(null);
  const [form, setForm] = useState<Form>(emptyForm);
  const [dirty, setDirty] = useState(false);
  const [newName, setNewName] = useState(kflashName(project.name));
  const [baseAddress, setBaseAddress] = useState("");
  const [variant, setVariant] = useState("");
  const [plan, setPlan] = useState<KFlashPlan | null>(null);
  const [checked, setChecked] = useState(false);
  const [engineer, setEngineer] = useState("");
  const [job, setJob] = useState<KFlashJob | null>(null);
  const [live, setLive] = useState<{ percent: number; kBps?: number; eta?: number; step?: string; steps: KFlashStepResult[]; log: string[] } | null>(null);
  const [askAbort, setAskAbort] = useState(false);
  // where the sequence comes from: a baseline's reprogramming procedure, the live draft, or "manual" (K-Flash's own)
  const [ff, setFf] = useState<ForFlash | null>(null);
  const [seqRef, setSeqRef] = useState("");
  const watching = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true;
    reprogrammingClient.forFlash(project.id, stage)
      .then((f) => {
        if (!alive) return;
        const ok = Array.isArray(f?.options);
        setFf(ok ? f : null);
        setSeqRef((r) => r || (ok && f.default ? f.default : "manual"));
      })
      .catch(() => { if (alive) setSeqRef((r) => r || "manual"); });
    return () => { alive = false; };
  }, [project.id, stage]);

  useEffect(() => {
    authClient.status().then((s) => { if (s.user?.name) setEngineer((e) => e || s.user!.name); }).catch(() => undefined);
    return () => watching.current?.abort();
  }, []);

  const act = async <T,>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(name); setError(null);
    try { return await fn(); } catch (e) {
      setError(message(e));
      if (e instanceof KFlashError && e.code === "not_paired") setHello((h) => (h ? { ...h, paired: false } : h));
      return undefined;
    } finally { setBusy(""); }
  };

  /** Anything that changes the project makes a shown plan useless: the engineer must see the new one. */
  const stale = () => { setPlan(null); setChecked(false); };

  const loadLists = useCallback(async () => {
    const [ps, hw] = await Promise.all([agent.projects(), agent.channels().catch(() => [] as KFlashVendor[])]);
    setList(ps); setHardware(hw);
  }, [agent]);

  const detect = () => act("detect", async () => {
    const h = await agent.detect();
    setHello(h);
    if (h?.paired && h.licensed !== false) await loadLists();
  });

  const pair = () => act("pair", async () => {
    await agent.pair(setCode);
    setCode("");
    const h = await agent.detect();
    setHello(h);
    if (h?.paired) await loadLists();
  }).finally(() => setCode(""));

  const pick = (id: string) => act("open", async () => {
    stale(); setJob(null); setLive(null);
    if (!id) { setKp(null); return; }
    const p = await agent.project(id);
    setKp(p); setForm(formFrom(p)); setDirty(false); setVariant(p.security?.variant ?? "");
  });

  const create = () => act("create", async () => {
    stale();
    const p = await agent.createProject({ name: newName.trim() || kflashName(project.name), network: { hardwareOem: "Virtual", mode: "CAN", baud: 500000 } });
    await loadLists();
    const full = await agent.project(p.id);
    setKp(full); setForm(formFrom(full)); setDirty(false);
  });

  const reload = async () => { if (kp) { const p = await agent.project(kp.id); setKp(p); return p; } return null; };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setForm((f) => ({ ...f, [k]: v })); setDirty(true); stale(); };

  const saveSettings = () => act("settings", async () => {
    if (!kp) return;
    stale();
    if (kp.connected) await agent.disconnect(kp.id);
    const ch = hardware.flatMap((v) => v.channels).find((c) => c.hardwareOem === form.hardwareOem && c.hardwareChannelId === form.hardwareChannelId);
    const net: KFlashNetwork = { hardwareOem: form.hardwareOem, hardwareChannelId: form.hardwareChannelId, mode: form.mode };
    if (form.serialNumber || ch?.serialNumber) net.serialNumber = form.serialNumber || ch?.serialNumber;
    if (form.mode === "LIN") net.linBaudRate = form.linBaudRate; else net.baud = form.baud;
    if (form.mode === "CANFD") net.dataBaud = form.dataBaud;
    await agent.setNetwork(kp.id, net);
    const diag: KFlashDiagnostic = { interface: form.interface };
    if (form.txId.trim()) diag.txId = form.txId.trim();
    if (form.rxId.trim()) diag.rxId = form.rxId.trim();
    if (form.functionalId.trim()) diag.functionalId = form.functionalId.trim();
    if (form.mode === "CANFD") { diag.txDataLength = form.txDataLength; diag.brs = form.brs; }
    await agent.setDiagnostic(kp.id, diag);
    const p = await reload();
    if (p) setForm(formFrom(p));
    setDirty(false);
  });

  const uploadDll = (f: File) => act("security", async () => {
    if (!kp) return;
    stale();
    await agent.setSecurity(kp.id, { variant }, f);
    await reload();
  });

  const addFile = (f: File, replace: boolean) => act("files", async () => {
    if (!kp) return;
    const isBin = /\.bin$/i.test(f.name);
    if (isBin && !baseAddress.trim()) throw new Error(`${f.name} is a binary file: enter its load address (from the ECU's memory map) first.`);
    stale();
    await agent.addFile(kp.id, f, { baseAddress: isBin ? baseAddress.trim() : undefined, replace });
    await reload();
  });

  const removeFile = (n: number) => act("files", async () => { if (!kp) return; stale(); await agent.removeFile(kp.id, n); await reload(); });

  const importSeq = (f: File) => act("sequence", async () => { if (!kp) return; stale(); await agent.importSequence(kp.id, f); await reload(); });
  const defaultSeq = () => act("sequence", async () => { if (!kp) return; stale(); await agent.defaultSequence(kp.id); await reload(); });

  const seqOpt = ff?.options.find((o) => o.ref === seqRef) ?? null;
  const writeSeq = () => act("sequence", async () => {
    if (!kp || !seqOpt?.kflash) return;
    stale();
    if (kp.connected) await agent.disconnect(kp.id);
    await agent.setSequence(kp.id, seqOpt.kflash.sequence);
    await agent.setDiagnostic(kp.id, seqOpt.kflash.diagnostic);
    const p = await reload();
    if (p) { setForm(formFrom(p)); setDirty(false); }
  });

  const preflight = () => act("plan", async () => { if (!kp) return; setChecked(false); setJob(null); setLive(null); setPlan(await agent.preflight(kp.id)); });

  const flash = () => act("flash", async () => {
    if (!kp || !plan || !plan.canStart || !checked || !engineer.trim()) return;
    let started: { jobId: string };
    try {
      started = await agent.startFlash(kp.id, plan.planHash, engineer);
    } catch (e) {
      // the project changed since the engineer looked: they must see the new plan and confirm again
      if (e instanceof KFlashError && e.code === "plan_changed") stale();
      throw e;
    }
    setLive({ percent: 0, steps: [], log: [] });
    setJob({ id: started.jobId, projectId: kp.id, state: "Running" });
    const ctl = new AbortController();
    watching.current = ctl;
    const onEvent = (ev: KFlashEvent) => setLive((l) => {
      const s = l ?? { percent: 0, steps: [], log: [] };
      switch (ev.type) {
        case "step.started": return { ...s, step: `${ev.data.stepIndex} ${ev.data.name}${ev.data.segment ? ` (segment ${ev.data.segment})` : ""}` };
        case "step.completed": return { ...s, steps: [...s.steps, ev.data as KFlashStepResult] };
        case "progress": return { ...s, percent: ev.data.percent ?? s.percent, kBps: ev.data.kBps, eta: ev.data.etaSeconds };
        case "log": return { ...s, log: [...s.log, `${ev.data.level === "warning" ? "⚠ " : ""}${ev.data.text}`].slice(-200) };
        default: return s;
      }
    });
    const final = await agent.watchJob(started.jobId, onEvent, { signal: ctl.signal });
    setJob(final); stale(); setAskAbort(false);
    void recordReleaseFlash(project.id, final);   // a release chosen in Release software: its flash log
    await reload().catch(() => undefined);
  });

  const abort = () => act("abort", async () => { if (job) await agent.abort(job.id); setAskAbort(false); });

  const save = (what: "report" | "trace") => act(what, async () => {
    if (!job) return;
    const blob = await agent.download(job.id, what);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `${job.id}.${what === "report" ? "json" : "asc"}`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // --------------------------------------------------------------------------------- view
  const ready = !!hello && hello.paired && hello.licensed !== false;
  const running = job?.state === "Running";
  const segments = kp?.image?.segments ?? [];
  const stepState = (i: number): string => {
    if (i === 0) return ready ? "done" : "todo";
    if (!ready || !kp) return "locked";
    if (i === 1) return kp.diagnostic?.txId && kp.diagnostic?.rxId && !dirty ? "done" : "todo";
    if (i === 2) return segments.length ? "done" : "todo";
    if (i === 3) return plan?.canStart ? "done" : "todo";
    return job && job.state === "Passed" ? "done" : "todo";
  };
  const seqDiffs = seqOpt?.kflash && kp ? flashDifferences(seqOpt.kflash, kp.sequence, kp.diagnostic) : [];
  const channelOptions = hardware.flatMap((v) => v.channels.map((c) => ({ ...c, vendor: v.vendor })));
  const failed = job?.steps?.find((s) => s.verdict === "Failed");

  return (
    <div className="kfl" data-testid="flash-page">
      <div className="kfl__main">
        <div className="kfl__head">
          <div>
            <h1 className="kfl__title">Flashing</h1>
            <p className="kfl__sub">Flash the software binary to the ECU through its bootloader (UDS over CAN, CAN FD or LIN) with K-Flash on this PC.</p>
            <FlashReleaseLine projectId={project.id} />
          </div>
        </div>

        <ol className="kfl__steps" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s} className={`kfl__step kfl__step--${stepState(i)}`} data-testid={`kfl-step-${i + 1}`} data-state={stepState(i)}>
              <span className="kfl__stepno">{stepState(i) === "done" ? "✓" : i + 1}</span>{s}
            </li>
          ))}
        </ol>

        {error && <div className="kfl__error" role="alert">{error}</div>}

        {/* ------------------------------------------------------------ 1 K-Flash on this PC */}
        <section className="kfl__card" aria-labelledby="kfl-s1">
          <div className="kfl__cardhead"><h2 className="kfl__h2" id="kfl-s1">1 · K-Flash on this PC</h2>
            <button className="kfl__btn kfl__btn--sm" disabled={!!busy} onClick={detect}>{busy === "detect" ? "Looking…" : hello === undefined ? "Find K-Flash" : "Check again"}</button>
          </div>
          <div className="kfl__pad">
            {hello === undefined && <p className="kfl__dim">Click Find K-Flash. Your browser may ask to let this site reach this PC: allow it.</p>}
            {hello === null && (
              <div className="kfl__stack">
                <p className="kfl__warn">K-Flash's local agent did not answer on this PC: it is not running, not installed, or the browser blocked local network access.</p>
                <div className="kfl__row">
                  <button className="kfl__btn" onClick={() => agent.launch()}>Start K-Flash</button>
                  <span className="kfl__small">then click Check again after a few seconds.</span>
                </div>
                <p className="kfl__small">Still nothing? Install K-Flash with the "K-Flash Local Agent" component, allow local network access for AI Studio when the browser asks,
                  and check that this site ({window.location.origin}) is in allowedOrigins of %LOCALAPPDATA%\KarnexKFlash\agent.json.</p>
              </div>
            )}
            {hello && (
              <div className="kfl__stack">
                <p className="kfl__small"><b>{hello.product} {hello.version}</b>{hello.agent ? ` · ${hello.agent}` : ""} · API {hello.api}
                  {" · "}<span className={`kfl__pill ${hello.licensed === false ? "kfl__pill--err" : "kfl__pill--ok"}`}>{hello.licensed === false ? "Not licensed" : "Licensed"}</span>
                  {" · "}<span className={`kfl__pill ${hello.paired ? "kfl__pill--ok" : "kfl__pill--warn"}`}>{hello.paired ? "Paired" : "Not paired"}</span></p>
                {hello.licensed === false && <p className="kfl__warn">K-Flash is not licensed on this PC{hello.license?.message ? `: ${hello.license.message}` : "."}</p>}
                {!hello.paired && hello.licensed !== false && (
                  <div className="kfl__row">
                    <button className="kfl__btn kfl__btn--go" disabled={!!busy} onClick={pair}>Pair this browser</button>
                    {code && <span className="kfl__code" data-testid="pair-code">Check that K-Flash on your PC shows <b>{code}</b>, then click Allow there.</span>}
                  </div>
                )}
                {hello.paired && (
                  <button className="kfl__link" onClick={() => { agent.forgetToken(); setHello({ ...hello, paired: false }); setKp(null); stale(); }}>Forget pairing in this browser</button>
                )}
              </div>
            )}
          </div>
        </section>

        {ready && (
          <section className="kfl__card" aria-labelledby="kfl-s2">
            <div className="kfl__cardhead"><h2 className="kfl__h2" id="kfl-s2">2 · K-Flash project, interface &amp; diagnostics</h2></div>
            <div className="kfl__pad kfl__stack">
              <div className="kfl__row">
                <label className="kfl__lbl">K-Flash project
                  <select aria-label="K-Flash project" value={kp?.id ?? ""} disabled={!!busy || running} onChange={(e) => void pick(e.target.value)}>
                    <option value="">Choose…</option>
                    {list.map((p) => <option key={p.id} value={p.id}>{p.name}{p.hardware ? ` · ${p.hardware}` : ""}{p.mode ? ` ${p.mode}` : ""}</option>)}
                  </select>
                </label>
                <span className="kfl__dim">or</span>
                <label className="kfl__lbl">New project
                  <input aria-label="New project name" value={newName} onChange={(e) => setNewName(e.target.value)} />
                </label>
                <button className="kfl__btn" disabled={!!busy || running} onClick={create}>{busy === "create" ? "Creating…" : "Create"}</button>
              </div>
              <p className="kfl__small">A new project starts on the Virtual bus (a simulated ECU) with the 13-step UDS programming sequence. Choose the real interface below.</p>

              {kp && (
                <>
                  <div className="kfl__grid">
                    <label className="kfl__lbl">Interface
                      <select aria-label="Interface" value={`${form.hardwareOem}|${form.hardwareChannelId}`} disabled={running}
                        onChange={(e) => { const [oem, ch] = e.target.value.split("|"); set("hardwareOem", oem); set("hardwareChannelId", Number(ch) || 1); }}>
                        {!channelOptions.some((c) => c.hardwareOem === form.hardwareOem && c.hardwareChannelId === form.hardwareChannelId) &&
                          <option value={`${form.hardwareOem}|${form.hardwareChannelId}`}>{kp.network?.channel ?? `${form.hardwareOem} Ch${form.hardwareChannelId}`}</option>}
                        {channelOptions.map((c) => <option key={`${c.hardwareOem}|${c.hardwareChannelId}|${c.serialNumber ?? ""}`} value={`${c.hardwareOem}|${c.hardwareChannelId}`}>{c.displayName}</option>)}
                      </select>
                    </label>
                    <label className="kfl__lbl">Bus
                      <select aria-label="Bus" value={form.mode} disabled={running} onChange={(e) => set("mode", e.target.value as KFlashMode)}>
                        <option value="CAN">CAN</option><option value="CANFD">CAN FD</option><option value="LIN">LIN</option>
                      </select>
                    </label>
                    {form.mode !== "LIN" && <label className="kfl__lbl">Bit rate
                      <input aria-label="Bit rate" type="number" value={form.baud} onChange={(e) => set("baud", Number(e.target.value))} /></label>}
                    {form.mode === "CANFD" && <label className="kfl__lbl">Data bit rate
                      <input aria-label="Data bit rate" type="number" value={form.dataBaud} onChange={(e) => set("dataBaud", Number(e.target.value))} /></label>}
                    {form.mode === "LIN" && <label className="kfl__lbl">LIN baud rate
                      <input aria-label="LIN baud rate" type="number" value={form.linBaudRate} onChange={(e) => set("linBaudRate", Number(e.target.value))} /></label>}
                    <label className="kfl__lbl">Addressing
                      <select aria-label="Addressing" value={form.interface} onChange={(e) => set("interface", e.target.value)}>
                        {ADDRESSING.map((a) => <option key={a} value={a}>{a}</option>)}
                      </select>
                    </label>
                    <label className="kfl__lbl">Request ID (tester → ECU)
                      <input aria-label="Request ID" placeholder="e.g. 7E0" value={form.txId} onChange={(e) => set("txId", e.target.value.toUpperCase())} /></label>
                    <label className="kfl__lbl">Response ID (ECU → tester)
                      <input aria-label="Response ID" placeholder="e.g. 7E8" value={form.rxId} onChange={(e) => set("rxId", e.target.value.toUpperCase())} /></label>
                    <label className="kfl__lbl">Functional ID
                      <input aria-label="Functional ID" placeholder="e.g. 7DF" value={form.functionalId} onChange={(e) => set("functionalId", e.target.value.toUpperCase())} /></label>
                    {form.mode === "CANFD" && <label className="kfl__lbl">Frame length
                      <select aria-label="Frame length" value={form.txDataLength} onChange={(e) => set("txDataLength", Number(e.target.value))}>
                        {[8, 12, 16, 20, 24, 32, 48, 64].map((n) => <option key={n} value={n}>{n}</option>)}
                      </select></label>}
                    {form.mode === "CANFD" && <label className="kfl__chk"><input type="checkbox" checked={form.brs} onChange={(e) => set("brs", e.target.checked)} /> Bit rate switch</label>}
                  </div>
                  <p className="kfl__small">The CAN IDs, seed level and security DLL come from the ECU's bootloader specification: the studio does not guess them.</p>
                  <div className="kfl__row">
                    <button className="kfl__btn kfl__btn--go" disabled={!!busy || running || !dirty} onClick={saveSettings}>{busy === "settings" ? "Saving…" : "Save settings"}</button>
                    {kp.network?.channel && <span className="kfl__small">Channel: {kp.network.channel}</span>}
                  </div>
                  <div className="kfl__row">
                    <label className="kfl__lbl">Security variant
                      <input aria-label="Security variant" value={variant} onChange={(e) => setVariant(e.target.value)} /></label>
                    <label className="kfl__btn kfl__btn--sm kfl__file">Upload seed/key DLL
                      <input type="file" accept=".dll" aria-label="Seed/key DLL" disabled={!!busy || running}
                        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadDll(f); }} /></label>
                    <span className="kfl__small">{kp.security?.dll ? `${kp.security.dll}${kp.security.dllFound === false ? " (not found)" : ""}` : "No DLL: the Virtual bus uses its demo key."}</span>
                  </div>
                </>
              )}
            </div>
          </section>
        )}

        {ready && kp && (
          <section className="kfl__card" aria-labelledby="kfl-s3">
            <div className="kfl__cardhead"><h2 className="kfl__h2" id="kfl-s3">3 · Flash files &amp; sequence</h2></div>
            <div className="kfl__pad kfl__stack">
              <div className="kfl__row">
                <label className="kfl__btn kfl__file">Add flash file (HEX, S-record, BIN)
                  <input type="file" aria-label="Flash file" accept=".hex,.ihex,.s19,.s28,.s37,.srec,.mot,.bin" disabled={!!busy || running}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addFile(f, false); }} /></label>
                <label className="kfl__btn kfl__file">Replace all files
                  <input type="file" aria-label="Replace flash files" accept=".hex,.ihex,.s19,.s28,.s37,.srec,.mot,.bin" disabled={!!busy || running}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addFile(f, true); }} /></label>
                <label className="kfl__lbl">Load address (.bin only)
                  <input aria-label="Load address" placeholder="0x00080000" value={baseAddress} onChange={(e) => setBaseAddress(e.target.value)} /></label>
              </div>
              {(kp.files ?? []).length > 0 && (
                <table className="kfl__table" aria-label="Flash files">
                  <thead><tr><th>#</th><th>File</th><th>Format</th><th>Size</th><th /></tr></thead>
                  <tbody>{(kp.files ?? []).map((f) => (
                    <tr key={f.index}><td>{f.index}</td><td>{f.fileName}{f.exists === false ? " (missing)" : ""}</td><td>{f.format}</td><td>{bytes(f.bytes)}</td>
                      <td><button className="kfl__link" disabled={!!busy || running} onClick={() => void removeFile(f.index)}>Remove</button></td></tr>))}</tbody>
                </table>
              )}
              {kp.image?.error && <p className="kfl__warn">{kp.image.error}</p>}
              {segments.length > 0 ? (
                <table className="kfl__table" aria-label="Segments">
                  <thead><tr><th>Segment</th><th>Address</th><th>Size</th><th>CRC32</th><th>From</th></tr></thead>
                  <tbody>{segments.map((s) => (
                    <tr key={s.index}><td>{s.index}</td><td className="kfl__mono">{s.address}</td><td>{bytes(s.size)}</td><td className="kfl__mono">{s.crc32}</td><td>{s.source}</td></tr>))}</tbody>
                </table>
              ) : <p className="kfl__dim">No flash file yet.</p>}

              <div className="kfl__stack" data-testid="kfl-seq-source">
                <div className="kfl__row">
                  <label className="kfl__lbl">Sequence from
                    <select aria-label="Sequence from" value={seqRef} disabled={!!busy || running} onChange={(e) => setSeqRef(e.target.value)}>
                      {(ff?.options ?? []).map((o) => <option key={o.ref} value={o.ref}>{optionText(o)}</option>)}
                      <option value="manual">Manual: the K-Flash project's own sequence or a Sequence.xml</option>
                    </select>
                  </label>
                  {seqRef === "manual" ? <span className="kfl__pill kfl__pill--warn" data-testid="kfl-seq-pill">Manual · not traced to the specification</span>
                    : !seqOpt?.kflash ? <span className="kfl__pill kfl__pill--err" data-testid="kfl-seq-pill">No procedure in {seqOpt?.label ?? "the baseline"}</span>
                    : seqDiffs.length ? <span className="kfl__pill kfl__pill--warn" data-testid="kfl-seq-pill">Differs from {seqOpt.label}</span>
                    : <span className="kfl__pill kfl__pill--ok" data-testid="kfl-seq-pill">Matches {seqOpt.label}</span>}
                </div>
                {seqRef === "manual" && (
                  <p className="kfl__banner">Manual sequence: the steps are K-Flash's own (UDS default, edited in K-Flash or an imported Sequence.xml), not traced
                    to the customer's reprogramming procedure.</p>
                )}
                {seqRef !== "manual" && seqOpt && !seqOpt.kflash && (
                  <p className="kfl__banner">{seqOpt.procedureStatus === "not_required"
                    ? `${seqOpt.label} records that this ECU has no reprogramming.`
                    : `${seqOpt.label} has no reprogramming procedure.`} Define it in System Engineering → Analysis and freeze it in a new baseline, or flash with a manual sequence.</p>
                )}
                {seqRef !== "manual" && seqOpt?.kflash && (
                  <>
                    <p className="kfl__small">
                      {seqOpt.traced ? <>Customer specification → Analysis → <b>{seqOpt.label}</b></> : <b>Live draft, not in a baseline</b>}
                      {" · "}{seqOpt.kflash.sequence.steps.length} steps · {seqOpt.kflash.bus} · security level {seqOpt.kflash.securityLevel} · {seqOpt.kflash.checksum}
                      {" · "}<span className={`kfl__pill ${seqOpt.approved ? "kfl__pill--ok" : "kfl__pill--warn"}`}>{seqOpt.procedureLabel}</span>
                      {seqOpt.approved && seqOpt.approval ? ` by ${seqOpt.approval.approver}, ref. ${seqOpt.approval.reference}` : ""}
                    </p>
                    {!seqOpt.approved && <p className="kfl__banner">This procedure is not customer-approved ({seqOpt.procedureLabel}).</p>}
                    {!seqOpt.traced && <p className="kfl__banner">The live draft is not frozen in a baseline: the flash is not traced to an approved System Engineering baseline.</p>}
                    {seqDiffs.length > 0 && (
                      <div className="kfl__banner" data-testid="kfl-seq-diffs">The K-Flash project differs from {seqOpt.label} in {seqDiffs.length} place{seqDiffs.length === 1 ? "" : "s"}:
                        <ul>{seqDiffs.slice(0, 12).map((d) => <li key={d}>{d}</li>)}{seqDiffs.length > 12 && <li>… {seqDiffs.length - 12} more</li>}</ul>
                      </div>
                    )}
                    <div className="kfl__row">
                      <button className="kfl__btn kfl__btn--go" disabled={!!busy || running || seqDiffs.length === 0} onClick={writeSeq}>
                        {busy === "sequence" ? "Writing…" : "Write sequence into K-Flash project"}</button>
                      <span className="kfl__small">Writes the steps, the request / response / functional IDs and P2 / P2* into the K-Flash project. The security DLL stays K-Flash's.</span>
                    </div>
                  </>
                )}
              </div>

              <div className="kfl__row">
                <b className="kfl__small">K-Flash sequence: {kp.sequence?.name ?? ""} ({kp.sequence?.steps.length ?? 0} steps)</b>
                <label className="kfl__btn kfl__btn--sm kfl__file">Import Sequence.xml
                  <input type="file" accept=".xml" aria-label="Sequence file" disabled={!!busy || running}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importSeq(f); }} /></label>
                <button className="kfl__btn kfl__btn--sm" disabled={!!busy || running} onClick={defaultSeq}>UDS default sequence</button>
              </div>
              {(kp.sequence?.steps.length ?? 0) > 0 && (
                <table className="kfl__table" aria-label="Sequence">
                  <thead><tr><th>#</th><th>Step</th><th>Action</th><th>Request</th><th>Expected</th><th>Per segment</th><th>Mandatory</th><th>Note</th></tr></thead>
                  <tbody>{kp.sequence!.steps.map((s, i) => (
                    <tr key={i} className={s.enabled === false ? "kfl__off" : ""}><td>{s.stepIndex ?? i + 1}</td><td>{s.name}</td><td>{s.actionType}</td>
                      <td className="kfl__mono">{s.actionCommand}</td><td className="kfl__mono">{s.expectedResult}</td>
                      <td>{s.forEachSegment ? "yes" : ""}</td><td>{s.isMandatory === false ? "no" : "yes"}</td><td className="kfl__dim">{s.comment ?? ""}</td></tr>))}</tbody>
                </table>
              )}
              <p className="kfl__small">The sequence comes from the reprogramming procedure in System Engineering → Analysis, frozen in a baseline: change it there and take a new baseline.
                Changes made in K-Flash or an imported Sequence.xml are not traced to the customer's specification.</p>
            </div>
          </section>
        )}

        {ready && kp && (
          <section className="kfl__card" aria-labelledby="kfl-s4">
            <div className="kfl__cardhead"><h2 className="kfl__h2" id="kfl-s4">4 · Plan</h2>
              <button className="kfl__btn kfl__btn--sm" disabled={!!busy || running || dirty} onClick={preflight}>{busy === "plan" ? "Checking…" : plan ? "Check again" : "Check the plan"}</button>
            </div>
            <div className="kfl__pad kfl__stack">
              {dirty && <p className="kfl__warn">Save the settings first.</p>}
              {!plan && !dirty && <p className="kfl__dim">The plan lists every request as it will be sent. Nothing is sent to the ECU.</p>}
              {plan && (
                <div data-testid="plan" className="kfl__stack">
                  <p className="kfl__small"><b>{plan.channel}</b> · {plan.transport} · request {plan.txId} · response {plan.rxId}
                    {plan.securityDll ? ` · security ${plan.securityDll}` : ""} · {plan.stepsEnabled} steps · {bytes(plan.transferBytes)} to transfer</p>
                  {plan.problems.length > 0 && <div className="kfl__error" role="alert"><b>Problems (fix these first):</b><ul>{plan.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
                  {plan.warnings.length > 0 && <div className="kfl__banner"><b>Warnings:</b><ul>{plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
                  {(plan.image?.segments ?? []).length > 0 && (
                    <table className="kfl__table" aria-label="Plan segments">
                      <thead><tr><th>Segment</th><th>Address</th><th>Size</th><th>CRC32</th></tr></thead>
                      <tbody>{plan.image!.segments.map((s) => <tr key={s.index}><td>{s.index}</td><td className="kfl__mono">{s.address}</td><td>{bytes(s.size)}</td><td className="kfl__mono">{s.crc32}</td></tr>)}</tbody>
                    </table>
                  )}
                  <table className="kfl__table" aria-label="Requests">
                    <thead><tr><th>#</th><th>Step</th><th>Seg.</th><th>Request</th><th>Expected</th><th /></tr></thead>
                    <tbody>{plan.requests.map((r, i) => (
                      <tr key={i}><td>{r.stepIndex}</td><td>{r.name}{r.region ? <div className="kfl__dim">{r.region}</div> : null}</td><td>{r.segment || ""}</td>
                        <td className="kfl__mono">{r.request}</td><td className="kfl__mono">{r.expectedResult}</td>
                        <td>{r.mandatory === false ? "optional" : ""}{r.functional ? " functional" : ""}</td></tr>))}</tbody>
                  </table>
                  <p className="kfl__small kfl__mono">Plan {plan.planHash}</p>
                </div>
              )}
            </div>
          </section>
        )}

        {ready && kp && (plan || job) && (
          <section className="kfl__card" aria-labelledby="kfl-s5">
            <div className="kfl__cardhead"><h2 className="kfl__h2" id="kfl-s5">5 · Flash</h2></div>
            <div className="kfl__pad kfl__stack">
              {plan && !plan.canStart && !job && <p className="kfl__warn">The plan has problems, so the flash cannot start. Fix them and check the plan again.</p>}
              {plan && plan.canStart && !running && (
                <div className="kfl__stack">
                  <label className="kfl__chk"><input type="checkbox" aria-label="I checked the plan" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                    I checked this plan, the warnings above, and the ECU is connected and powered. Flashing writes to the ECU and can leave it in the bootloader.</label>
                  <div className="kfl__row">
                    <label className="kfl__lbl">Confirmed by
                      <input aria-label="Confirmed by" value={engineer} onChange={(e) => setEngineer(e.target.value)} /></label>
                    <button className="kfl__btn kfl__btn--go" disabled={!!busy || !checked || !engineer.trim()} onClick={flash}>Flash</button>
                  </div>
                </div>
              )}
              {job && (
                <div className="kfl__stack" data-testid="flash-job">
                  <p className="kfl__small">Job {job.id} · <span className={`kfl__pill ${VERDICT_CLS[job.state] ?? ""}`}>{job.state}</span>
                    {job.elapsedSeconds != null && job.state !== "Running" ? ` · ${job.elapsedSeconds.toFixed(1)} s` : ""}</p>
                  {(running || live) && (
                    <>
                      <div className="kfl__bar" role="progressbar" aria-valuenow={Math.round(running ? live?.percent ?? 0 : job.progress?.percent ?? live?.percent ?? 0)} aria-valuemin={0} aria-valuemax={100}>
                        <span style={{ width: `${running ? live?.percent ?? 0 : job.progress?.percent ?? live?.percent ?? 0}%` }} />
                      </div>
                      {running && <p className="kfl__small">{live?.step ?? "Starting…"}{live?.kBps ? ` · ${live.kBps.toFixed(1)} kB/s` : ""}{live?.eta ? ` · ${Math.round(live.eta)} s left` : ""}</p>}
                    </>
                  )}
                  {running && !askAbort && <button className="kfl__btn kfl__btn--sm" onClick={() => setAskAbort(true)}>Abort…</button>}
                  {running && askAbort && (
                    <div className="kfl__banner">Aborting can leave the ECU in the bootloader; a new flash is the usual fix.
                      <div className="kfl__row"><button className="kfl__btn kfl__btn--sm kfl__btn--danger" disabled={busy === "abort"} onClick={abort}>Abort the flash</button>
                        <button className="kfl__btn kfl__btn--sm" onClick={() => setAskAbort(false)}>Keep flashing</button></div></div>
                  )}
                  {job.error && <div className="kfl__error" role="alert">{job.error}</div>}
                  {failed && <p className="kfl__warn">Step {failed.stepIndex} {failed.name} failed{failed.response ? `: ${failed.response}` : ""}{negativeResponse(failed.response) ? ` (${negativeResponse(failed.response)})` : ""}{failed.message ? `. ${failed.message}` : ""}</p>}
                  {(job.steps ?? live?.steps ?? []).length > 0 && (
                    <table className="kfl__table" aria-label="Steps run">
                      <thead><tr><th>#</th><th>Step</th><th>Seg.</th><th>Request</th><th>Response</th><th>Result</th></tr></thead>
                      <tbody>{(job.steps ?? live?.steps ?? []).map((s, i) => (
                        <tr key={i}><td>{s.stepIndex}</td><td>{s.name}</td><td>{s.segment || ""}</td><td className="kfl__mono">{s.request}</td>
                          <td className="kfl__mono">{s.response}{negativeResponse(s.response) ? <div className="kfl__dim">{negativeResponse(s.response)}</div> : null}</td>
                          <td><span className={`kfl__pill ${VERDICT_CLS[s.verdict] ?? ""}`}>{s.verdict}</span></td></tr>))}</tbody>
                    </table>
                  )}
                  {live && live.log.length > 0 && <pre className="kfl__log" aria-label="Log">{live.log.join("\n")}</pre>}
                  {!running && (
                    <div className="kfl__row">
                      <button className="kfl__btn kfl__btn--sm" disabled={!!busy} onClick={() => void save("report")}>Save report</button>
                      <button className="kfl__btn kfl__btn--sm" disabled={!!busy} onClick={() => void save("trace")}>Save bus trace (.asc)</button>
                      {job.reportFile && <span className="kfl__small">Also saved on this PC: {job.reportFile}</span>}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
