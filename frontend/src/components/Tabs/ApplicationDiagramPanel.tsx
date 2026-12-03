import { useEffect, useMemo, useState } from "react";
import type { Project } from "../../types/project";
import { workspaceClient, type Application, type ApplicationSet, type AppSignal } from "../../api/workspaceClient";
import { KIND, type Kind } from "../Wizard/wizardModel";

// Application block diagram on the Dashboard: every application (software
// function) of the ECU with the inputs it reads and the outputs it drives.
// Combined: all applications at once, with the signals they share.
// Individual: one application with each of its signals.

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const KIND_TEXT: Record<string, string> = { supply: "Supply", can: "CAN", lin: "LIN", net: "Network" };
const kindText = (k?: string) => (k ? KIND_TEXT[k] ?? KIND[k as Kind]?.label ?? "" : "");
const kindColor = (k?: string) => (k === "supply" ? "#ff9db0" : k === "net" ? "#5aa2ff" : KIND[k as Kind]?.color ?? "#9fb3c8");
const SOURCE: Record<string, string> = {
  matrix: "Read from", sections: "Read from", ai: "Read by the AI:", manual: "Entered by you",
};
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function ApplicationDiagramPanel({ project }: { project: Project }) {
  const [data, setData] = useState<ApplicationSet | null>(null);
  const [view, setView] = useState<"combined" | "one">("combined");
  const [appId, setAppId] = useState("");
  const [focus, setFocus] = useState("");          // a shared signal picked in the combined view
  const [edit, setEdit] = useState<Application[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    workspaceClient.applications(project.id)
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) setData(null); });      // older backend: no card
    return () => { alive = false; };
  }, [project]);

  const apps = edit ?? data?.applications ?? [];
  const app = apps.find((a) => a.id === appId) ?? apps[0];
  const shared = useMemo(() => {
    const m = new Map<string, { name: string; apps: Set<string>; out: boolean }>();
    for (const a of data?.applications ?? [])
      for (const [list, out] of [[a.inputs, false], [a.outputs, true]] as const)
        for (const s of list) {
          const e = m.get(slug(s.name)) ?? { name: s.name, apps: new Set<string>(), out };
          e.apps.add(a.id);
          m.set(slug(s.name), e);
        }
    return [...m.entries()].filter(([, e]) => e.apps.size > 1).sort((x, y) => y[1].apps.size - x[1].apps.size)
      .map(([key, e]) => ({ key, ...e }));
  }, [data]);

  if (!data) return null;

  const run = async (label: string, fn: () => Promise<ApplicationSet>) => {
    setBusy(label);
    setError(null);
    try { setData(await fn()); setEdit(null); setFocus(""); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(""); }
  };
  const open = (id: string) => { setAppId(id); setView("one"); };
  const totals = (list: Application[]) => ({
    ins: new Set(list.flatMap((a) => a.inputs.map((s) => slug(s.name)))).size,
    outs: new Set(list.flatMap((a) => a.outputs.map((s) => slug(s.name)))).size,
  });
  const t = totals(apps);
  const at = app ? apps.findIndex((a) => a.id === app.id) : -1;

  // ---- editing (kept in `edit` until saved)
  const change = (fn: (list: Application[]) => Application[]) => setEdit((cur) => fn(structuredClone(cur ?? data.applications)));
  const moveSignal = (from: string, side: "inputs" | "outputs", name: string, to: string) => change((list) => {
    const a = list.find((x) => x.id === from), b = list.find((x) => x.id === to);
    const sig = a?.[side].find((s) => s.name === name);
    if (!a || !sig) return list;
    a[side] = a[side].filter((s) => s.name !== name);
    if (b && !b[side].some((s) => slug(s.name) === slug(name))) b[side].push(sig);
    return list;
  });

  return (
    <section className="hw appd" data-testid="application-diagram">
      <div className="hw__head">
        <div>
          <h3 className="hw__title">Application block diagram</h3>
          <p className="hw__sub">
            {apps.length > 0
              ? <>{count(apps.length, "application")} with {count(t.ins, "input")} and {count(t.outs, "output")}. {SOURCE[data.source] ?? ""} {data.source !== "manual" ? data.sourceText : ""}{data.edited ? " (changed by you)" : ""}.</>
              : "Which inputs and outputs each application of the ECU uses, read from the requirement documents."}
          </p>
        </div>
        {apps.length > 0 && (
          <div className="appd__actions">
            <div className="appd__seg" role="tablist" aria-label="Diagram">
              <button role="tab" aria-selected={view === "combined"} className={view === "combined" ? "is-on" : ""} onClick={() => setView("combined")}>Combined</button>
              <button role="tab" aria-selected={view === "one"} className={view === "one" ? "is-on" : ""} onClick={() => setView("one")}>Individual</button>
            </div>
          </div>
        )}
      </div>

      {apps.length === 0 ? (
        <div className="appd__empty">
          <p>
            {data.documents.length === 0
              ? "The project has no requirement documents yet. Import them, then read the applications here."
              : "No applications were found in the documents. The reader looks for a table with one row per application and columns for its inputs and outputs, or for one sheet of signals per application."}
          </p>
          {data.documents.length > 0 && (
            <div className="appd__row">
              <button className="btn btn--sm" disabled={!!busy} onClick={() => void run("read", () => workspaceClient.rebuildApplications(project.id))}>
                {busy === "read" ? "Reading…" : "Read the documents again"}
              </button>
              {data.aiAvailable && (
                <button className="btn btn--sm btn--primary" disabled={!!busy} onClick={() => void run("ai", () => workspaceClient.rebuildApplications(project.id, true))}>
                  {busy === "ai" ? "The AI is reading…" : "Let the AI read them"}
                </button>
              )}
            </div>
          )}
        </div>
      ) : view === "combined" ? (
        <div className="appd__combined">
          {shared.length > 0 && (
            <div className="appd__shared" aria-label="Shared signals">
              <span className="appd__shared-h">Shared by several applications</span>
              {shared.slice(0, 14).map((s) => (
                <button key={s.key} type="button" className={`appd__chip${focus === s.key ? " is-on" : ""}`}
                  aria-pressed={focus === s.key} onClick={() => setFocus(focus === s.key ? "" : s.key)}
                  title={`${s.out ? "Output" : "Input"} used by ${s.apps.size} applications. Click to show which.`}>
                  {s.name}<b>{s.apps.size}</b>
                </button>
              ))}
              {shared.length > 14 && <span className="appd__more">and {shared.length - 14} more</span>}
            </div>
          )}
          <div className="appd__frame">
            <span className="appd__frame-h">{project.name}</span>
            <ul className="appd__tiles" aria-label="Applications">
              {apps.map((a) => {
                const uses = !focus || [...a.inputs, ...a.outputs].some((s) => slug(s.name) === focus);
                const net = [...a.inputs, ...a.outputs].filter((s) => s.via !== "hw").length;
                return (
                  <li key={a.id}>
                    <button type="button" className={`appd__tile${focus ? (uses ? " is-hit" : " is-dim") : ""}`} onClick={() => open(a.id)}
                      aria-label={`${a.name}: ${count(a.inputs.length, "input")}, ${count(a.outputs.length, "output")}`}>
                      <span className="appd__port appd__port--in" aria-hidden>{a.inputs.length}</span>
                      <span className="appd__tile-name">{a.name}</span>
                      <span className="appd__tile-meta">
                        {a.inputs.length} in · {a.outputs.length} out{net ? ` · ${net} on the network` : ""}{a.note ? " · open point" : ""}
                      </span>
                      <span className="appd__port appd__port--out" aria-hidden>{a.outputs.length}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          <p className="appd__hint">
            The number on the left of each block is its inputs, on the right its outputs. Click a block for its signals;
            click a shared signal to see which applications use it.
          </p>
        </div>
      ) : app && (
        <div className="appd__one">
          <div className="appd__nav">
            <button className="btn btn--sm" disabled={at <= 0} onClick={() => setAppId(apps[at - 1].id)} aria-label="Previous application">‹</button>
            <select aria-label="Application" value={app.id} onChange={(e) => setAppId(e.target.value)}>
              {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <button className="btn btn--sm" disabled={at >= apps.length - 1} onClick={() => setAppId(apps[at + 1].id)} aria-label="Next application">›</button>
            <span className="appd__src">{app.document}{app.where ? `, ${app.where}` : ""}</span>
            <span className="appd__spacer" />
            {edit ? (
              <>
                <button className="btn btn--sm" disabled={!!busy} onClick={() => setEdit(null)}>Cancel</button>
                <button className="btn btn--sm btn--primary" disabled={!!busy} onClick={() => void run("save", () => workspaceClient.saveApplications(project.id, edit))}>
                  {busy === "save" ? "Saving…" : "Save changes"}
                </button>
              </>
            ) : (
              <button className="btn btn--sm" onClick={() => setEdit(structuredClone(data.applications))}>Correct</button>
            )}
          </div>

          <div className="appd__diagram" aria-label={`Block diagram of ${app.name}`}>
            <Side title="Inputs" list={app.inputs} side="in" apps={apps} app={app} editing={!!edit}
              onMove={(n, to) => moveSignal(app.id, "inputs", n, to)} />
            <div className="appd__block">
              {edit ? (
                <input className="appd__rename" aria-label="Application name" value={app.name}
                  onChange={(e) => change((list) => { const a = list.find((x) => x.id === app.id); if (a) a.name = e.target.value; return list; })} />
              ) : <strong>{app.name}</strong>}
              <span>{app.inputs.length} in · {app.outputs.length} out</span>
            </div>
            <Side title="Outputs" list={app.outputs} side="out" apps={apps} app={app} editing={!!edit}
              onMove={(n, to) => moveSignal(app.id, "outputs", n, to)} />
          </div>
          {app.note && <p className="appd__note"><strong>Open point in the document:</strong> {app.note}</p>}
          {edit && <p className="appd__hint">Rename the application, or move a signal to another application with the list next to it ("Remove" takes it out). After saving, the diagram is no longer rebuilt from the documents on its own.</p>}
        </div>
      )}

      {apps.length > 0 && !edit && (
        <div className="appd__foot">
          <button className="appd__link" disabled={!!busy} onClick={() => void run("read", () => workspaceClient.rebuildApplications(project.id))}>
            {busy === "read" ? "Reading…" : "Read the documents again"}
          </button>
          {data.aiAvailable && (
            <button className="appd__link" disabled={!!busy} onClick={() => void run("ai", () => workspaceClient.rebuildApplications(project.id, true))}>
              {busy === "ai" ? "The AI is reading (up to 90 s)…" : "Let the AI read them instead"}
            </button>
          )}
          {data.edited && <span className="appd__more">Reading again replaces your changes.</span>}
        </div>
      )}
      {error && <p className="an__error" role="alert">{error}</p>}
    </section>
  );
}

function Side({ title, list, side, apps, app, editing, onMove }: {
  title: string;
  list: AppSignal[];
  side: "in" | "out";
  apps: Application[];
  app: Application;
  editing: boolean;
  onMove: (name: string, to: string) => void;
}) {
  const groups = [
    { head: side === "in" ? "Wired to the ECU" : "Driven by the ECU", items: list.filter((s) => s.via === "hw") },
    { head: side === "in" ? "Received over the network" : "Sent over the network", items: list.filter((s) => s.via !== "hw") },
  ].filter((g) => g.items.length);
  return (
    <div className={`appd__side appd__side--${side}`}>
      <span className="appd__side-h">{title}</span>
      {groups.length === 0 && <span className="appd__none">none named</span>}
      {groups.map((g) => (
        <div key={g.head} className="appd__group">
          {groups.length > 1 || g.items[0].via !== "hw" ? <span className="appd__group-h">{g.head}</span> : null}
          <ul>
            {g.items.map((s) => {
              const [core, rest] = splitName(s.name);
              return (
                <li key={s.name} className={`appd__sig${s.notConsidered ? " is-skipped" : ""}`} style={{ ["--k" as string]: kindColor(s.kind) }}>
                  <div className="appd__sig-box">
                    <span className="appd__sig-name">{core}</span>
                    {rest && <span className="appd__sig-rest">{rest}</span>}
                    <span className="appd__tags">
                      {kindText(s.kind) && <span className="appd__tag appd__tag--kind">{kindText(s.kind)}</span>}
                      {s.pin && <span className="appd__tag">pin {s.pin}</span>}
                      {(s.shared ?? 0) > 1 && <span className="appd__tag" title={`Used by ${s.shared} applications`}>shared ×{s.shared}</span>}
                      {s.notConsidered && <span className="appd__tag appd__tag--off">not considered</span>}
                    </span>
                    {editing && (
                      <select className="appd__move" aria-label={`Move ${s.name}`} value="" onChange={(e) => e.target.value && onMove(s.name, e.target.value)}>
                        <option value="">Move to…</option>
                        {apps.filter((a) => a.id !== app.id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        <option value="-">Remove</option>
                      </select>
                    )}
                  </div>
                  <span className="appd__wire" aria-hidden />
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** "Potentiometer (0–5 V; sensor ground)" → name and remark. */
function splitName(name: string): [string, string] {
  const m = name.match(/^(.{3,}?)\s*\((.+)\)\s*$/);
  return m ? [m[1], m[2]] : [name, ""];
}
