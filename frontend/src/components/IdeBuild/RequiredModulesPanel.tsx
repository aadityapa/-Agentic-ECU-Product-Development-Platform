import { useCallback, useEffect, useState } from "react";
import { ideClient, type ModuleRow, type ModulesView } from "../../api/ideClient";
import "./ideBuild.css";

// The BSW modules this project needs, from its signals and pin plan (with the reason for each), where each
// comes from (K-Stack, not licensed, or outside K-Stack with a provider), and the engineer's own additions
// and removals. Shown in the IDE Workspace & Build tab and in the wizard's inputs-and-outputs step.

const WHERE: Record<ModuleRow["where"], { text: string; cls: string }> = {
  kstack: { text: "In K-Stack", cls: "ideb__pill--ok" },
  "not-licensed": { text: "Not licensed", cls: "ideb__pill--err" },
  outside: { text: "Outside K-Stack", cls: "ideb__pill--warn" },
};

const PROVIDERS = [
  { id: "", label: "Choose a provider…" },
  { id: "wrapper", label: "Vendor driver wrapper" },
  { id: "cdd", label: "CDD stub" },
  { id: "import", label: "Import my own files" },
];

export function RequiredModulesPanel({ projectId, wizard = false, data, onChange }: {
  projectId: string; wizard?: boolean; data?: ModulesView | null; onChange?: (v: ModulesView) => void;
}) {
  const [view, setView] = useState<ModulesView | null>(data ?? null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (data) setView(data); }, [data]);
  useEffect(() => {
    if (data !== undefined) return;
    let live = true;
    ideClient.modules(projectId).then((v) => live && setView(v)).catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [projectId, data]);

  const run = useCallback(async (p: Promise<ModulesView>) => {
    setBusy(true);
    setError(null);
    try {
      const v = await p;
      setView(v);
      onChange?.(v);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [onChange]);

  if (!view) {
    return error ? <div className={wizard ? "wiz__note" : "ideb__error"}>Required modules: {error}</div> : null;
  }
  const blockersOf = (m: string) => view.blockers.filter((b) => b.module === m);

  return (
    <section className={`reqmods ${wizard ? "reqmods--wizard" : "ideb__card ideb__pad"}`} aria-label="Required modules">
      <div className="ideb__row" style={{ justifyContent: "space-between" }}>
        <div>
          <h3 className="ideb__h3">Required modules</h3>
          <p className="ideb__cardsub">
            From the signals and the pin plan, with the reason for each.{" "}
            {view.catalogRead ? "K-Stack's module list was read from K-Stack." : "K-Stack's module list has not been read yet (connect K-Stack): the usual K-Stack modules are assumed."}
          </p>
        </div>
      </div>
      {error && <div className="ideb__error" role="alert">{error}</div>}
      <div className="ideb__scroll">
        <table className="ideb__table">
          <thead><tr><th>Module</th><th>Why</th><th>Source</th><th></th></tr></thead>
          <tbody>
            {view.modules.map((m) => (
              <tr key={m.name} className={m.removed ? "ideb__tr--off" : ""}>
                <td style={{ fontWeight: 500 }}>{m.name}{m.removed && <span className="ideb__small"> · removed</span>}</td>
                <td className="reqmods__why">{m.reasons.join("; ")}</td>
                <td>
                  {m.removed ? "—" : (
                    <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      <span className={`ideb__pill ${WHERE[m.where].cls}`}>{m.where === "outside" && m.provider ? "Custom" : WHERE[m.where].text}</span>
                      {m.where === "outside" && (
                        <select className="reqmods__sel" aria-label={`Provider for ${m.name}`} value={m.provider?.kind ?? ""} disabled={busy}
                          onChange={(e) => void run(ideClient.provider(projectId, m.name, e.target.value || null))}>
                          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.id === "wrapper" ? `${p.label} (${view.sdk})` : p.label}</option>)}
                        </select>
                      )}
                      {m.provider?.folder && <span className="ideb__small ideb__mono">{m.provider.folder}</span>}
                    </span>
                  )}
                  {!m.removed && blockersOf(m.name).filter((b) => b.kind === "dependency").map((b) => (
                    <div key={b.text} className="ideb__small ideb__err">{b.text}</div>
                  ))}
                </td>
                <td style={{ textAlign: "right" }}>
                  {m.removed ? (
                    <button type="button" className="ideb__btn ideb__btn--xs" disabled={busy}
                      onClick={() => void run(ideClient.setModules(projectId, { restore: [m.name] }))}>Add back</button>
                  ) : m.origin !== "base" && (
                    <button type="button" className="ideb__btn ideb__btn--xs" disabled={busy} aria-label={`Remove ${m.name}`}
                      onClick={() => void run(ideClient.setModules(projectId, { remove: [m.name] }))}>Remove</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form className="ideb__row" onSubmit={(e) => { e.preventDefault(); if (adding.trim()) { void run(ideClient.setModules(projectId, { add: [adding.trim()] })); setAdding(""); } }}>
        <input className="ideb__input" style={{ fontSize: 12, padding: "5px 8px" }} aria-label="Module to add" placeholder="Add a module (e.g. Gpt, CanTp, Uart)"
          value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button type="submit" className="ideb__btn ideb__btn--sm" disabled={busy || !adding.trim()}>Add module</button>
      </form>
      {view.mismatches.length > 0 && (
        <ul className="ideb__list" aria-label="Module mismatches">
          {view.mismatches.map((m) => (
            <li key={`${m.kind}-${m.module}`}>
              <span className={m.kind === "add" ? "ideb__err" : "ideb__warn"}>{m.text}</span>
              {m.kind === "add" && <button type="button" className="ideb__link" onClick={() => void run(ideClient.setModules(projectId, { restore: [m.module] }))}>Add {m.module}</button>}
              {m.kind === "remove" && <button type="button" className="ideb__link" onClick={() => void run(ideClient.setModules(projectId, { remove: [m.module] }))}>Remove {m.module}</button>}
              {m.kind === "sync" && <span className="ideb__small">Run the K-Stack push on the Review page to sync.</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
