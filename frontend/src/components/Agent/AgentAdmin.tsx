import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { agentClient, usd, type AdminConfig, type AdminState, type ModelInfo, type ProviderId, type ProviderInfo, type UserAccess } from "../../api/agentClient";
import "./agent.css";

/** Administrator: one API key per AI provider, the models the studio offers (only those of providers with a key),
 *  and who may use which model. */
/** Rendered at the end of <body>: a parent with a transform or backdrop filter would otherwise trap the fixed page. */
const onTop = (n: ReactNode) => createPortal(n, document.body);

export function AgentAdmin({ onClose }: { onClose: () => void }) {
  const [st, setSt] = useState<AdminState | null>(null);
  const [cfg, setCfg] = useState<AdminConfig | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [find, setFind] = useState("");

  const load = (s: AdminState) => { setSt(s); setCfg(JSON.parse(JSON.stringify(s.config))); };
  useEffect(() => {                       // the page behind does not scroll; Escape closes
    const was = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => { document.body.style.overflow = was; window.removeEventListener("keydown", esc); };
  }, [onClose]);
  useEffect(() => { void agentClient.admin().then(load).catch((e) => setError(e instanceof Error ? e.message : String(e))); }, []);

  const run = async (fn: () => Promise<void>, done: string): Promise<boolean> => {
    setError(""); setNote(""); setBusy(true);
    try { await fn(); setNote(done); return true; } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; } finally { setBusy(false); }
  };
  if (!st || !cfg) {
    return onTop(<div className="aadm" role="dialog" aria-label="AI models and access">{error ? <p className="wiz__error" role="alert">{error}</p> : "Loading…"}
      <button type="button" className="btn btn--sm" onClick={onClose}>Close</button></div>);
  }
  const set = (p: Partial<AdminConfig>) => setCfg({ ...cfg, ...p });
  /** A key was saved or removed: the listed models change; edits not saved yet stay. */
  const refresh = async () => {
    const fresh = await agentClient.admin();
    setSt(fresh);
    setCfg({ ...cfg, models: { ...fresh.config.models, ...cfg.models }, defaultModel: fresh.config.defaultModel });
  };
  const saveKey = (pid: ProviderId, v: string) => run(async () => { await agentClient.setKey(pid, v); await refresh(); },
    v ? "Key saved on the server. Its models are listed below." : "Key removed. Its models are no longer offered.");
  const addModel = (m: Partial<ModelInfo>) => run(async () => load(await agentClient.saveAdmin({ ...cfg, customModels: [...cfg.customModels, m as ModelInfo] })), "Model added and saved.");
  const removeModel = (id: string) => run(async () => load(await agentClient.saveAdmin({ ...cfg, customModels: cfg.customModels.filter((m) => m.id !== id) })), "Model removed and saved.");
  const withKey = st.providers.filter((p) => p.key.configured);
  const access = (u: string): UserAccess => cfg.users[u] ?? st.users.find((r) => r.username === u) ?? cfg.newUser;
  const setUser = (u: string, p: Partial<UserAccess>) => set({ users: { ...cfg.users, [u]: { ...access(u), ...p } } });
  const on = st.models.filter((m) => cfg.models[m.id]);
  const rows = st.users.filter((u) => !find.trim() || `${u.name} ${u.username}`.toLowerCase().includes(find.trim().toLowerCase()));

  return onTop(
    <div className="aadm" role="dialog" aria-modal="true" aria-label="AI models and access">
      <header className="aadm__head">
        <div>
          <h2 className="agent__title">AI models and access</h2>
          <p className="agent__sub">Set up once for the whole studio. Projects never hold a key.</p>
        </div>
        <div className="agent__actions">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="button" className="btn btn--primary" disabled={busy}
            onClick={() => void run(async () => load(await agentClient.saveAdmin(cfg)), "Saved.")}>Save</button>
        </div>
      </header>
      {note && <p className="acct__note" role="status">{note}</p>}
      {error && <p className="wiz__error" role="alert">{error}</p>}

      <section className="agent__card" aria-label="AI providers and API keys">
        <h3 className="agent__h">1. AI providers and API keys</h3>
        <p className="agent__dim agent__small">Add the key of each provider you want to use. A provider's models are listed under Models only after its key is added.
          Keys stay on the server; only the administrator sees this. On AWS a key can also come from the server's secrets file (for example OPENAI_API_KEY or ANTHROPIC_API_KEY).</p>
        <div className="aadm__providers">
          {st.providers.map((p) => (
            <KeyCard key={p.id} p={p} busy={busy} onSave={(v) => saveKey(p.id, v)}
              onTest={() => void run(async () => { const r = await agentClient.testKey(p.id); if (!r.ok) throw new Error(r.message); setNote(r.message); }, "")} />
          ))}
        </div>
      </section>

      <div className="aadm__grid">
        <section className="agent__card aadm__wide" aria-label="Models">
          <h3 className="agent__h">2. Models offered in the studio</h3>
          {st.models.length === 0 ? (
            <p className="agent__warn agent__small">No models yet. Add an API key above and that provider's models appear here.</p>
          ) : (
          <table className="agent__table">
            <thead><tr><th>On</th><th>Provider</th><th>Model</th><th>Use for</th><th>Price / 1M tokens</th><th>Default</th><th /></tr></thead>
            <tbody>
              {st.models.map((m) => (
                <tr key={m.id}>
                  <td><input type="checkbox" aria-label={`${m.label} on`} checked={!!cfg.models[m.id]}
                    onChange={(e) => set({ models: { ...cfg.models, [m.id]: e.target.checked } })} /></td>
                  <td className="agent__dim">{m.providerLabel ?? m.provider}</td>
                  <td className="mono">{m.id}</td>
                  <td>{m.use}</td>
                  <td className="mono">{usd(m.inPerM)} in · {usd(m.outPerM)} out</td>
                  <td><input type="radio" name="aadm-default" aria-label={`${m.label} default`} disabled={!cfg.models[m.id]}
                    checked={cfg.defaultModel === m.id} onChange={() => set({ defaultModel: m.id })} /></td>
                  <td>{m.custom && <button type="button" className="agent__x" aria-label={`Remove model ${m.id}`} disabled={busy}
                    onClick={() => void removeModel(m.id)}>×</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          )}
          {withKey.length > 0 && <AddModel providers={withKey} busy={busy} onAdd={addModel} />}
          <div className="aadm__nums">
            <label className="field"><span className="field__label">Max output tokens</span>
              <input className="field__input" type="number" min={1000} max={64000} value={cfg.maxOutputTokens} onChange={(e) => set({ maxOutputTokens: Number(e.target.value) })} /></label>
            <label className="field"><span className="field__label">Max steps per run</span>
              <input className="field__input" type="number" min={1} max={100} value={cfg.maxSteps} onChange={(e) => set({ maxSteps: Number(e.target.value) })} /></label>
            <label className="field"><span className="field__label">Spend cap per run ($)</span>
              <input className="field__input" type="number" min={0.01} step={0.01} value={cfg.spendCapPerRunUsd} onChange={(e) => set({ spendCapPerRunUsd: Number(e.target.value) })} /></label>
          </div>
        </section>

        <section className="agent__card" aria-label="Allowed tools">
          <h3 className="agent__h">Allowed tools</h3>
          <p className="agent__dim agent__small">What the agent may do. Anything that writes still needs the engineer's approval.</p>
          {Object.entries(st.tools).map(([id, label]) => (
            <label key={id} className="aadm__check"><input type="checkbox" checked={!!cfg.tools[id]} disabled={st.lockedTools.includes(id)}
              onChange={(e) => set({ tools: { ...cfg.tools, [id]: e.target.checked } })} /> {label}</label>
          ))}
          <label className="aadm__check agent__dim"><input type="checkbox" disabled /> Write outside the project folder (always off)</label>
        </section>

        <section className="agent__card" aria-label="Approval and memory">
          <h3 className="agent__h">Approval and memory</h3>
          <label className="aadm__check agent__dim"><input type="checkbox" checked disabled /> Show a preview and wait for approval before any change (always on)</label>
          <label className="aadm__check"><input type="checkbox" checked={cfg.snapshot} onChange={(e) => set({ snapshot: e.target.checked })} /> Keep a snapshot before each run so it can be undone</label>
          <label className="aadm__check"><input type="checkbox" checked={cfg.checkAfterApply} onChange={(e) => set({ checkAfterApply: e.target.checked })} /> Run the parameter check after applying</label>
          <label className="field"><span className="field__label">Saving to project memory</span>
            <select className="field__input" value={cfg.memoryMode} onChange={(e) => set({ memoryMode: e.target.value as AdminConfig["memoryMode"] })}>
              <option value="suggest">The agent suggests items, the engineer approves them</option>
              <option value="manual">Only what the engineer adds by hand</option>
            </select></label>
        </section>
      </div>

      <section className="agent__card" aria-label="Who can use which model">
        <div className="agent__cardhead">
          <h3 className="agent__h">3. Who can use which model</h3>
          <label className="aadm__find">Find user <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name or user name" /></label>
        </div>
        <div className="agent__tablebox">
          <table className="agent__table aadm__users">
            <thead><tr><th>User</th><th>Role</th><th>Agent</th>{st.models.map((m) => <th key={m.id}>{short(m.label)}</th>)}<th>Monthly limit ($)</th><th>Used this month</th></tr></thead>
            <tbody>
              {rows.map((u) => {
                const a = u.role === "admin" ? null : access(u.username);
                return (
                  <tr key={u.username}>
                    <td>{u.name} <span className="agent__dim mono">{u.username}</span></td>
                    <td className={u.role === "admin" ? "agent__accent" : "agent__dim"}>{u.role}</td>
                    <td>{a ? <input type="checkbox" aria-label={`${u.username} agent`} checked={a.agent} onChange={(e) => setUser(u.username, { agent: e.target.checked })} /> : "On"}</td>
                    {st.models.map((m) => (
                      <td key={m.id}>{a ? (
                        <input type="checkbox" aria-label={`${u.username} ${m.label}`} disabled={!cfg.models[m.id]} checked={a.models.includes(m.id)}
                          onChange={(e) => setUser(u.username, { models: e.target.checked ? [...a.models, m.id] : a.models.filter((x) => x !== m.id) })} />
                      ) : <span className="agent__dim">{cfg.models[m.id] ? "all" : "off"}</span>}</td>
                    ))}
                    <td>{a ? <input className="aadm__lim" type="number" min={0} step={1} aria-label={`${u.username} monthly limit`} placeholder="No limit"
                      value={a.monthlyLimitUsd ?? ""} onChange={(e) => setUser(u.username, { monthlyLimitUsd: e.target.value === "" ? null : Number(e.target.value) })} /> : "No limit"}</td>
                    <td className="mono">{usd(u.usedUsd)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="aadm__new">
          <span>New users get:</span>
          <label className="aadm__check"><input type="checkbox" checked={cfg.newUser.agent} onChange={(e) => set({ newUser: { ...cfg.newUser, agent: e.target.checked } })} /> Agent</label>
          {on.map((m) => (
            <label key={m.id} className="aadm__check"><input type="checkbox" checked={cfg.newUser.models.includes(m.id)}
              onChange={(e) => set({ newUser: { ...cfg.newUser, models: e.target.checked ? [...cfg.newUser.models, m.id] : cfg.newUser.models.filter((x) => x !== m.id) } })} /> {short(m.label)}</label>
          ))}
          <label className="aadm__check">limit $<input className="aadm__lim" type="number" min={0} aria-label="New users monthly limit" placeholder="No limit"
            value={cfg.newUser.monthlyLimitUsd ?? ""} onChange={(e) => set({ newUser: { ...cfg.newUser, monthlyLimitUsd: e.target.value === "" ? null : Number(e.target.value) } })} /> a month</label>
        </div>
        <p className="agent__dim agent__small">A user with the agent off still opens projects, but the Agent tab only says it is off. Administrators may use every model that is on.</p>
      </section>

      <section className="agent__card">
        <label htmlFor="aadm-global" className="agent__h">Instructions for every project</label>
        <p className="agent__dim agent__small">Added before each project's own instructions.</p>
        <textarea id="aadm-global" rows={3} value={cfg.globalInstructions} onChange={(e) => set({ globalInstructions: e.target.value })}
          placeholder="e.g. Follow AUTOSAR 4.x naming. Explain every pin change against the HSIS." />
      </section>
    </div>
  );
}

const short = (label: string) => label.replace(/^(GPT-|Claude |Gemini )/, "");

/** One provider's key: status, last four characters, replace, remove and test. The key is never shown again. */
function KeyCard({ p, busy, onSave, onTest }: { p: ProviderInfo; busy: boolean; onSave: (key: string) => Promise<boolean>; onTest: () => void }) {
  const [key, setKey] = useState("");
  const k = p.key;
  return (
    <div className="aadm__keybox" role="group" aria-label={p.label}>
      <div className="aadm__key">
        <div>
          <div className="aadm__pname">{p.label}</div>
          {k.configured && <div className="mono">••••••••{k.last4}</div>}
          <div className="agent__dim agent__small">{k.configured ? `${k.sourceText} · ${p.models} model${p.models === 1 ? "" : "s"}` : `${p.models} model${p.models === 1 ? "" : "s"} once the key is added`}</div>
        </div>
        <span className={k.configured ? "agent__ok" : "agent__dim"}>● {k.configured ? "Set" : "Not set"}</span>
      </div>
      {k.source === "env" ? (
        <p className="agent__dim agent__small">The server's environment provides this key ({p.env}); change it there.</p>
      ) : (
        <form className="aadm__keyform" onSubmit={(e) => { e.preventDefault(); void onSave(key).then((ok) => { if (ok) setKey(""); }); }}>
          <label className="field"><span className="field__label">{k.configured ? "Replace key" : "Enter key"}</span>
            <input className="field__input" type="password" autoComplete="off" spellCheck={false} aria-label={`${p.label} API key`}
              placeholder={p.placeholder || "API key"} value={key} onChange={(e) => setKey(e.target.value)} /></label>
          <button type="submit" className="btn btn--sm" disabled={!key.trim() || busy}>Save key</button>
        </form>
      )}
      <div className="agent__actions">
        <button type="button" className="btn btn--sm" disabled={!k.configured || busy} onClick={onTest} aria-label={`Test ${p.label}`}>Test connection</button>
        {k.source === "stored" && (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void onSave("")} aria-label={`Remove ${p.label} key`}>Remove key</button>
        )}
        {!k.configured && <a className="aadm__getkey" href={p.keyUrl} target="_blank" rel="noreferrer">Get a key</a>}
      </div>
    </div>
  );
}

/** A model of a provider that is not in the list: its id as the provider names it, and its price (for the spend limits). */
function AddModel({ providers, busy, onAdd }: { providers: ProviderInfo[]; busy: boolean; onAdd: (m: Partial<ModelInfo>) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const empty = { provider: providers[0].id, id: "", label: "", inPerM: "", outPerM: "" };
  const [m, setM] = useState(empty);
  if (!open) return <button type="button" className="btn btn--sm aadm__addbtn" onClick={() => setOpen(true)}>Add a model</button>;
  const ok = m.id.trim() && m.inPerM !== "" && m.outPerM !== "";
  return (
    <form className="aadm__addmodel" aria-label="Add a model" onSubmit={(e) => {
      e.preventDefault();
      void onAdd({ provider: m.provider as ProviderId, id: m.id.trim(), label: m.label.trim() || m.id.trim(), inPerM: Number(m.inPerM), outPerM: Number(m.outPerM) })
        .then((done) => { if (done) { setM(empty); setOpen(false); } });
    }}>
      <label className="field"><span className="field__label">Provider</span>
        <select className="field__input" value={m.provider} onChange={(e) => setM({ ...m, provider: e.target.value as ProviderId })}>
          {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select></label>
      <label className="field"><span className="field__label">Model id</span>
        <input className="field__input mono" value={m.id} onChange={(e) => setM({ ...m, id: e.target.value })} placeholder="as the provider names it" /></label>
      <label className="field"><span className="field__label">Name</span>
        <input className="field__input" value={m.label} onChange={(e) => setM({ ...m, label: e.target.value })} placeholder="optional" /></label>
      <label className="field"><span className="field__label">$ / 1M in</span>
        <input className="field__input aadm__lim" type="number" min={0} step={0.01} value={m.inPerM} onChange={(e) => setM({ ...m, inPerM: e.target.value })} /></label>
      <label className="field"><span className="field__label">$ / 1M out</span>
        <input className="field__input aadm__lim" type="number" min={0} step={0.01} value={m.outPerM} onChange={(e) => setM({ ...m, outPerM: e.target.value })} /></label>
      <button type="submit" className="btn btn--sm btn--primary" disabled={!ok || busy}>Add</button>
      <button type="button" className="btn btn--sm" onClick={() => { setM(empty); setOpen(false); }}>Cancel</button>
    </form>
  );
}
