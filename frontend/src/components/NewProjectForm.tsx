import { useEffect, useState } from "react";
import { projectClient } from "../api/projectClient";
import { workspaceClient, type PathCheck, type ProjectSetupChoice, type WorkspaceOptions } from "../api/workspaceClient";
import { agentClient } from "../api/agentClient";
import { ProjectSetupFields, defaultChoice, emptyChoice } from "./Wizard/ProjectSetupFields";
import { keepServerDraft } from "./Wizard/wizardDraft";
import { AgentModelField } from "./Agent/AgentModelField";
import { DomainDialog } from "./DomainDialog";

// New project: only what the old wizard's first step asked (name, folder, AI model), then the vehicle domain in a
// pop-up, asked this once (engineer, 2026-12-07). The project is made with it and opens on Project setup at the
// ECU step; the other set-up steps are filled in their areas there.

interface Props {
  /** the project was made: open it */
  onCreated: (projectId: string) => void;
  onCancel: () => void;
}

export function NewProjectForm({ onCreated, onCancel }: Props) {
  const [name, setName] = useState("");
  const [options, setOptions] = useState<WorkspaceOptions | null>(null);
  const [choice, setChoice] = useState<ProjectSetupChoice>(emptyChoice);
  const [check, setCheck] = useState<PathCheck | null>(null);
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [askDomain, setAskDomain] = useState(false);

  useEffect(() => {
    let alive = true;
    workspaceClient.options()
      .then((o) => { if (alive) { setOptions(o); setChoice((c) => defaultChoice(o, c)); } })
      .catch(() => { /* an older backend: only the name is asked */ });
    return () => { alive = false; };
  }, []);

  // without the folder options (older backend, or none offered) only the name is needed
  const ok = name.trim().length > 0 && (!options || check?.ok === true);

  const create = async (domain: string, own: boolean) => {
    if (!ok || busy) return;
    setAskDomain(false);
    setBusy(true);
    setError("");
    try {
      const p = await projectClient.create(name.trim());
      // what the set-up steps read when the project opens: name and domain are done, the next step is the ECU
      await keepServerDraft(p.id, {
        name: name.trim(), step: 2, domain, ...(own ? { ownDomains: [domain] } : {}), setup: choice, createdId: p.id,
      });
      if (model) await agentClient.saveSettings(p.id, { model }).catch(() => undefined);
      onCreated(p.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="modal__backdrop" onClick={onCancel}>
      <form
        className="modal modal--wide npf"
        role="dialog"
        aria-modal="true"
        aria-label="New project"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => { e.preventDefault(); if (ok && !busy) setAskDomain(true); }}
      >
        <h3 className="modal__title">New project</h3>
        <p className="modal__muted">
          Name it and say where it is stored. Next you pick the vehicle domain; the project then opens on its phase
          tabs, where you choose the ECU and fill in the requirements, signals, board, pins and the rest, each in its own area.
        </p>
        <label className="npf__f">
          <span>Project name</span>
          <input
            id="npf-name"
            className="wiz__input wiz__input--lg"
            aria-label="Project name"
            autoFocus
            maxLength={120}
            placeholder="Air ABS for the 16-tonne truck"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {options && (
          <ProjectSetupFields name={name} choice={choice} onChoice={setChoice} options={options} onCheck={setCheck} section="folder" />
        )}
        <fieldset className="wiz__agent">
          <legend>AI agent</legend>
          <AgentModelField value={model} onChange={setModel} />
        </fieldset>
        {error && <p className="wiz__error" role="alert">{error}</p>}
        <div className="modal__actions">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn btn--primary" disabled={!ok || busy}>{busy ? "Creating…" : "Create project"}</button>
        </div>
        {askDomain && (
          <DomainDialog name={name} onCancel={() => setAskDomain(false)} onPick={(d, own) => void create(d, own)} />
        )}
      </form>
    </div>
  );
}
