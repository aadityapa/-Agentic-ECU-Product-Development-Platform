import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../../types/project";
import {
  checkKStack, hhmm, ideClient, kb,
  type BuildResult, type FileNode, type FilesView, type IdeView, type KStackStatus, type ModulesView, type Problem,
} from "../../api/ideClient";
import { RequiredModulesPanel } from "./RequiredModulesPanel";
import "./ideBuild.css";

// IDE Workspace & Build: create the IDE project from K-Stack's output, keep it in sync, and build it here.
// Layout as in the approved mock-up (dark studio style).

type Ask = { title: string; label: string; value: string; multiline?: boolean; onOk: (v: string) => Promise<void> | void } | null;

const ORIGIN_TAG: Record<string, string> = {
  template: "Template", kstack: "K-Stack", rte: "RTE", static: "Static BSW", swc: "SWC", pinplan: "Pin plan",
  custom: "Custom", user: "Yours", added: "Added",
};

const LIC: Record<string, { text: (d: number | null) => string; cls: string }> = {
  licensed: { text: () => "Licensed", cls: "ideb__pill--ok" },
  evaluation: { text: (d) => (d == null ? "Evaluation" : `Evaluation · ${d} days left`), cls: "ideb__pill--warn" },
  "not-licensed": { text: () => "Not licensed", cls: "ideb__pill--err" },
  unknown: { text: () => "Not checked", cls: "ideb__pill--warn" },
};

const SOURCE_PILL: Record<Problem["source"], string> = { "K-Stack": "ideb__pill--kstack", SWC: "ideb__pill--swc", App: "ideb__pill--app" };

function dateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short" })} ${d.toTimeString().slice(0, 5)}`;
}

