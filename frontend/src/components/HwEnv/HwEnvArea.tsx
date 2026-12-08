import { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types/project";
import {
  hwEnvClient, type BringUp, type Connector, type HwEnvDraft, type HwEnvSettings, type HwEnvView, type Instrument, type SoftwareRow, type ToolLicense,
} from "../../api/hwEnvClient";
import "../IdeBuild/ideBuild.css";
import "../DevEnv/devEnv.css";
import "./hwEnv.css";

// Tool and Environment Setup (Hardware Design): the hardware twin of Software Design's Development Environment Setup
// (KARNEX, 2026-12-08; approved mock-up https://claude.ai/artifact/DrTBQmzZXBvnxPmz9hah8S). Two tabs: the design
// environment (EDA tool, libraries, form factor, rules, export pack) and the test environment (bench instruments,
// test software, bring-up checks, V&V's HIL read only). Every saved change is recorded as HWENV-nn.

const LIC: Record<string, string> = { licensed: "ideb__ok", expired: "ideb__err" };
/** "Licensed · standalone · until 2027-03-31", "Expired 2025-06-15", "Licence managed by Altium (on-demand / server)". */
function licenceShort(l: ToolLicense): string {
  if (l.state === "licensed") return `Licensed${l.type ? ` · ${l.type}` : ""}${l.expiry ? ` · until ${l.expiry}` : ""}`;
  if (l.state === "expired") return `Licence expired ${l.expiry}`;
  if (l.state === "managed by Altium") return `Licence managed by Altium (${l.type || "on-demand / server"})`;
  return "Licence unknown";
}

const DOT: Record<string, string> ={ ok: "denv__dot--ok", warn: "denv__dot--warn", error: "denv__dot--err" };

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short" })} ${d.toTimeString().slice(0, 5)}`;
}

const DESIGN_KEYS: (keyof HwEnvSettings)[] = [
  "edaTool", "edaVersion", "edaLicense", "edaProject", "hwFolder", "symbolLib", "footprintLib", "modelLib", "partsSource",
  "automotiveOnly", "needFootprint3d", "secondSource", "outline", "outlinePreset", "outlineFile", "width", "height", "thickness",
  "layers", "copper", "holes", "connectors", "dfmProfile", "ipcClass", "minTrack", "minGap", "minDrill", "hvClearance", "exports", "exportFolder",
];
const BENCH_KEYS: (keyof HwEnvSettings)[] = ["instruments", "software", "bringup"];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Tab = "design" | "test";

