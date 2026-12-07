import { useEffect, useState } from "react";
import { agentClient, usd, PROVIDER_LABEL, type AdminConfig, type AdminState, type KeyStatus, type Provider, type UserAccess } from "../../api/agentClient";
import "./agent.css";

/** Administrator: the API keys (per provider or one OpenRouter key), the models the studio offers, and who may use which model. */
export function AgentAdmin({ onClose }: { onClose: () => void }) {
  const [st, setSt] = useState<AdminState | null>(null);
  const [cfg, setCfg] = useState<AdminConfig | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [find, setFind] = useState("");

  const load = (s: AdminState) => { setSt(s); setCfg(JSON.parse(JSON.stringify(s.config))); };
  useEffect(() => { void agentClient.admin().then(load).catch((e) => setError(e instanceof Error ? e.message : String(e))); }, []);

  const run = async (fn: () => Promise<void>, done: string): Promise<boolean> => {
    setError(""); setNote(""); setBusy(true);
    try { await fn(); setNote(done); return true; } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; } finally { setBusy(false); }
  };
  if (!st || !cfg) {
    return <div className="aadm" role="dialog" aria-label="AI models and access">{error ? <p className="wiz__error" role="alert">{error}</p> : "Loading…"}
      <button type="button" className="btn btn--sm" onClick={onClose}>Close</button></div>;
  }
  const set = (p: Partial<AdminConfig>) => setCfg({ ...cfg, ...p });
  const access = (u: string): UserAccess => cfg.users[u] ?? st.users.find((r) => r.username === u) ?? cfg.newUser;
  const setUser = (u: string, p: Partial<UserAccess>) => set({ users: { ...cfg.users, [u]: { ...access(u), ...p } } });
  const on = st.models.filter((m) => cfg.models[m.id]);
  const rows = st.users.filter((u) => !find.trim() || `${u.name} ${u.username}`.toLowerCase().includes(find.trim().toLowerCase()));

  return (
    <div className="aadm" role="dialog" aria-label="AI models and access">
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

      <div className="aadm__grid">
        <section className="agent__card" aria-label="API key">
          <h3 className="agent__h">1. API keys</h3>
          <label className="field"><span className="field__label">How the studio reaches the models</span>
            <select className="field__input" aria-label="Key mode" value={cfg.keyMode}
              onChange={(e) => set({ keyMode: e.target.value as AdminConfig["keyMode"] })}>
              <option value="direct">Separate provider keys (Anthropic key and OpenAI key)</option>
              <option value="openrouter">One OpenRouter key for all models</option>
            </select></label>
          <p className="agent__dim agent__small">{cfg.keyMode === "openrouter"
            ? "Every model, Claude and GPT, goes through OpenRouter with one key and one bill. Save to apply."
            : "Claude models use the Anthropic key, GPT models use the OpenAI key. The studio's existing OpenAI key is reused. Save to apply."}</p>
          {(cfg.keyMode === "openrouter" ? ["openrouter"] as Provider[] : ["anthropic", "openai"] as Provider[]).map((p) => (
            <KeyCard key={p} k={st.keys[p]} busy={busy}
              onSave={(v) => run(async () => { const k = await agentClient.setKey(p, v); setSt({ ...st, keys: { ...st.keys, [p]: k } }); }, "Key saved on the server.")}
              onTest={() => run(async () => { const r = await agentClient.testKey(p); if (!r.ok) throw new Error(r.message); setNote(r.message); }, "")} />
          ))}
          <p className="agent__dim agent__small">Only the administrator sees this. On AWS a key can also come from the server's secrets file (ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY) or from AWS Secrets Manager (ANTHROPIC_SECRET_ID).</p>
        </section>

        <section className="agent__card" aria-label="Models">
          <h3 className="agent__h">2. Models offered in the studio</h3>
          <table className="agent__table">
            <thead><tr><th>On</th><th>Model</th><th>Provider</th><th>Use for</th><th>Price / 1M tokens</th><th>Default</th></tr></thead>
            <tbody>
              {st.models.map((m) => (
                <tr key={m.id}>
                  <td><input type="checkbox" aria-label={`${m.label} on`} checked={!!cfg.models[m.id]}
                    onChange={(e) => set({ models: { ...cfg.models, [m.id]: e.target.checked } })} /></td>
                  <td className="mono">{m.id}</td>
                  <td>{PROVIDER_LABEL[m.provider]}{m.ready === false && <span className="agent__warn agent__small"> · no key</span>}</td>
                  <td>{m.use}</td>
                  <td className="mono">{usd(m.inPerM)} in · {usd(m.outPerM)} out</td>
                  <td><input type="radio" name="aadm-default" aria-label={`${m.label} default`} disabled={!cfg.models[m.id]}
                    checked={cfg.defaultModel === m.id} onChange={() => set({ defaultModel: m.id })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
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

const short = (label: string) => label.replace("Claude ", "");

/** One provider's key: status, last four characters, replace, and test. The key is never shown again. */
function KeyCard({ k, busy, onSave, onTest }: { k: KeyStatus; busy: boolean; onSave: (key: string) => Promise<boolean>; onTest: () => void }) {
  const [key, setKey] = useState("");
  const prefix = k.provider === "anthropic" ? "sk-ant-" : k.provider === "openrouter" ? "sk-or-" : "sk-";
  return (
    <div className="aadm__keybox" aria-label={`${k.label} key`}>
      <div className="aadm__key">
        <div>
          <div className="agent__dim agent__small">{k.label} API key</div>
          <div className="mono">{k.configured ? `${prefix}••••••••${k.last4}` : "Not set"}</div>
          <div className="agent__dim agent__small">{k.sourceText}</div>
        </div>
        <span className={k.configured ? "agent__ok" : "agent__warn"}>● {k.configured ? "Set" : "Missing"}</span>
      </div>
      {k.source === "env" || k.source === "aws" ? (
        <p className="agent__dim agent__small">The server's {k.source === "aws" ? "AWS Secrets Manager secret" : "environment"} provides this key; change it there.</p>
      ) : (
        <form className="aadm__keyform" onSubmit={(e) => { e.preventDefault(); void onSave(key).then((ok) => { if (ok) setKey(""); }); }}>
          <label className="field"><span className="field__label">{k.configured ? "Replace key" : "Enter key"}</span>
            <input className="field__input" type="password" autoComplete="off" spellCheck={false} aria-label={`${k.label} API key`}
              placeholder={`${prefix}…`} value={key} onChange={(e) => setKey(e.target.value)} /></label>
          <button type="submit" className="btn btn--sm" disabled={!key.trim() || busy}>Save key</button>
        </form>
      )}
      <div className="agent__actions">
        <button type="button" className="btn btn--sm" aria-label={`Test ${k.label}`} disabled={!k.configured || busy} onClick={onTest}>Test connection</button>
      </div>
    </div>
  );
}
