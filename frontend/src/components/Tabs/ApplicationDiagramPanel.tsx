import { useEffect, useMemo, useState } from "react";
import type { Project } from "../../types/project";
import { workspaceClient, type Application, type ApplicationSet } from "../../api/workspaceClient";
import { PortDiagram } from "./PortDiagram";
import { FlowChart, FlowDiagram, slug } from "./ApplicationFlow";

// Application block diagram on the Dashboard: every application (software
// function) of the ECU with the inputs it reads and the outputs it drives.
// Combined: all applications at once, with the signals they share.
// Individual: one application with each of its signals.
// Flow diagram and Flow chart: see ApplicationFlow.tsx.

const SOURCE: Record<string, string> = {
  matrix: "Read from", sections: "Read from", ai: "Read by the AI:", manual: "Entered by you",
};
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function ApplicationDiagramPanel({ project }: { project: Project }) {
  const [data, setData] = useState<ApplicationSet | null>(null);
  const [view, setView] = useState<"combined" | "one" | "flow" | "chart">("combined");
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
          <h3 className="hw__title">Application diagrams</h3>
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
              <button role="tab" aria-selected={view === "flow"} className={view === "flow" ? "is-on" : ""} onClick={() => { setEdit(null); setView("flow"); }}>Flow diagram</button>
              <button role="tab" aria-selected={view === "chart"} className={view === "chart" ? "is-on" : ""} onClick={() => { setEdit(null); setView("chart"); }}>Flow chart</button>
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
      ) : view === "flow" ? (
        <div className="appd__combined">
          <FlowDiagram apps={apps} title={project.name} onChart={(id) => { setAppId(id); setView("chart"); }} />
        </div>
      ) : view === "chart" ? app && (
        <div className="appd__one">
          <div className="appd__nav">
            <button className="btn btn--sm" disabled={at <= 0} onClick={() => setAppId(apps[at - 1].id)} aria-label="Previous application">‹</button>
            <select aria-label="Application" value={app.id} onChange={(e) => setAppId(e.target.value)}>
              {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <button className="btn btn--sm" disabled={at >= apps.length - 1} onClick={() => setAppId(apps[at + 1].id)} aria-label="Next application">›</button>
            <span className="appd__src">{app.document}{app.where ? `, ${app.where}` : ""}</span>
          </div>
          <FlowChart app={app} />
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

          <PortDiagram app={app} apps={apps}
            center={edit ? (
              <input className="appd__rename" aria-label="Application name" value={app.name}
                onChange={(e) => change((list) => { const a = list.find((x) => x.id === app.id); if (a) a.name = e.target.value; return list; })} />
            ) : undefined}
            move={edit ? { targets: apps.filter((a) => a.id !== app.id), onMove: (side, n, to) => moveSignal(app.id, side, n, to) } : undefined} />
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