export function HwEnvArea({ project, onOpenTab }: { project: Project; onOpenTab?: (tab: string) => void }) {
  const id = project.id;
  const [view, setView] = useState<HwEnvView | null>(null);
  const [draft, setDraft] = useState<HwEnvDraft>({});
  const [tab, setTab] = useState<Tab>("design");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; steps?: string[] } | null>(null);
  const [busy, setBusy] = useState("");

  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy("");
    }
  };

  const load = useCallback(async () => {
    try {
      setView(await hwEnvClient.view(id));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const cur = useMemo<HwEnvSettings | null>(() => (view ? { ...view.settings, ...draft } as HwEnvSettings : null), [view, draft]);

  if (!view || !cur) {
    return (
      <div className="ideb denv hwenv">
        <div className="ideb__main" style={{ paddingTop: 18 }}>
          <h1 className="ideb__title">Tool and Environment Setup</h1>
          {error ? <div className="ideb__error" role="alert">{error}</div> : <p className="ideb__sub">Loading…</p>}
        </div>
      </div>
    );
  }

  const changedOf = (keys: (keyof HwEnvSettings)[]) => keys.filter((k) => k in draft && !same(draft[k], view.settings[k]));
  const designChanged = changedOf(DESIGN_KEYS);
  const benchChanged = changedOf(BENCH_KEYS);
  const changed = [...designChanged, ...benchChanged];
  const set = (patch: HwEnvDraft) => setDraft((d) => ({ ...d, ...patch }));
  const body = (keys: (keyof HwEnvSettings)[]) => Object.fromEntries(keys.map((k) => [k, cur[k]])) as HwEnvDraft;
  const configured = view.configured.configured;

  const save = () => act("save", async () => {
    const v = await hwEnvClient.save(id, body(changed));
    setView(v);
    setDraft({});
    setNotice({ text: v.record.id ? `Saved as ${v.record.id}.` : "Saved." });
  });
  const generate = () => act("generate", async () => {
    if (designChanged.length) await hwEnvClient.save(id, body(designChanged));
    const v = await hwEnvClient.generate(id);
    setView(v);
    setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !DESIGN_KEYS.includes(k as keyof HwEnvSettings))));
    setNotice({ text: "Workspace generated.", steps: v.steps });
  });
  const applyBench = () => act("bench", async () => {
    const v = await hwEnvClient.bench(id, body(BENCH_KEYS));
    setView(v);
    setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !BENCH_KEYS.includes(k as keyof HwEnvSettings))));
    setNotice({ text: `Applied to the bench${v.record.id ? ` (${v.record.id})` : ""}.` });
  });
  const checkPc = () => act("scan", async () => {
    const v = await hwEnvClient.checkPc(id);
    setView(v);
    const found = v.scan?.tools.filter((t) => t.status === "found").length ?? 0;
    setNotice({ text: v.scan?.hosted ? "This site runs on a server: the tools on your PC could not be checked from here."
      : `Checked this PC: ${found} of ${v.scan?.tools.length ?? 0} tools found.` });
  });

  const issues = view.checks.filter((c) => c.level !== "ok").length;
  const errors = view.checks.filter((c) => c.level === "error").length;
  const tool = view.choices.edaTools.find((t) => t.id === cur.edaTool);
  const foundTool = view.scan?.tools.find((t) => t.id === cur.edaTool);

  // list editing
  const rows = <T,>(key: "connectors" | "instruments" | "software" | "bringup") => (cur[key] as unknown as T[]);
  const setRow = <T,>(key: "connectors" | "instruments" | "software" | "bringup", i: number, patch: Partial<T>) =>
    set({ [key]: rows<T>(key).map((r, j) => (j === i ? { ...r, ...patch } : r)) } as HwEnvDraft);
  const addRow = <T,>(key: "connectors" | "instruments" | "software" | "bringup", row: T) => set({ [key]: [...rows<T>(key), row] } as HwEnvDraft);
  const delRow = (key: "connectors" | "instruments" | "software" | "bringup", i: number) =>
    set({ [key]: rows<unknown>(key).filter((_r, j) => j !== i) } as HwEnvDraft);
  const toggleExport = (x: string) => set({ exports: cur.exports.includes(x) ? cur.exports.filter((e) => e !== x) : [...cur.exports, x] });

  const w = parseFloat(cur.width) || 0;
  const h = parseFloat(cur.height) || 0;

  return (
    <div className="ideb denv hwenv" data-testid="hw-env">
      <div className="ideb__main" style={{ paddingTop: 14 }}>
        <div className="ideb__head">
          <div style={{ maxWidth: 760 }}>
            <h1 className="ideb__title">Tool and Environment Setup</h1>
            <p className="ideb__sub">The tools this hardware is designed and tested with: the EDA tool, libraries and parts, the board's form
              factor, design rules and export pack, and the bench. Set once for the project; change it when a tool changes. The other
              Hardware Design stages keep to these limits.</p>
          </div>
          <div className="ideb__actions">
            <button type="button" className="ideb__btn" disabled={!!busy} aria-busy={busy === "scan"} onClick={() => void checkPc()}>
              {busy === "scan" ? "Checking this PC…" : "Check this PC"}</button>
            <button type="button" className="ideb__btn ideb__btn--hi" disabled={!!busy || !changed.length} onClick={() => void save()}>
              {busy === "save" ? "Saving…" : "Save environment"}</button>
            {tab === "design" ? (
              <button type="button" className="ideb__btn ideb__btn--go" disabled={!!busy || !view.created} onClick={() => void generate()}
                title={view.created ? `Make ${cur.hwFolder || "06_Hardware"} with its folders and the environment file` : "Make the project folder first"}>
                {busy === "generate" ? "Generating…" : "Generate workspace"}</button>
            ) : (
              <button type="button" className="ideb__btn ideb__btn--go" disabled={!!busy} onClick={() => void applyBench()}>
                {busy === "bench" ? "Applying…" : "Apply to bench"}</button>
            )}
          </div>
        </div>

        <div className={`denv__state ${configured ? "denv__state--ok" : "denv__state--todo"}`} role="status" aria-label="Environment state">
          {configured ? (
            <span><strong>Configured</strong> {when(view.configured.at)}{view.configured.by ? ` by ${view.configured.by}` : ""}
              {view.record.id ? ` · ${view.record.id}` : ""}. Set once for the project: change it when a tool changes; each change is recorded.</span>
          ) : (
            <span><strong>Not configured yet.</strong> Set this up once for the project, before Hardware architecture.</span>
          )}
        </div>

        {error && <div className="ideb__error" role="alert">{error}</div>}
        {notice && (
          <div className="ideb__notice" role="status">
            {notice.text} <button type="button" className="ideb__link" onClick={() => setNotice(null)}>Close</button>
            {notice.steps && notice.steps.length > 0 && <ul>{notice.steps.map((st) => <li key={st}>{st}</li>)}</ul>}
          </div>
        )}
        {changed.length > 0 && <div className="ideb__banner" role="status"><span>{changed.length} change{changed.length === 1 ? "" : "s"} not saved yet.</span>
          <button type="button" className="ideb__bannerbtn" onClick={() => setDraft({})}>Undo</button></div>}
        {!view.created && (
          <div className="ideb__notice">This project has no project folder yet: make it in{" "}
            <button type="button" className="ideb__link" onClick={() => onOpenTab?.("devenv")}>Development Environment Setup</button>.</div>
        )}

        <div className="denv__tiles">
          <div className="ideb__tile"><div className="ideb__k">EDA tool</div>
            <div className={`ideb__tilev ${foundTool?.status === "found" ? "ideb__ok" : "ideb__warn"}`}>{tool?.label ?? cur.edaTool} {cur.edaVersion}</div>
            <div className="ideb__tilen">{foundTool ? (foundTool.status === "found" ? `installed ${foundTool.version}${foundTool.license ? ` · ${licenceShort(foundTool.license)}` : ""}` : foundTool.status === "missing" ? "not found here" : "not checked") : "not checked yet"}</div></div>
          <div className="ideb__tile"><div className="ideb__k">Board</div>
            <div className="ideb__tilev">{w && h ? `${cur.width} × ${cur.height} mm` : "Size open"}</div>
            <div className="ideb__tilen">{cur.layers} layers · IPC class {cur.ipcClass}</div></div>
          <div className="ideb__tile"><div className="ideb__k">Bench</div>
            <div className="ideb__tilev">{cur.instruments.filter((i) => i.model).length} of {cur.instruments.length} instruments</div>
            <div className="ideb__tilen">{cur.bringup.length} bring-up checks</div></div>
          <div className="ideb__tile"><div className="ideb__k">Environment</div>
            <div className={`ideb__tilev ${errors ? "ideb__err" : issues ? "ideb__warn" : "ideb__ok"}`}>{issues ? `${issues} to look at` : "Ready"}</div>
            <div className="ideb__tilen">{view.design.made ? `Design ${view.design.docId} · ${view.design.mcu}` : "No hardware design yet"}</div></div>
        </div>

        <div className="ideb__seg hwenv__tabs" role="tablist" aria-label="Environment">
          <button type="button" role="tab" className="ideb__segbtn" aria-selected={tab === "design"} aria-pressed={tab === "design"} onClick={() => setTab("design")}>Design environment</button>
          <button type="button" role="tab" className="ideb__segbtn" aria-selected={tab === "test"} aria-pressed={tab === "test"} onClick={() => setTab("test")}>Test environment</button>
        </div>

        <div className="denv__cols">
          <div className="denv__left">
            {tab === "design" ? (
              <>
                <section className="ideb__card ideb__pad denv__sec" aria-label="EDA tool">
                  <h2 className="ideb__h3">1 · EDA tool</h2>
                  <div className="ideb__seg" role="group" aria-label="EDA tool choice">
                    {view.choices.edaTools.map((t) => (
                      <button key={t.id} type="button" className="ideb__segbtn" aria-pressed={cur.edaTool === t.id} onClick={() => set({ edaTool: t.id })}>{t.label}</button>
                    ))}
                  </div>
                  <div className="denv__grid">
                    <label className="ideb__lbl">Version
                      <input className="ideb__input" value={cur.edaVersion} placeholder={foundTool?.version || "For example 8.0"} onChange={(e) => set({ edaVersion: e.target.value })} /></label>
                    <label className="ideb__lbl">Licence
                      <select className="ideb__input" value={cur.edaLicense} onChange={(e) => set({ edaLicense: e.target.value })}>
                        {view.choices.licenses.map((l) => <option key={l} value={l}>{l}</option>)}</select></label>
                    {foundTool?.status === "found" && (
                      <p className="ideb__small denv__wide" style={{ margin: 0 }} aria-label="Found on this PC for the EDA tool">
                        Found on this PC: {tool?.label} {foundTool.version || "(version not read)"}
                        {foundTool.license && <> · <span className={LIC[foundTool.license.state] ?? "ideb__warn"}>{licenceShort(foundTool.license)}</span></>}
                        {foundTool.license && foundTool.license.state !== "licensed" ? ". Confirm the licence above." : ""}
                      </p>
                    )}
                    <label className="ideb__lbl denv__wide">Project file
                      <input className="ideb__input ideb__mono" value={cur.edaProject} placeholder={`Made by Generate workspace (${tool?.project ?? ""})`} onChange={(e) => set({ edaProject: e.target.value })} /></label>
                    <label className="ideb__lbl denv__wide">Hardware project folder
                      <input className="ideb__input ideb__mono" value={cur.hwFolder} placeholder="<project>\06_Hardware" onChange={(e) => set({ hwFolder: e.target.value })} /></label>
                  </div>
                  <div className="denv__tree ideb__mono" aria-label="Hardware folders">
                    <div className="ideb__dim">{cur.hwFolder || "06_Hardware"}</div>
                    {view.folders.map((f) => (
                      <div key={f.name} className="denv__treerow"><span className="denv__tname">{f.name}</span>
                        <span className={f.exists ? "ideb__ok" : "ideb__dim"}>{f.exists ? "exists" : "not made yet"}</span></div>
                    ))}
                  </div>
                </section>

                <section className="ideb__card ideb__pad denv__sec" aria-label="Libraries and parts">
                  <h2 className="ideb__h3">2 · Libraries and parts</h2>
                  <div className="denv__grid">
                    <label className="ideb__lbl denv__wide">Symbol library
                      <input className="ideb__input ideb__mono" value={cur.symbolLib} placeholder="Folder or library file" onChange={(e) => set({ symbolLib: e.target.value })} /></label>
                    <label className="ideb__lbl denv__wide">Footprint library
                      <input className="ideb__input ideb__mono" value={cur.footprintLib} placeholder="Folder or library file" onChange={(e) => set({ footprintLib: e.target.value })} /></label>
                    <label className="ideb__lbl denv__wide">3D models (STEP)
                      <input className="ideb__input ideb__mono" value={cur.modelLib} placeholder="Folder of STEP models" onChange={(e) => set({ modelLib: e.target.value })} /></label>
                    <label className="ideb__lbl denv__wide">Parts source for the BOM
                      <select className="ideb__input" value={cur.partsSource} onChange={(e) => set({ partsSource: e.target.value })}>
                        {view.choices.partsSources.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
                  </div>
                  <div className="hwenv__checks">
                    <label><input type="checkbox" checked={cur.automotiveOnly} onChange={(e) => set({ automotiveOnly: e.target.checked })} /> Automotive grade only (AEC-Q100 / Q200)</label>
                    <label><input type="checkbox" checked={cur.needFootprint3d} onChange={(e) => set({ needFootprint3d: e.target.checked })} /> A part needs a footprint and a 3D model</label>
                    <label><input type="checkbox" checked={cur.secondSource} onChange={(e) => set({ secondSource: e.target.checked })} /> Allow a second source</label>
                  </div>
                </section>

                <section className="ideb__card ideb__pad denv__sec" aria-label="Form factor">
                  <h2 className="ideb__h3">3 · Form factor</h2>
                  <div className="ideb__seg" role="group" aria-label="Outline from">
                    {[["preset", "Preset"], ["dxf", "Enclosure DXF"], ["step", "Enclosure STEP"]].map(([k, l]) => (
                      <button key={k} type="button" className="ideb__segbtn" aria-pressed={cur.outline === k} onClick={() => set({ outline: k })}>{l}</button>
                    ))}
                  </div>
                  <div className="denv__grid">
                    {cur.outline === "preset" ? (
                      <label className="ideb__lbl denv__wide">Preset
                        <input className="ideb__input" value={cur.outlinePreset} placeholder="For example Karnex Open ECU housing" onChange={(e) => set({ outlinePreset: e.target.value })} /></label>
                    ) : (
                      <label className="ideb__lbl denv__wide">Enclosure file ({cur.outline.toUpperCase()})
                        <input className="ideb__input ideb__mono" value={cur.outlineFile} placeholder={`Path of the enclosure .${cur.outline}`} onChange={(e) => set({ outlineFile: e.target.value })} /></label>
                    )}
                    <label className="ideb__lbl">Width (mm)<input className="ideb__input" inputMode="decimal" value={cur.width} onChange={(e) => set({ width: e.target.value })} /></label>
                    <label className="ideb__lbl">Height (mm)<input className="ideb__input" inputMode="decimal" value={cur.height} onChange={(e) => set({ height: e.target.value })} /></label>
                    <label className="ideb__lbl">Thickness (mm)<input className="ideb__input" inputMode="decimal" value={cur.thickness} onChange={(e) => set({ thickness: e.target.value })} /></label>
                    <label className="ideb__lbl">Layers<input className="ideb__input" inputMode="numeric" value={cur.layers} onChange={(e) => set({ layers: e.target.value })} /></label>
                    <label className="ideb__lbl">Copper<input className="ideb__input" value={cur.copper} onChange={(e) => set({ copper: e.target.value })} /></label>
                    <label className="ideb__lbl">Mounting holes<input className="ideb__input" value={cur.holes} onChange={(e) => set({ holes: e.target.value })} /></label>
                  </div>
                  <div className="ideb__scroll">
                    <table className="ideb__table ideb__table--tight" aria-label="Connectors and keep-outs">
                      <thead><tr><th>Name</th><th>Kind</th><th>Edge</th><th>Note</th><th /></tr></thead>
                      <tbody>{cur.connectors.map((c, i) => (
                        <tr key={i}>
                          <td><input className="ideb__input" aria-label={`Name ${i + 1}`} value={c.name} onChange={(e) => setRow<Connector>("connectors", i, { name: e.target.value })} /></td>
                          <td><select className="ideb__input" aria-label={`Kind ${i + 1}`} value={c.kind || "connector"} onChange={(e) => setRow<Connector>("connectors", i, { kind: e.target.value })}>
                            <option value="connector">connector</option><option value="keep-out">keep-out</option></select></td>
                          <td><select className="ideb__input" aria-label={`Edge ${i + 1}`} value={c.edge || ""} onChange={(e) => setRow<Connector>("connectors", i, { edge: e.target.value })}>
                            <option value="">—</option><option>top</option><option>bottom</option><option>left</option><option>right</option></select></td>
                          <td><input className="ideb__input" aria-label={`Note ${i + 1}`} value={c.note || ""} title={c.source ? `From ${c.source}` : ""} onChange={(e) => setRow<Connector>("connectors", i, { note: e.target.value })} /></td>
                          <td><button type="button" className="ideb__link" aria-label={`Remove ${c.name || "row"}`} onClick={() => delRow("connectors", i)}>Remove</button></td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                  <div className="ideb__row">
                    <button type="button" className="ideb__btn" onClick={() => addRow<Connector>("connectors", { name: "", kind: "connector", edge: "", note: "" })}>Add connector</button>
                    <button type="button" className="ideb__btn" onClick={() => addRow<Connector>("connectors", { name: "", kind: "keep-out", edge: "", note: "" })}>Add keep-out</button>
                    {cur.connectors.some((c) => c.source) && <span className="ideb__small">Rows marked from Hardware architecture come from its interfaces.</span>}
                  </div>
                  <BoardPreview w={w} h={h} connectors={cur.connectors} />
                  <p className="ideb__small" style={{ margin: 0 }}>These are limits: PCB design keeps proposing within them.</p>
                </section>

                <section className="ideb__card ideb__pad denv__sec" aria-label="Design rules and manufacturer">
                  <h2 className="ideb__h3">4 · Design rules and manufacturer</h2>
                  <div className="denv__grid">
                    <label className="ideb__lbl">Manufacturer profile<input className="ideb__input" value={cur.dfmProfile} onChange={(e) => set({ dfmProfile: e.target.value })} /></label>
                    <label className="ideb__lbl">IPC class
                      <select className="ideb__input" value={cur.ipcClass} onChange={(e) => set({ ipcClass: e.target.value })}>
                        <option value="1">1</option><option value="2">2</option><option value="3">3 (automotive)</option></select></label>
                    <label className="ideb__lbl">Min track (mm)<input className="ideb__input" inputMode="decimal" value={cur.minTrack} onChange={(e) => set({ minTrack: e.target.value })} /></label>
                    <label className="ideb__lbl">Min gap (mm)<input className="ideb__input" inputMode="decimal" value={cur.minGap} onChange={(e) => set({ minGap: e.target.value })} /></label>
                    <label className="ideb__lbl">Min drill (mm)<input className="ideb__input" inputMode="decimal" value={cur.minDrill} onChange={(e) => set({ minDrill: e.target.value })} /></label>
                    <label className="ideb__lbl">HV clearance (mm)<input className="ideb__input" inputMode="decimal" value={cur.hvClearance} placeholder="Only with high voltage" onChange={(e) => set({ hvClearance: e.target.value })} /></label>
                  </div>
                </section>

                <section className="ideb__card ideb__pad denv__sec" aria-label="Export pack">
                  <h2 className="ideb__h3">5 · Export pack</h2>
                  <div className="hwenv__checks hwenv__checks--grid">
                    {view.choices.exports.map((x) => (
                      <label key={x.id}><input type="checkbox" checked={cur.exports.includes(x.id)} onChange={() => toggleExport(x.id)} /> {x.label}</label>
                    ))}
                  </div>
                  <label className="ideb__lbl">Output folder
                    <input className="ideb__input ideb__mono" value={cur.exportFolder} onChange={(e) => set({ exportFolder: e.target.value })} /></label>
                </section>
              </>
            ) : (
              <>
                <section className="ideb__card ideb__pad denv__sec" aria-label="Bench instruments">
                  <h2 className="ideb__h3">1 · Bench instruments</h2>
                  <div className="ideb__scroll">
                    <table className="ideb__table ideb__table--tight" aria-label="Instruments">
                      <thead><tr><th>Role</th><th>Model</th><th>Connection</th><th>VISA address</th><th>Status</th><th /></tr></thead>
                      <tbody>{cur.instruments.map((r, i) => (
                        <tr key={i}>
                          <td><input className="ideb__input" aria-label={`Role ${i + 1}`} list="hwenv-roles" value={r.role} onChange={(e) => setRow<Instrument>("instruments", i, { role: e.target.value })} /></td>
                          <td><input className="ideb__input" aria-label={`Model ${r.role}`} value={r.model} onChange={(e) => setRow<Instrument>("instruments", i, { model: e.target.value })} /></td>
                          <td><select className="ideb__input" aria-label={`Connection ${r.role}`} value={r.connection} onChange={(e) => setRow<Instrument>("instruments", i, { connection: e.target.value })}>
                            <option value="">—</option><option>USB</option><option>LAN</option><option>GPIB</option><option>RS-232</option></select></td>
                          <td><input className="ideb__input ideb__mono" aria-label={`Address ${r.role}`} list="hwenv-visa" value={r.address} onChange={(e) => setRow<Instrument>("instruments", i, { address: e.target.value })} /></td>
                          <td className="ideb__small">{view.scan?.python.resources?.includes(r.address) ? "found on VISA" : r.status}</td>
                          <td><button type="button" className="ideb__link" aria-label={`Remove ${r.role || "row"}`} onClick={() => delRow("instruments", i)}>Remove</button></td>
                        </tr>
                      ))}</tbody>
                    </table>
                    <datalist id="hwenv-roles">{view.choices.roles.map((r) => <option key={r} value={r} />)}</datalist>
                    <datalist id="hwenv-visa">{(view.scan?.python.resources ?? []).map((r) => <option key={r} value={r} />)}</datalist>
                  </div>
                  <div><button type="button" className="ideb__btn" onClick={() => addRow<Instrument>("instruments", { role: "", model: "", connection: "", address: "", status: "not checked" })}>Add instrument</button></div>
                </section>

                <section className="ideb__card ideb__pad denv__sec" aria-label="Test software and drivers">
                  <h2 className="ideb__h3">2 · Test software and drivers</h2>
                  <div className="denv__grid">
                    {cur.software.map((r: SoftwareRow, i) => (
                      <label key={r.id ?? i} className="ideb__lbl">{r.name}
                        <input className="ideb__input" value={r.version} placeholder="Version" onChange={(e) => setRow<SoftwareRow>("software", i, { version: e.target.value })} /></label>
                    ))}
                  </div>
                  <p className="ideb__small" style={{ margin: 0 }}>Check this PC fills the versions it finds where none is typed.</p>
                </section>

                <section className="ideb__card ideb__pad denv__sec" aria-label="Board bring-up checks">
                  <h2 className="ideb__h3">3 · Board bring-up checks</h2>
                  <div className="ideb__scroll">
                    <table className="ideb__table ideb__table--tight" aria-label="Bring-up checks">
                      <thead><tr><th>Check</th><th>Limit</th><th>Instruments</th><th /></tr></thead>
                      <tbody>{cur.bringup.map((r, i) => (
                        <tr key={i}>
                          <td><input className="ideb__input" aria-label={`Check ${i + 1}`} value={r.check} onChange={(e) => setRow<BringUp>("bringup", i, { check: e.target.value })} /></td>
                          <td><input className="ideb__input" aria-label={`Limit ${i + 1}`} value={r.limit} onChange={(e) => setRow<BringUp>("bringup", i, { limit: e.target.value })} /></td>
                          <td><input className="ideb__input" aria-label={`Instruments ${i + 1}`} value={r.instruments} onChange={(e) => setRow<BringUp>("bringup", i, { instruments: e.target.value })} /></td>
                          <td><button type="button" className="ideb__link" aria-label={`Remove ${r.check || "row"}`} onClick={() => delRow("bringup", i)}>Remove</button></td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                  <div><button type="button" className="ideb__btn" onClick={() => addRow<BringUp>("bringup", { check: "", limit: "", instruments: "" })}>Add check</button></div>
                  <p className="ideb__small" style={{ margin: 0 }}>Seeded from the hardware design (supply, rails, crystal, CAN / LIN loopback, outputs); edit them as the bench needs.</p>
                </section>

                <section className="ideb__card ideb__pad denv__sec" aria-label="HIL">
                  <h2 className="ideb__h3">4 · HIL</h2>
                  <p className="ideb__small" style={{ margin: 0 }}>
                    {!view.hil.answered ? "Not set up yet in V&V's Test environment."
                      : view.hil.hil ? `${view.hil.system || "HIL"} · ${view.hil.mapped} signals mapped${view.hil.unmapped ? `, ${view.hil.unmapped} left unmapped` : ""}${view.hil.tool ? ` · ${view.hil.tool}` : ""}.`
                        : "No HIL for this project (V&V's Test environment)."}
                    {" "}The HIL is set up in V&amp;V:{" "}
                    <button type="button" className="ideb__link" onClick={() => onOpenTab?.("testenv")}>open Test environment</button>.</p>
                </section>
              </>
            )}
          </div>

          <div className="denv__right">
            <section className="ideb__card ideb__pad denv__sec" aria-label="Found on this PC">
              <h2 className="ideb__h3">Found on this PC</h2>
              {view.scan ? (
                <>
                  <div className="ideb__scroll"><table className="ideb__table ideb__table--tight">
                    <thead><tr><th>Tool</th><th>Installed</th><th>Where</th></tr></thead>
                    <tbody>{view.scan.tools.map((t) => (
                      <tr key={t.id}><td>{t.label}</td>
                        <td className={t.status === "found" ? "ideb__ok" : "ideb__dim"}>{t.status === "found" ? (t.version || "yes") : t.status === "missing" ? "not found" : "not checked"}
                          {t.license && <div className={`ideb__small ${LIC[t.license.state] ?? "ideb__warn"}`} title={t.license.text}>{licenceShort(t.license)}</div>}</td>
                        <td className="ideb__mono ideb__small">{t.path}</td></tr>
                    ))}</tbody>
                  </table></div>
                  {!view.scan.hosted && (
                    <p className="ideb__small" style={{ margin: 0 }}>
                      Python {view.scan.python.python || "?"} · {view.scan.python.pyvisa ? `PyVISA ${view.scan.python.pyvisa}` : "PyVISA not installed"}
                      {view.scan.python.resources && view.scan.python.resources.length > 0 ? ` · VISA: ${view.scan.python.resources.join(", ")}` : ""}
                    </p>
                  )}
                  <p className="ideb__small" style={{ margin: 0 }}>Checked {when(view.scan.at)}.</p>
                </>
              ) : <p className="ideb__small" style={{ margin: 0 }}>Not checked yet: press Check this PC.</p>}
            </section>

            <section className="ideb__card ideb__pad denv__sec" aria-label="Environment check">
              <h2 className="ideb__h3">Environment check</h2>
              <ul className="denv__checks">
                {view.checks.map((c) => (
                  <li key={c.text}><span className={`denv__dot ${DOT[c.level]}`} aria-label={c.level === "ok" ? "OK" : c.level === "warn" ? "Check" : "Problem"} />{c.text}</li>
                ))}
              </ul>
              {changed.length > 0 && <p className="ideb__small" style={{ margin: 0 }}>The check is for the saved settings: save to check your changes.</p>}
            </section>

            <section className="ideb__card ideb__pad denv__sec" aria-label="Environment record">
              <div className="ideb__row" style={{ justifyContent: "space-between" }}>
                <h2 className="ideb__h3">Environment record</h2>
                <span className="ideb__small ideb__mono">{view.record.id || "Not saved yet"} · {view.record.short}</span>
              </div>
              <p className="ideb__small" style={{ margin: 0 }}>{view.record.text}</p>
              {view.record.history.length === 0 ? <p className="ideb__small" style={{ margin: 0 }}>No changes saved here yet.</p> : (
                <ul className="denv__hist" aria-label="Environment history">
                  {view.record.history.map((hh) => (
                    <li key={hh.id}>
                      <span className="ideb__mono ideb__dim">{hh.id} · {when(hh.at)}{hh.by ? ` · ${hh.by}` : ""}</span>
                      <span>{hh.changes.map((c) => `${c.label} ${c.new || "(none)"}${c.old ? ` (was ${c.old})` : ""}`).join("; ")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The outline to scale with the connectors on their edges: a sketch, not the PCB. */
function BoardPreview({ w, h, connectors }: { w: number; h: number; connectors: Connector[] }) {
  if (!w || !h) return <p className="ideb__small" style={{ margin: 0 }}>Board preview: give the width and height.</p>;
  const k = Math.min(260 / w, 140 / h);
  const W = w * k, H = h * k;
  const on = (edge: string) => connectors.filter((c) => c.edge === edge);
  const place = (edge: string, i: number, n: number) => {
    const t = (i + 1) / (n + 1);
    if (edge === "top") return { x: 20 + W * t - 18, y: 12, w: 36, h: 10 };
    if (edge === "bottom") return { x: 20 + W * t - 18, y: 12 + H - 10, w: 36, h: 10 };
    if (edge === "left") return { x: 20, y: 12 + H * t - 18, w: 10, h: 36 };
    return { x: 20 + W - 10, y: 12 + H * t - 18, w: 10, h: 36 };
  };
  return (
    <svg className="hwenv__board" viewBox={`0 0 ${W + 40} ${H + 40}`} role="img" aria-label={`Board outline ${w} × ${h} mm`}>
      <rect x={20} y={12} width={W} height={H} rx={4} className="hwenv__pcb" />
      {["top", "bottom", "left", "right"].flatMap((edge) => on(edge).map((c, i, all) => {
        const r = place(edge, i, all.length);
        return <rect key={`${edge}-${i}`} {...{ x: r.x, y: r.y, width: r.w, height: r.h }} className={c.kind === "keep-out" ? "hwenv__keep" : "hwenv__conn"}><title>{c.name}</title></rect>;
      }))}
      <text x={20 + W / 2} y={H + 32} textAnchor="middle" className="hwenv__dim">{w} × {h} mm</text>
    </svg>
  );
}
