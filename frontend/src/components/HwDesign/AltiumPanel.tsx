import { useCallback, useEffect, useState } from "react";
import { AltiumRefusal, altiumClient, type AltiumReason, type AltiumView } from "../../api/altiumClient";

// Generate schematic in Altium (Schematic design): from the approved architecture and circuits, a DelphiScript run inside
// Altium Designer draws the sheets; Read back compares Altium's net list and ERC with the studio's (KARNEX, 2026-12-08).

const AREA_NAME: Record<string, string> = {
  hwarch: "Hardware architecture", circuit: "Circuit design", hwenv: "Tool and Environment Setup", devenv: "Development Environment Setup",
};

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short" })} ${d.toTimeString().slice(0, 5)}`;
}

export function AltiumPanel({ projectId, onOpenTab }: { projectId: string; onOpenTab?: (tab: string) => void }) {
  const [v, setV] = useState<AltiumView | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState<string[]>([]);
  const [exists, setExists] = useState<AltiumReason[] | null>(null);
  const [files, setFiles] = useState<File[]>([]);

  const load = useCallback(() => altiumClient.view(projectId).then(setV).catch((e: Error) => setErr(e.message)), [projectId]);
  useEffect(() => { void load(); }, [load]);

  const act = async (what: string, f: () => Promise<void>) => {
    setBusy(what); setErr("");
    try { await f(); } catch (e) {
      if (e instanceof AltiumRefusal && e.code === "sheets_exist") setExists(e.reasons);
      else setErr((e as Error).message);
    } finally { setBusy(""); }
  };
  const generate = (mode = "") => act("gen", async () => {
    const r = await altiumClient.generate(projectId, mode);
    setV(r); setExists(null); setNote(r.done ?? []);
  });
  const start = (what: "run" | "open") => act(what, async () => {
    await (what === "run" ? altiumClient.run(projectId) : altiumClient.open(projectId));
    setNote([what === "run" ? "Altium is starting and runs the script. When it shows \"KARNEX: schematic generated\", press Read back."
      : "Altium is opening the project. Run the script with File › Run Script…, then Read back."]);
  });
  const readback = () => act("read", async () => {
    const r = await altiumClient.readback(projectId, files);
    setV(r); setFiles([]); setNote([]);
  });

  if (!v) return err ? <p className="hwd-error" role="alert">{err}</p> : null;
  const last = v.runs[0];
  const res = last?.result;

  return (
    <section className="hwd-card alt" aria-label="Generate schematic in Altium" data-testid="altium-panel">
      <div className="hwd-row">
        <h3>Generate schematic in Altium</h3>
        <div className="hwd-actions">
          <button type="button" className="hwd-btn hwd-btn--primary" disabled={!v.gate.ok || !!busy} onClick={() => void generate()}>
            {busy === "gen" ? "Generating…" : v.generated ? "Generate again" : "Generate schematic in Altium"}</button>
          {v.generated && !v.gate.hosted && <>
            <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => void start("run")}>Run in Altium</button>
            <button type="button" className="hwd-btn" disabled={!!busy} onClick={() => void start("open")}>Open in Altium</button>
          </>}
          {v.generated && <a className="hwd-btn" href={altiumClient.downloadUrl(projectId)} download>Download files</a>}
          {v.generated && <button type="button" className="hwd-btn" disabled={!!busy || (!v.resultsReady && !files.length)} onClick={() => void readback()}>
            {busy === "read" ? "Reading…" : "Read back"}</button>}
        </div>
      </div>
      <p className="hwd-note">A script run inside Altium Designer draws one sheet per schematic sheet: it places the parts of every circuit block
        (with designator, value and footprint), connects each signal's connector pin to its circuit by net labels and ports, compiles the project and
        runs the ERC. Read back compares Altium's net list with the studio's.{v.gate.altium.version ? ` Altium Designer ${v.gate.altium.version} on this PC.` : ""}</p>

      {!v.gate.ok && (
        <div className="hwd-banner" role="status" aria-label="Why it is blocked">
          <b>Not possible yet:</b>
          <ul className="hwd-list">{v.gate.reasons.map((r) => (
            <li key={r.text}>{r.text}{r.area && AREA_NAME[r.area] && <> <button type="button" className="hwd-link" onClick={() => onOpenTab?.(r.area)}>Open {AREA_NAME[r.area]}</button></>}</li>
          ))}</ul>
        </div>
      )}
      {err && <p className="hwd-error" role="alert">{err}</p>}
      {exists && (
        <div className="hwd-stale" role="alertdialog" aria-label="Sheets already exist">
          <span>These sheets are already in the Altium folder: {exists.map((r) => r.text).join(", ")}. Keep them (the script only adds what is
            missing), or start them again (they are moved to _backup first)?</span>
          <button type="button" className="hwd-btn hwd-btn--primary" onClick={() => void generate("keep")}>Keep the sheets</button>
          <button type="button" className="hwd-btn" onClick={() => void generate("restart")}>Start the sheets again</button>
          <button type="button" className="hwd-btn" onClick={() => setExists(null)}>Cancel</button>
        </div>
      )}
      {note.length > 0 && <ul className="hwd-list" role="status">{note.map((n) => <li key={n}>{n}</li>)}</ul>}

      {v.generated && v.plan && (
        <>
          <p className="hwd-sub">Generated {when(v.generated.at)}{v.generated.by ? ` by ${v.generated.by}` : ""} from {v.generated.docId} v{v.generated.designVersion}
            {" "}· {v.plan.sheets.length} sheets · {v.plan.components} parts · {v.plan.nets} nets · script <code>{v.generated.scriptHash.slice(0, 8)}</code> · <code>{v.folder}</code></p>
          {(v.gate.hosted || !v.resultsReady) && (
            <ol className="hwd-list alt__steps" aria-label="How to run it">{v.steps.map((s) => <li key={s}>{s}</li>)}</ol>
          )}
          {v.gate.hosted && (
            <label className="hwd-note">Results from your PC (karnex_netlist.txt, karnex_components.txt, karnex_erc.txt, karnex_run.log):{" "}
              <input type="file" multiple aria-label="Results from Altium" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} /></label>
          )}
          <details>
            <summary>Left to the engineer ({v.plan.manual.length})</summary>
            <ul className="hwd-list">{v.plan.manual.map((m) => <li key={m}>{m}</li>)}</ul>
          </details>
        </>
      )}

      {last && res && (
        <div aria-label="Read back">
          <h3>Read back {last.id} · {when(last.at)}{last.altiumVersion ? ` · Altium ${last.altiumVersion}` : ""}</h3>
          <p className={res.matched === res.planned && !res.errors ? "hwd-ok" : "hwd-warn"}>
            {res.components.placed} of {res.components.planned} parts placed · {res.matched} of {res.planned} nets match ·{" "}
            {res.errors} ERC errors · {res.warnings} warnings</p>
          {res.nets.some((n) => n.state !== "matched") && (
            <table className="hwd-table" aria-label="Net differences"><thead><tr><th>Net</th><th>In Altium</th><th>Missing pins</th><th>Extra pins</th></tr></thead>
              <tbody>{res.nets.filter((n) => n.state !== "matched").map((n) => (
                <tr key={n.net}><td><code>{n.net}</code></td><td>{n.state === "missing" ? "not found" : "different"}</td>
                  <td>{n.missingPins.join(", ")}</td><td>{n.extraPins.join(", ")}</td></tr>))}</tbody></table>
          )}
          {res.extraNets.length > 0 && <p className="hwd-note">Nets only in Altium: {res.extraNets.join(", ")}</p>}
          {res.components.missing.length > 0 && <p className="hwd-note">Not placed: {res.components.missing.join(", ")}</p>}
          {res.erc.length > 0 && (
            <ul className="hwd-list" aria-label="ERC">{res.erc.map((e, i) => (
              <li key={i}><span className={`hwd-sev hwd-sev--${e.level === "error" ? "must" : "check"}`}>{e.level}</span> {e.kind}: {e.text}</li>))}</ul>
          )}
          {v.runs.length > 1 && (
            <details><summary>Earlier runs ({v.runs.length - 1})</summary>
              <ul className="hwd-list">{v.runs.slice(1).map((r) => (
                <li key={r.id}>{r.id} · {when(r.at)}{r.by ? ` · ${r.by}` : ""} · {r.result.matched}/{r.result.planned} nets · {r.result.errors} errors · script {r.scriptHash.slice(0, 8)}</li>))}</ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