export function IdeWorkspacePage({ project, onOpenTab }: { project: Project; onOpenTab?: (tab: string) => void }) {
  const id = project.id;
  const [view, setView] = useState<IdeView | null>(null);
  const [files, setFiles] = useState<FilesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; steps?: string[] } | null>(null);
  const [busy, setBusy] = useState<string>("");
  const [kstack, setKstack] = useState<KStackStatus | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  const [build, setBuild] = useState<BuildResult | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [filter, setFilter] = useState<"all" | "error" | "warning">("all");

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  const load = useCallback(async () => {
    try {
      const v = await ideClient.view(id);
      setView(v);
      setError(null);
      ideClient.files(id).then(setFiles).catch(() => setFiles(null));
      return v;
    } catch (e) {
      fail(e);
      return null;
    }
  }, [id]);

  const refreshKStack = useCallback(async (part = "") => {
    const res = await checkKStack(id, undefined, part).catch(() => null);
    if (res) {
      setKstack(res.status);
      if (res.modules) setView((v) => (v ? { ...v, modules: res.modules as ModulesView } : v));
    }
    return res;
  }, [id]);

  // the last build's log and problems
  const showBuild = useCallback(async (buildId: string) => {
    try {
      const r = await ideClient.result(id, buildId);
      setBuild(r);
      setLog(r.log ?? []);
    } catch { /* gone */ }
  }, [id]);

  useEffect(() => {
    void (async () => {
      const v = await load();
      await refreshKStack(v?.mcu ?? "");
      const after = await ideClient.view(id).catch(() => null);
      if (after) setView(after);
      const last = (after ?? v)?.build;
      if (last?.running && last.current) follow(last.current);
      else if (last?.last) void showBuild(last.last.id);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      fail(e);
      return undefined;
    } finally {
      setBusy("");
    }
  };

  // ------------------------------------------------------------ the build and its log
  const esRef = useRef<EventSource | null>(null);
  useEffect(() => () => esRef.current?.close(), []);
  const logRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [log]);

  const finished = useCallback(async (buildId: string) => {
    await showBuild(buildId);
    await load();
  }, [load, showBuild]);

  function follow(buildId: string) {
    setLog([]);
    setBuild((b) => ({ ...(b ?? ({} as BuildResult)), id: buildId, status: "running", running: true }));
    if (typeof EventSource !== "undefined") {
      esRef.current?.close();
      const es = new EventSource(ideClient.streamUrl(id, buildId));
      esRef.current = es;
      es.onmessage = (ev) => setLog((l) => [...l, ev.data]);
      es.addEventListener("done", () => { es.close(); void finished(buildId); });
      es.onerror = () => { es.close(); void finished(buildId); };
      return;
    }
    let offset = 0;
    const tick = async () => {
      const r = await ideClient.result(id, buildId, offset).catch(() => null);
      if (!r) return;
      offset += (r.log ?? []).length;
      setLog((l) => [...l, ...(r.log ?? [])]);
      if (r.running) window.setTimeout(() => void tick(), 1000);
      else void finished(buildId);
    };
    void tick();
  }

  const runBuild = async () => {
    await act("build", async () => {
      await refreshKStack(view?.mcu ?? "");              // licences are checked before every build
      const started = await ideClient.build(id, view?.settings.configuration);
      follow(started.id);
    });
  };

  // ------------------------------------------------------------ settings
  const setSetting = (s: Partial<IdeView["settings"]>) =>
    act("settings", async () => setView(await ideClient.settings(id, s)));

  const update = () => act("update", async () => {
    const v = await ideClient.update(id);
    setView(v);
    setNotice({ text: "Workspace updated.", steps: v.steps });
    setFiles(await ideClient.files(id).catch(() => null));
  });

  if (!view) {
    return (
      <div className="ideb">
        <div className="ideb__main" style={{ paddingTop: 18 }}>
          <h1 className="ideb__title">IDE Workspace &amp; Build</h1>
          {error ? <div className="ideb__error" role="alert">{error}</div> : <p className="ideb__sub">Loading…</p>}
        </div>
      </div>
    );
  }

  const s = view.settings;
  const ideDef = view.ides.find((i) => i.id === s.ide);
  const inst = view.installations.ides.find((i) => i.id === s.ide);
  const tcInst = inst?.toolchains.find((t) => t.id === s.toolchain);
  const mods = view.modules;
  const kstackRows = mods.modules.filter((m) => !m.removed && m.where !== "outside");
  const last = view.build.last;
  const problems = build?.problems ?? [];
  const shown = problems.filter((p) => filter === "all" || p.severity === filter);
  const running = !!build?.running || view.build.running;
  const lic = mods.license;
  const swcCount = files?.nodes.filter((n) => n.origin === "swc" && n.type === "file" && n.name.endsWith(".c")).length ?? 0;
  const hasRte = !!files?.nodes.some((n) => n.name.toLowerCase() === "rte.c");
  const inc = view.includes;

  return (
    <div className="ideb" data-testid="ide-workspace">
      <header className="ideb__status">
        <div className="ideb__kv"><span className="ideb__k">Project</span><span className="ideb__v ideb__mono">{view.projectName}</span></div>
        <div className="ideb__kv"><span className="ideb__k">K-Stack</span>
          <span className={`ideb__v ${kstack?.connected ? "ideb__ok" : "ideb__warn"}`}>
            {kstack ? `${kstack.text}${kstack.version ? ` · ${kstack.version}` : ""}` : "Checking…"}
          </span></div>
        <div className="ideb__kv"><span className="ideb__k">License server</span>
          <span className={`ideb__v ${lic.state === "online" ? "ideb__ok" : lic.state === "grace" ? "ideb__warn" : "ideb__err"}`}>
            {lic.text}{lic.state === "online" && lic.checkedAt ? ` · checked ${hhmm(lic.checkedAt)}` : ""}
          </span></div>
        <div className="ideb__kv"><span className="ideb__k">MCU</span><span className="ideb__v ideb__mono">{view.mcu || "—"}</span></div>
      </header>

      <div className="ideb__main">
        <div className="ideb__head">
          <div>
            <h1 className="ideb__title">IDE Workspace &amp; Build</h1>
            <p className="ideb__sub">Create the IDE project from K-Stack output, keep it in sync, and build it here.</p>
          </div>
          <div className="ideb__actions">
            <button type="button" className="ideb__btn" disabled={!!busy || !view.workspace.exists}
              onClick={() => act("open", async () => { const r = await ideClient.open(id); setNotice({ text: r.message }); })}>
              {s.ide === "cmake" ? "Open folder" : `Open in ${ideDef?.label ?? "IDE"}`}
            </button>
            <button type="button" className="ideb__btn ideb__btn--hi" disabled={!!busy} onClick={() => void update()}>
              {busy === "update" ? "Updating…" : "Update workspace"}
            </button>
            <button type="button" className="ideb__btn" disabled={!!busy || running || !view.workspace.exists}
              onClick={() => act("clean", async () => { const r = await ideClient.clean(id); setNotice({ text: r.message }); })}>Clean</button>
            {running ? (
              <button type="button" className="ideb__btn" onClick={() => act("cancel", () => ideClient.cancel(id))}>Stop build</button>
            ) : (
              <button type="button" className="ideb__btn ideb__btn--go" disabled={!!busy || !view.ready.canBuild}
                title={view.ready.canBuild ? "" : view.ready.blockers.join("\n")} onClick={() => void runBuild()}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" /></svg>
                {busy === "build" ? "Starting…" : "Build"}
              </button>
            )}
          </div>
        </div>

        {error && <div className="ideb__error" role="alert">{error}</div>}
        {notice && (
          <div className="ideb__notice" role="status">
            {notice.text} <button type="button" className="ideb__link" onClick={() => setNotice(null)}>Close</button>
            {notice.steps && notice.steps.length > 0 && <ul>{notice.steps.map((st) => <li key={st}>{st}</li>)}</ul>}
          </div>
        )}
        {view.hosted && (
          <div className="ideb__notice">This site runs on a server: detection and builds run where AI Studio runs. Build in the IDE on your PC, or run AI Studio there (start.bat).</div>
        )}

        <div className="ideb__bar">
          <fieldset className="ideb__fs">
            <legend className="ideb__legend">IDE</legend>
            <div className="ideb__seg">
              {view.ides.map((i) => (
                <button key={i.id} type="button" className="ideb__segbtn" aria-pressed={s.ide === i.id} disabled={!!busy}
                  onClick={() => s.ide !== i.id && void setSetting({ ide: i.id })}>{i.label}</button>
              ))}
            </div>
          </fieldset>
          <label className="ideb__lbl">Toolchain
            <select className="ideb__input" value={s.toolchain} disabled={!!busy} onChange={(e) => void setSetting({ toolchain: e.target.value })}>
              {(ideDef?.toolchains ?? []).map((t) => {
                const found = inst?.toolchains.find((x) => x.id === t.id);
                return <option key={t.id} value={t.id}>{t.label}{found?.version ? ` ${found.version}` : found && !found.found ? " (not found)" : ""}</option>;
              })}
            </select>
          </label>
          <label className="ideb__lbl">Configuration
            <select className="ideb__input" value={s.configuration} disabled={!!busy} onChange={(e) => void setSetting({ configuration: e.target.value as "Debug" | "Release" })}>
              <option>Debug</option><option>Release</option>
            </select>
          </label>
          <label className="ideb__lbl">Workspace folder
            <input type="text" readOnly className="ideb__input ideb__input--path" value={s.folder} />
          </label>
        </div>

        <div className="ideb__tiles">
          <div className="ideb__tile"><div className="ideb__k">Workspace</div>
            <div className={`ideb__tilev ${view.workspace.state === "Up to date" ? "ideb__ok" : "ideb__warn"}`}>{view.workspace.state}</div>
            <div className="ideb__tilen">{view.workspace.at ? `${view.workspace.from === "template" ? "from template" : "generated"} · ${hhmm(view.workspace.at)}` : "not updated here yet"}</div></div>
          <div className="ideb__tile"><div className="ideb__k">Include paths</div>
            <div className={`ideb__tilev ${inc.inSync ? "ideb__ok" : "ideb__warn"}`}>{inc.inSync ? "In sync" : `${inc.pending.length} new folder${inc.pending.length === 1 ? "" : "s"}`}</div>
            <div className="ideb__tilen ideb__mono">{inc.inSync ? `${inc.paths.length} paths` : inc.pending.slice(0, 3).join(", ")}</div></div>
          <div className="ideb__tile"><div className="ideb__k">SWC + RTE</div>
            <div className="ideb__tilev">{swcCount} SWCs{hasRte ? " · RTE" : ""}</div>
            <div className="ideb__tilen">{hasRte ? "in project sources" : "RTE not generated yet"}</div></div>
          <div className="ideb__tile"><div className="ideb__k">Last build</div>
            <div className={`ideb__tilev ${last ? (last.status === "passed" ? "ideb__ok" : "ideb__err") : ""}`}>{last ? (last.status === "passed" ? "Passed" : last.status === "cancelled" ? "Stopped" : "Failed") : "None yet"}</div>
            <div className="ideb__tilen">{last ? `${last.errors} errors · ${last.warnings} warnings · ${Math.round(last.seconds)} s` : "—"}</div></div>
          <div className="ideb__tile"><div className="ideb__k">Output</div>
            <div className="ideb__tilev ideb__mono">{last?.outputs?.length ? last.outputs.join(" · ") : "—"}</div>
            <div className="ideb__tilen">{last?.outputDir ? `${last.outputDir}/ · ${hhmm(last.at)}` : ""}</div></div>
        </div>

        {inc.kstackNew.length > 0 && (
          <div className="ideb__banner" role="status">
            <div><strong>K-Stack added {inc.kstackNew.length} folder{inc.kstackNew.length === 1 ? "" : "s"} since the workspace was made.</strong>{" "}
              <span className="ideb__dim" style={{ color: "#c6d2de" }}>They are not on the IDE's include path yet, so the next build would miss them.</span></div>
            <button type="button" className="ideb__bannerbtn" disabled={!!busy}
              onClick={() => act("inc", async () => { const r = await ideClient.syncIncludes(id); setView((v) => (v ? { ...v, includes: r } : v)); await load(); })}>
              Add to include paths</button>
          </div>
        )}

        <BswCard view={view} rows={kstackRows} busy={!!busy}
          onCheck={() => act("lic", async () => { await refreshKStack(view.mcu); await load(); })}
          onCopy={(on) => void setSetting({ copyStatic: on })} />

        <RequiredModulesPanel projectId={id} data={mods} onChange={() => void load()} />

        <div className="ideb__cols">
          <section aria-label="Workspace" className="ideb__left">
            <FilesCard id={id} files={files} busy={!!busy} setFiles={setFiles} setAsk={setAsk} act={act} reload={load} />
            <IncludesCard id={id} view={view} busy={!!busy} setAsk={setAsk} act={act} reload={load} />
            <div className="ideb__card ideb__pad">
              <h2 className="ideb__h3">Ready to build</h2>
              <ul className="ideb__list">
                {view.ready.items.map((it) => (
                  <li key={it.label}>
                    <span><span className={it.state === "ok" ? "ideb__ok" : it.state === "warn" ? "ideb__warn" : "ideb__err"}>{it.state === "ok" ? "✓" : it.state === "warn" ? "●" : "✗"}</span> {it.label}</span>
                    <span className={it.state === "ok" ? "ideb__small" : it.state === "warn" ? "ideb__small ideb__warn" : "ideb__small ideb__err"}>{it.detail}</span>
                  </li>
                ))}
              </ul>
              {view.ready.blockers.length > 0 && (
                <ul className="ideb__list" aria-label="Why the build is blocked">
                  {view.ready.blockers.map((b) => <li key={b} className="ideb__err">{b}</li>)}
                </ul>
              )}
            </div>
            <InstallationsCard view={view} busy={!!busy} setAsk={setAsk} act={act} setView={setView} />
          </section>

          <section aria-label="Build" className="ideb__right">
            <div className="ideb__card">
              <div className="ideb__cardhead">
                <h2 className="ideb__h2">Build log</h2>
                <div className="ideb__row ideb__dim" style={{ fontSize: 12, gap: 10 }}>
                  {build?.id && <span>{build.configuration || s.configuration} · {build.toolchain || tcInst?.label} · {build.at ? hhmm(build.at) : ""}</span>}
                  {running ? <span className="ideb__warn">Building…</span>
                    : build?.status ? <span className={build.status === "passed" ? "ideb__ok" : "ideb__err"}>{build.status === "passed" ? `Finished in ${Math.round(build.seconds)} s` : `${build.status === "cancelled" ? "Stopped" : "Failed"} after ${Math.round(build.seconds)} s`}</span> : null}
                </div>
              </div>
              <div className={`ideb__progress ${running ? "ideb__progress--run" : build?.status && build.status !== "passed" ? "ideb__progress--fail" : ""}`}>
                <div style={{ width: running ? `${Math.min(95, 5 + log.length)}%` : build?.status ? "100%" : "0%" }} />
              </div>
              <div className="ideb__log" ref={logRef} data-testid="build-log">
                {log.length === 0 && <div className="ideb__dim">No build yet.</div>}
                {log.map((l, i) => {
                  const cls = l.startsWith("> ") ? "is-cmd" : /\berror\b|\b[EF]\d{3,}/i.test(l) ? "ideb__err" : /\bwarning\b|\bW\d{3,}/i.test(l) ? "ideb__warn" : /^Build finished/.test(l) ? "ideb__ok" : "";
                  return <div key={i} className={cls}>{l}</div>;
                })}
              </div>
            </div>

            <div className="ideb__card">
              <div className="ideb__cardhead">
                <h2 className="ideb__h2">Problems</h2>
                <div className="ideb__row">
                  {(["all", "error", "warning"] as const).map((f) => (
                    <button key={f} type="button" className="ideb__filter" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                      {f === "all" ? `All ${problems.length}` : f === "error" ? `Errors ${problems.filter((p) => p.severity === "error").length}` : `Warnings ${problems.filter((p) => p.severity === "warning").length}`}
                    </button>
                  ))}
                </div>
              </div>
              <div className="ideb__scroll">
                <table className="ideb__table">
                  <thead><tr><th>Sev.</th><th>Source</th><th>File : line</th><th>Message</th><th></th></tr></thead>
                  <tbody>
                    {shown.length === 0 && <tr><td colSpan={5} className="ideb__dim">No problems.</td></tr>}
                    {shown.map((p, i) => (
                      <tr key={i}>
                        <td className={p.severity === "error" ? "ideb__err" : "ideb__warn"}>{p.severity === "error" ? "Error" : "Warning"}</td>
                        <td><span className={`ideb__pill ${SOURCE_PILL[p.source]}`}>{p.source}</span></td>
                        <td className="ideb__mono" title={p.file}>{p.file.split("/").pop()}:{p.line}</td>
                        <td>{p.message}</td>
                        <td>
                          {p.source === "K-Stack" ? (
                            <button type="button" className="ideb__link" onClick={() => onOpenTab?.("dashboard")}>Open in Review</button>
                          ) : (
                            <button type="button" className="ideb__link" onClick={() => {
                              void navigator.clipboard?.writeText(`Fix this ${p.severity} in ${p.file}:${p.line}: ${p.message}`).catch(() => undefined);
                              setNotice({ text: "The problem was copied: paste it as the Agent's task." });
                              onOpenTab?.("agent");
                            }}>Ask Agent</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="ideb__row" style={{ alignItems: "stretch", gap: 12 }}>
              <div className="ideb__card ideb__pad" style={{ flex: "1 1 280px" }}>
                <h2 className="ideb__h3">Memory use</h2>
                {(build?.memory ?? []).length === 0 && <p className="ideb__small" style={{ margin: 0 }}>Shown after a build that passes (from the map file or the size tool).</p>}
                {(build?.memory ?? []).map((m) => {
                  const pct = m.total ? Math.round((100 * m.used) / m.total) : 0;
                  return (
                    <div key={m.name} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>{m.name}</span>
                        <span className="ideb__mono" style={{ color: "#c6d2de" }}>{kb(m.used)}{m.total ? ` / ${kb(m.total)} · ${pct}%` : ""}</span>
                      </div>
                      <div className="ideb__meter"><div style={{ width: `${m.total ? Math.max(1, pct) : 0}%` }} /></div>
                    </div>
                  );
                })}
              </div>
              <div className="ideb__card ideb__pad" style={{ flex: "1 1 220px" }}>
                <h2 className="ideb__h3">Build history</h2>
                <ul className="ideb__list" aria-label="Build history">
                  {view.build.history.length === 0 && <li className="ideb__dim">No builds yet.</li>}
                  {view.build.history.map((h) => (
                    <li key={h.id}>
                      <button type="button" className="ideb__link" style={{ color: "inherit", textDecoration: "none" }} onClick={() => void showBuild(h.id)}>
                        {dateTime(h.at)} · {h.configuration}{h.clean ? " (clean)" : ""}
                      </button>
                      <span className={h.status === "passed" ? "ideb__ok" : "ideb__err"}>
                        {h.status === "passed" ? `Passed${h.warnings ? ` · ${h.warnings} W` : ""}` : h.status === "cancelled" ? "Stopped" : `${h.errors} error${h.errors === 1 ? "" : "s"}`}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
        </div>
      </div>
      {ask && <AskDialog ask={ask} close={() => setAsk(null)} />}
    </div>
  );
}

// ------------------------------------------------------------ BSW modules
function BswCard({ view, rows, busy, onCheck, onCopy }: {
  view: IdeView; rows: IdeView["modules"]["modules"]; busy: boolean; onCheck: () => void; onCopy: (on: boolean) => void;
}) {
  return (
    <div className="ideb__card">
      <div className="ideb__cardhead">
        <div><h2 className="ideb__h2">BSW modules</h2>
          <p className="ideb__cardsub">Static source from the K-Stack install, configuration generated for this project. Licenses come from the K-Stack license server.</p></div>
        <div className="ideb__row" style={{ gap: 8 }}>
          <button type="button" className="ideb__btn ideb__btn--sm" disabled={busy} onClick={onCheck}>Check licenses again</button>
          <label className="ideb__chk"><input type="checkbox" checked={view.settings.copyStatic} disabled={busy} onChange={(e) => onCopy(e.target.checked)} />Copy static source into project</label>
        </div>
      </div>
      <div className="ideb__scroll">
        <table className="ideb__table">
          <thead><tr><th>Module</th><th>License</th><th>Static source</th><th>Version check</th><th>Configuration</th><th>In build</th></tr></thead>
          <tbody>
            {rows.map((m) => {
              const l = LIC[m.license?.state ?? "unknown"];
              const off = !m.inBuild;
              return (
                <tr key={m.name} className={off ? "ideb__tr--off" : ""}>
                  <td style={{ fontWeight: 500 }}>{m.name}</td>
                  <td><span className={`ideb__pill ${l.cls}`} title={m.license?.message}>{l.text(m.license?.daysLeft ?? null)}</span></td>
                  <td className="ideb__mono" style={{ color: "#c6d2de" }}>{m.static?.shown ? `${m.static.shown}${m.static.version ? ` · ${m.static.version}` : ""}` : "Not available"}</td>
                  <td className={m.versionCheck?.status === "ok" ? "ideb__ok" : m.versionCheck?.status === "error" ? "ideb__err" : m.versionCheck?.status === "warn" ? "ideb__warn" : "ideb__dim"}>
                    {m.static?.shown ? m.versionCheck?.text : "—"}</td>
                  <td className="ideb__mono">{m.config?.shown ? `${m.config.shown}${m.config.at ? ` · ${hhmm(m.config.at)}` : ""}` : "Not generated"}</td>
                  <td className={off ? "" : "ideb__ok"}>{off ? <>No · {m.license?.state === "not-licensed" ? <span>Request license in K-Stack</span> : m.why}</> : "Yes"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="ideb__cardfoot">
        Build stops if a licensed module needs one that is not licensed, or if static source and generated configuration have different major versions.
        {!view.modules.kstackRoot && " K-Stack's install folder is not known: set KSTACK_ROOT on the server, or Set path for K-Stack below."}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ project files
type Act = (name: string, fn: () => Promise<unknown>) => Promise<unknown>;

async function filesOfDrop(dt: DataTransfer): Promise<{ name: string; file: File }[]> {
  const out: { name: string; file: File }[] = [];
  const entries = Array.from(dt.items ?? []).map((i) => (i as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.()).filter(Boolean) as
    { isFile: boolean; isDirectory: boolean; name: string; fullPath: string; file?: (cb: (f: File) => void) => void; createReader?: () => { readEntries: (cb: (e: unknown[]) => void) => void } }[];
  if (!entries.length) return Array.from(dt.files).map((f) => ({ name: f.name, file: f }));
  const walk = async (e: (typeof entries)[number]): Promise<void> => {
    if (e.isFile && e.file) {
      const f = await new Promise<File>((res) => e.file!(res));
      out.push({ name: e.fullPath.replace(/^\//, ""), file: f });
    } else if (e.isDirectory && e.createReader) {
      const reader = e.createReader();
      const kids = await new Promise<unknown[]>((res) => reader.readEntries(res));
      for (const k of kids) await walk(k as (typeof entries)[number]);
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

function FilesCard({ id, files, busy, setFiles, setAsk, act, reload }: {
  id: string; files: FilesView | null; busy: boolean; setFiles: (f: FilesView) => void; setAsk: (a: Ask) => void; act: Act; reload: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set(["src", "src/app", "drivers"]));
  const [sel, setSel] = useState<FileNode | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const nodes = files?.nodes ?? [];
  const opened = useRef(false);
  useEffect(() => {                                   // the top-level folders start open, as in the IDE
    if (opened.current || !nodes.length) return;
    opened.current = true;
    setOpen((o) => new Set([...o, ...nodes.filter((n) => n.type === "dir" && n.depth === 0).map((n) => n.path)]));
  }, [nodes]);
  const visible = useMemo(() => nodes.filter((n) => {
    const parts = n.path.split("/");
    for (let i = 1; i < parts.length; i++) if (!open.has(parts.slice(0, i).join("/"))) return false;
    return true;
  }), [nodes, open]);
  const target = sel ? (sel.type === "dir" ? sel.path : sel.path.split("/").slice(0, -1).join("/")) : "src/app";
  const into = sel && !sel.protected ? target : "src/app";

  const done = async (f: FilesView) => { setFiles(f); await reload(); };
  const upload = (list: { name: string; file: Blob }[], folder = into) =>
    list.length ? act("files", async () => done(await ideClient.upload(id, folder, list))) : Promise.resolve();

  return (
    <div className="ideb__card ideb__pad">
      <div className="ideb__row" style={{ justifyContent: "space-between" }}><h2 className="ideb__h3">Project files</h2>
        <span className="ideb__small">{files?.name ?? ""}/</span></div>
      <div className="ideb__row">
        <button type="button" className="ideb__btn ideb__btn--sm ideb__btn--hi" disabled={busy || !files} onClick={() => fileRef.current?.click()}>+ Add files</button>
        <button type="button" className="ideb__btn ideb__btn--sm ideb__btn--hi" disabled={busy || !files} onClick={() => folderRef.current?.click()}>+ Add folder</button>
        <button type="button" className="ideb__btn ideb__btn--sm" disabled={busy || !files}
          onClick={() => setAsk({ title: "New folder", label: `Folder name (in ${into})`, value: "", onOk: (v) => act("files", async () => done(await ideClient.newFolder(id, into, v))) as Promise<void> })}>New folder</button>
        <button type="button" className="ideb__btn ideb__btn--sm" disabled={busy || !sel?.movable}
          title={sel && !sel.movable ? "Only src/app and folders you added can be moved or renamed." : ""}
          onClick={() => sel && setAsk({ title: "Move / rename", label: "New path in the project", value: sel.path, onOk: (v) => act("files", async () => done(await ideClient.move(id, sel.path, v))) as Promise<void> })}>Move / rename</button>
        <button type="button" className="ideb__btn ideb__btn--sm" disabled={busy || !sel}
          onClick={() => sel && act("files", async () => done(await ideClient.exclude(id, sel.path, !sel.excluded)))}>{sel?.excluded ? "Include in build" : "Exclude from build"}</button>
        <input ref={fileRef} type="file" multiple hidden aria-label="Files to add" accept=".c,.h,.s,.asm,.inc,.lsl,.ld"
          onChange={(e) => { const l = Array.from(e.target.files ?? []).map((f) => ({ name: f.name, file: f })); e.target.value = ""; void upload(l); }} />
        <input ref={folderRef} type="file" multiple hidden aria-label="Folder to add" {...({ webkitdirectory: "" } as Record<string, string>)}
          onChange={(e) => { const l = Array.from(e.target.files ?? []).map((f) => ({ name: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, file: f })); e.target.value = ""; void upload(l, sel && !sel.protected ? target : "drivers"); }} />
      </div>
      {!files ? <p className="ideb__small">The IDE project has not been created yet: use Update workspace.</p> : (
        <div className="ideb__tree" role="tree" aria-label="Project files">
          {visible.map((n) => (
            <button key={n.path} type="button" role="treeitem" aria-selected={sel?.path === n.path} aria-expanded={n.type === "dir" ? open.has(n.path) : undefined}
              className={`ideb__node ${n.excluded ? "ideb__node--ex" : ""} ${drag && n.type === "dir" && !n.protected && drag !== n.path ? "ideb__node--drop" : ""}`}
              style={{ paddingLeft: 6 + n.depth * 14 }} draggable={n.movable}
              onDragStart={(e) => { setDrag(n.path); e.dataTransfer.setData("text/x-karnex-path", n.path); }}
              onDragEnd={() => setDrag(null)}
              onDragOver={(e) => { if (n.type === "dir" && !n.protected) e.preventDefault(); }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const src = e.dataTransfer.getData("text/x-karnex-path");
                setDrag(null);
                if (src && src !== n.path) void act("files", async () => done(await ideClient.move(id, src, `${n.path}/${src.split("/").pop()}`)));
                else if (!src) void filesOfDrop(e.dataTransfer).then((l) => upload(l, n.path));
              }}
              onClick={() => {
                setSel(n);
                if (n.type === "dir") setOpen((o) => { const x = new Set(o); if (x.has(n.path)) x.delete(n.path); else x.add(n.path); return x; });
              }}>
              <span className="ideb__nodename">{n.type === "dir" ? (open.has(n.path) ? "▾ " : "▸ ") : ""}{n.name}{n.type === "dir" ? "/" : ""}
                {n.linked && <span className="ideb__dim"> linked{n.files ? ` · ${n.files} files` : ""}</span>}</span>
              <span className={`ideb__tag ideb__tag--${n.excluded ? "x" : n.origin}`}>{n.excluded ? "Excluded" : ORIGIN_TAG[n.origin] ?? n.origin}</span>
            </button>
          ))}
          {files.truncated && <div className="ideb__small">… more files not shown</div>}
        </div>
      )}
      <div className={`ideb__drop ${dropOn ? "ideb__drop--on" : ""}`} data-testid="drop-zone"
        onDragOver={(e) => { e.preventDefault(); setDropOn(true); }} onDragLeave={() => setDropOn(false)}
        onDrop={(e) => { e.preventDefault(); setDropOn(false); void filesOfDrop(e.dataTransfer).then((l) => upload(l)); }}>
        Drop .c / .h files or folders here (into {into}), or drag inside the tree to restructure
      </div>
      <p className="ideb__small" style={{ margin: 0 }}>Files under src/app are never overwritten. gen/, swc/ and rte/ are refreshed on Update workspace; gen/, template libraries and static BSW cannot be moved.</p>
    </div>
  );
}

// ------------------------------------------------------------ include paths
function IncludesCard({ id, view, busy, setAsk, act, reload }: {
  id: string; view: IdeView; busy: boolean; setAsk: (a: Ask) => void; act: Act; reload: () => Promise<unknown>;
}) {
  const inc = view.includes;
  const manual = inc.paths.filter((p) => p.kind === "manual").map((p) => p.path);
  const save = (b: { manual?: string[]; defines?: string[]; autoInclude?: boolean }) =>
    act("inc", async () => { await ideClient.setIncludes(id, b); await reload(); });
  const dups = Object.entries(inc.duplicates);
  return (
    <div className="ideb__card ideb__pad">
      <div className="ideb__row" style={{ justifyContent: "space-between" }}><h2 className="ideb__h3">Include paths</h2>
        <label className="ideb__chk" style={{ fontSize: 11 }}><input type="checkbox" checked={inc.autoInclude} disabled={busy} onChange={(e) => void save({ autoInclude: e.target.checked })} />Add header folders automatically</label></div>
      <ul className="ideb__list ideb__list--mono" aria-label="Include paths">
        {inc.paths.map((p) => (
          <li key={p.path} className={p.new ? (p.origin === "kstack" ? "ideb__warn" : "ideb__ok") : ""}>
            <span>{p.path === "." ? "./" : `${p.path}/`}</span>
            <span className={p.new ? "" : "ideb__dim"}>
              {p.kind === "manual" ? <>manual <button type="button" className="ideb__x" aria-label={`Remove ${p.path}`} onClick={() => void save({ manual: manual.filter((m) => m !== p.path) })}>×</button></>
                : p.new ? (p.origin === "kstack" ? "pending" : "new · auto") : p.origin === "template" ? "template" : "auto"}
            </span>
          </li>
        ))}
        {inc.paths.length === 0 && <li className="ideb__dim">No header folders yet.</li>}
      </ul>
      {dups.length > 0 && (
        <div className="ideb__small ideb__warn" role="alert">
          Same header name in more than one folder: {dups.map(([h, d]) => `${h} (${d.join(", ")})`).join("; ")}. The compiler takes the first on the path.
        </div>
      )}
      {inc.defines.length > 0 && <div className="ideb__small ideb__mono">-D {inc.defines.join("  -D ")}</div>}
      <div className="ideb__row">
        <button type="button" className="ideb__btn ideb__btn--sm" disabled={busy}
          onClick={() => setAsk({ title: "Add include path", label: "Folder (in the project, or a full path)", value: "", onOk: (v) => save({ manual: [...manual, v] }) as Promise<void> })}>+ Add path</button>
        <button type="button" className="ideb__btn ideb__btn--sm" disabled={busy}
          onClick={() => setAsk({ title: "Preprocessor defines", label: "One per line (NAME or NAME=VALUE), for Debug and Release", value: inc.defines.join("\n"), multiline: true,
            onOk: (v) => save({ defines: v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) }) as Promise<void> })}>Preprocessor defines</button>
        {!inc.inSync && <button type="button" className="ideb__btn ideb__btn--sm ideb__btn--hi" disabled={busy}
          onClick={() => act("inc", async () => { await ideClient.syncIncludes(id); await reload(); })}>Write include paths</button>}
      </div>
      <p className="ideb__small" style={{ margin: 0 }}>Any folder that holds a .h file is added for Debug and Release, and written to .cproject and CMakeLists.txt. Moved or renamed folders are updated too. Two headers with the same name show a warning.</p>
    </div>
  );
}

// ------------------------------------------------------------ installations
function InstallationsCard({ view, busy, setAsk, act, setView }: {
  view: IdeView; busy: boolean; setAsk: (a: Ask) => void; act: Act; setView: (f: (v: IdeView | null) => IdeView | null) => void;
}) {
  const put = (installations: IdeView["installations"]) => setView((v) => (v ? { ...v, installations } : v));
  const status = (st: string, range: string) => ({
    ok: { cls: "ideb__ok", text: "OK" }, old: { cls: "ideb__warn", text: "Update needed" }, new: { cls: "ideb__warn", text: "Newer than supported" },
    missing: { cls: "ideb__err", text: "Not found" }, unknown: { cls: "ideb__warn", text: "Version not read" },
  } as Record<string, { cls: string; text: string }>)[st] ?? { cls: "", text: range };
  const setPath = (toolId: string, label: string) => setAsk({
    title: `Set path: ${label}`, label: "Program or install folder on the computer where AI Studio runs", value: "",
    onOk: (p) => act("path", async () => put(await ideClient.setPath(toolId, p))) as Promise<void>,
  });
  return (
    <div className="ideb__card ideb__pad">
      <div className="ideb__row" style={{ justifyContent: "space-between" }}><h2 className="ideb__h3">IDE installations</h2>
        <button type="button" className="ideb__btn ideb__btn--xs" disabled={busy} onClick={() => act("scan", async () => put(await ideClient.scan()))}>{busy ? "…" : "Scan again"}</button></div>
      <div className="ideb__scroll">
        <table className="ideb__table ideb__table--tight">
          <thead><tr><th>IDE · toolchain</th><th>Installed</th><th>Supported</th></tr></thead>
          <tbody>
            {view.installations.ides.map((i) => {
              const tc = i.id === view.settings.ide ? i.toolchains.find((t) => t.id === view.settings.toolchain) : (i.toolchains.find((t) => t.found) ?? i.toolchains[0]);
              const worst = !i.found ? i : tc && tc.status !== "ok" ? tc : i;
              const st = status(worst.status, worst.rangeText);
              return (
                <tr key={i.id} className={i.found ? "" : "ideb__tr--off"}>
                  <td>{i.label}{tc && <div className="ideb__small">{tc.label}</div>}</td>
                  <td className="ideb__mono">{i.found ? i.version || "?" : "Not installed"}
                    {tc && <div className={`ideb__small ${tc.found ? "" : "ideb__err"}`}>{tc.found ? tc.version || "?" : "not found"}</div>}</td>
                  <td className={st.cls}>{worst.rangeText}
                    <div className="ideb__small" style={{ color: "inherit" }}>
                      {worst.status === "missing" ? <button type="button" className="ideb__link" onClick={() => setPath(worst.id, worst.label)}>Set path</button> : st.text}
                    </div></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="ideb__small" style={{ margin: 0 }}>Found from the registry and default install folders. Build is blocked when the selected IDE or its compiler is missing or outside the supported range.
        {" "}<button type="button" className="ideb__link" onClick={() => setPath("kstack", "K-Stack install folder")}>Set K-Stack folder</button></p>
    </div>
  );
}

function AskDialog({ ask, close }: { ask: NonNullable<Ask>; close: () => void }) {
  const [v, setV] = useState(ask.value);
  return (
    <div className="ideb__dialog" role="dialog" aria-modal="true" aria-label={ask.title}>
      <form className="ideb__dialogbox" onSubmit={async (e) => { e.preventDefault(); close(); await ask.onOk(v.trim()); }}>
        <h2 className="ideb__h3">{ask.title}</h2>
        <label className="ideb__lbl" style={{ textTransform: "none", letterSpacing: 0 }}>{ask.label}
          {ask.multiline ? <textarea className="ideb__input ideb__mono" rows={6} value={v} onChange={(e) => setV(e.target.value)} autoFocus />
            : <input className="ideb__input ideb__mono" value={v} onChange={(e) => setV(e.target.value)} autoFocus />}
        </label>
        <div className="ideb__row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="ideb__btn ideb__btn--sm" onClick={close}>Cancel</button>
          <button type="submit" className="ideb__btn ideb__btn--sm ideb__btn--hi" disabled={!v.trim() && !ask.multiline}>OK</button>
        </div>
      </form>
    </div>
  );
}
