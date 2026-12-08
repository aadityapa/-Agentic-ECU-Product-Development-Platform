import { useEffect, useState } from "react";
import { agentClient, usd, type Access, type ModelInfo, type ProjectAgentSettings } from "../../api/agentClient";
import "./agent.css";

/** The models this engineer may use, from the administrator's settings. Loaded once per page. */
let cached: Promise<Access> | null = null;
export function loadAccess(fresh = false): Promise<Access> {
  if (!cached || fresh) cached = agentClient.access().catch((e) => { cached = null; throw e; });
  return cached;
}

/** Model dropdown: only the models the administrator allowed; the others are shown as not allowed. */
export function AgentModelField({ value, onChange, label = "AI model for this project", disabled }: {
  value: string; onChange: (model: string) => void; label?: string; disabled?: boolean;
}) {
  const [acc, setAcc] = useState<Access | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void loadAccess().then((a) => { if (alive) { setAcc(a); if (!value && a.defaultModel) onChange(a.defaultModel); } })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (error) return <p className="agent__dim agent__small">The AI agent settings could not be read: {error}</p>;
  if (!acc) return null;
  if (!acc.agent) return <p className="agent__dim agent__small">The AI agent is turned off for your account. Ask your administrator.</p>;
  return (
    <div className="amf">
      <label className="field">
        <span className="field__label">{label}</span>
        <select className="field__input" aria-label={label} value={value} disabled={disabled || !acc.models.length}
          onChange={(e) => onChange(e.target.value)}>
          {groups(acc.models).map(([provider, ms]) => (
            <optgroup key={provider} label={provider}>
              {ms.map((m) => (
                <option key={m.id} value={m.id}>{m.id} · {m.use.toLowerCase()}{m.id === acc.defaultModel ? " (default)" : ""}</option>
              ))}
            </optgroup>
          ))}
          {acc.notAllowed.map((m) => (
            <option key={m.id} value={m.id} disabled>{m.id} · not allowed for you, ask your admin</option>
          ))}
        </select>
      </label>
      {!acc.keyConfigured && acc.models.length > 0 && (
        <p className="agent__warn agent__small">The administrator has not added an AI provider's API key yet.</p>
      )}
      {!acc.models.length && <p className="agent__warn agent__small">No model is allowed for your account yet. Ask your administrator.</p>}
      {acc.monthlyLimitUsd !== null && (
        <p className="agent__dim agent__small">Your limit this month: {usd(acc.usedUsd)} of {usd(acc.monthlyLimitUsd)} used.</p>
      )}
    </div>
  );
}

/** The models by provider, in the order the server lists them. */
function groups(models: ModelInfo[]): [string, ModelInfo[]][] {
  const out = new Map<string, ModelInfo[]>();
  for (const m of models) {
    const k = m.providerLabel ?? m.provider;
    out.set(k, [...(out.get(k) ?? []), m]);
  }
  return [...out.entries()];
}

/** The project's AI agent settings, in the project's Settings tab. */
export function ProjectAgentSettingsCard({ projectId }: { projectId: string }) {
  const [s, setS] = useState<ProjectAgentSettings | null>(null);
  const [model, setModel] = useState("");
  const [acc, setAcc] = useState<Access | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void agentClient.state(projectId).then((st) => {
      if (!alive) return;
      setS(st.settings); setModel(st.model); setAcc(st.access);
    }).catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; };
  }, [projectId]);
  if (error) return <fieldset className="card"><legend>AI agent</legend><p className="wiz__error" role="alert">{error}</p></fieldset>;
  if (!s || !acc) return null;
  const save = (p: Partial<ProjectAgentSettings>) => {
    setNote(""); setError("");
    void agentClient.saveSettings(projectId, p).then((n) => { setS(n); setNote("Saved."); })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };
  return (
    <fieldset className="card agent__settings">
      <legend>AI agent</legend>
      <AgentModelField label="Model for this project" value={model} onChange={(m) => { setModel(m); if (m !== s.model) save({ model: m }); }} />
      <p className="agent__dim agent__small">Only the models your administrator allowed for you are listed. The API keys and limits are set by the administrator.</p>
      <label className="field">
        <span className="field__label">Max steps per run (up to {acc.maxSteps})</span>
        <input className="field__input agent__steps-in" type="number" min={1} max={acc.maxSteps} placeholder={String(acc.maxSteps)}
          value={s.maxSteps ?? ""} onChange={(e) => setS({ ...s, maxSteps: e.target.value === "" ? null : Number(e.target.value) })}
          onBlur={() => save({ maxSteps: s.maxSteps })} aria-label="Max steps per run" />
      </label>
      <label className="aadm__check"><input type="checkbox" checked={s.memoryEnabled} onChange={(e) => save({ memoryEnabled: e.target.checked })} /> Keep agent memory for this project</label>
      {acc.globalInstructions && (
        <div className="field">
          <span className="field__label">Instructions for every project · set by the administrator</span>
          <textarea className="field__input" readOnly rows={3} value={acc.globalInstructions} aria-label="Instructions for every project" />
        </div>
      )}
      {note && <p className="acct__note" role="status">{note}</p>}
    </fieldset>
  );
}
