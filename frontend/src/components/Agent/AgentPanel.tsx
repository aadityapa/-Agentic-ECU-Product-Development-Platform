import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "../../types/project";
import {
  PROVIDER_LABEL,
  agentClient, usd,
  type AgentState, type MemoryItem, type Run, type RunStatus,
} from "../../api/agentClient";
import { AgentAdmin } from "./AgentAdmin";
import "./agent.css";

const STATUS: Record<RunStatus, string> = {
  running: "Working",
  awaiting_approval: "Awaiting approval",
  answered: "Answered",
  applied: "Applied",
  rejected: "Rejected",
  undone: "Undone",
  failed: "Failed",
  replaced: "Replaced by a follow-up",
};
const KIND_TEXT: Record<MemoryItem["kind"], string> = { decision: "Decision", naming: "Naming", learned: "Learned", note: "Note" };
const POLL_MS = (globalThis as { __KARNEX_NO_WAIT__?: boolean }).__KARNEX_NO_WAIT__ ? 0 : 1500;

const when = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

/** The project's AI agent: give a task, see the steps, approve the proposed changes. */
export function AgentPanel({ project }: { project: Project }) {
  const pid = project.id;
  const [state, setState] = useState<AgentState | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [task, setTask] = useState("");
  const [followUp, setFollowUp] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [diff, setDiff] = useState(false);
  const [admin, setAdmin] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async () => {
    const s = await agentClient.state(pid);
    setState(s);
    return s;
  }, [pid]);

  const follow = useCallback((r: Run) => {
    setRun(r);
    if (timer.current) clearTimeout(timer.current);
    if (r.status === "running") {
      timer.current = setTimeout(() => {
        void agentClient.run(pid, r.id).then(follow).catch((e) => setError(String(e instanceof Error ? e.message : e)));
      }, POLL_MS);
    } else {
      void reload();
    }
  }, [pid, reload]);

  useEffect(() => {
    let alive = true;
    void reload().then((s) => {
      if (alive && s.runs[0]) void agentClient.run(pid, s.runs[0].id).then((r) => alive && follow(r));
    }).catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; if (timer.current) clearTimeout(timer.current); };
  }, [pid, reload, follow]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(""); setBusy(true);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  const send = () => act(async () => {
    const r = await agentClient.start(pid, task.trim(), followUp && run ? run.id : undefined);
    setTask(""); setFollowUp(false); setDiff(false);
    follow(r);
  });

  if (!state) {
    return <div className="agent agent--loading" aria-busy="true">{error ? <p className="wiz__error" role="alert">{error}</p> : "Loading the agent…"}</div>;
  }
  const { access } = state;
  const working = run?.status === "running";
  const waiting = run?.status === "awaiting_approval";

  return (
    <div className="agent">
      <section className="agent__main" aria-label="Agent chat">
        <header className="agent__head">
          <div>
            <h2 className="agent__title">Project agent</h2>
            <p className="agent__sub">Give a task in plain words. The agent plans it, shows the changes, and applies them only after you approve.</p>
          </div>
          <div className="agent__headctl">
            <label className="agent__model">
              <span className="sr-only">Model</span>
              <select aria-label="Model" value={state.model} disabled={!access.models.length || working}
                onChange={(e) => void act(async () => { await agentClient.saveSettings(pid, { model: e.target.value }); await reload(); })}>
                {(["anthropic", "openai"] as const).map((p) => access.models.some((m) => m.provider === p) && (
                  <optgroup key={p} label={PROVIDER_LABEL[p]}>
                    {access.models.filter((m) => m.provider === p).map((m) => <option key={m.id} value={m.id}>{m.id}{m.ready === false ? " · key not set" : ""}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            {access.role === "admin" && <button type="button" className="btn btn--sm" onClick={() => setAdmin(true)}>AI models and access</button>}
            <button type="button" className="btn btn--sm" disabled={working || !run}
              onClick={() => { setRun(null); setFollowUp(false); setTask(""); setDiff(false); }}>New run</button>
          </div>
        </header>

        {!access.agent && <p className="agent__banner" role="status">The agent is turned off for your account. Ask your administrator.</p>}
        {access.agent && !access.keyConfigured && (
          <p className="agent__banner" role="status">The administrator has not set an API key for your models yet{access.role === "admin" ? ": open AI models and access above" : ". Ask your administrator"}.</p>
        )}

        {access.agent && access.keyConfigured && access.models.find((m) => m.id === state.model)?.ready === false && (
          <p className="agent__banner" role="status">This project's model needs a key the administrator has not set yet. Pick another model or ask your administrator.</p>
        )}

        <div className="agent__chat" aria-live="polite">
          {!run && <p className="agent__empty">No task yet. Try “Remap PWM_OUT_M1 to eGTM and revalidate”.</p>}
          {run && (
            <>
              {run.transcript.map((m, i) => (
                <div key={i} className={`agent__msg agent__msg--${m.role}`}>
                  <div className="agent__who">{m.role === "user" ? "You" : "Agent"}{i === 0 ? ` · ${when(run.createdAt)}` : ""}</div>
                  <div className="agent__text">{m.text}</div>
                </div>
              ))}
              {run.steps.length > 0 && (
                <ol className="agent__steps" aria-label="Steps">
                  {run.steps.map((s, i) => (
                    <li key={i} className={s.ok ? "is-ok" : "is-err"}>
                      <span aria-hidden="true">{s.ok ? "✓" : "✕"}</span> {s.tool}
                      {typeof s.args.path === "string" ? ` · ${s.args.path}` : typeof s.args.text === "string" ? ` · “${s.args.text}”` : typeof s.args.query === "string" ? ` · “${s.args.query}”` : ""}
                      {!s.ok && <span className="agent__steperr"> — {s.summary.replace(/^Error: /, "")}</span>}
                    </li>
                  ))}
                  {working && <li className="is-run"><span aria-hidden="true">●</span> working…</li>}
                  {waiting && <li className="is-wait"><span aria-hidden="true">●</span> waiting for your approval before writing</li>}
                </ol>
              )}
              {working && run.steps.length === 0 && <p className="agent__empty">Working…</p>}
              {run.status === "failed" && <p className="wiz__error" role="alert">{run.error}</p>}

              {(run.proposal.edits.length > 0 || run.proposal.memory.length > 0) && run.status !== "running" && (
                <div className="agent__prop" aria-label="Proposed changes" role="region">
                  <div className="agent__prophead">
                    <strong>Proposed changes</strong>
                    <span className="agent__dim"> · {run.proposal.edits.length} edit{run.proposal.edits.length === 1 ? "" : "s"}
                      {run.proposal.memory.length ? `, ${run.proposal.memory.length} memory item${run.proposal.memory.length === 1 ? "" : "s"}` : ""}</span>
                    <span className={`agent__badge agent__badge--${run.status}`}>{waiting ? "Not applied" : STATUS[run.status]}</span>
                  </div>
                  {run.proposal.edits.length > 0 && (
                    <div className="agent__tablebox">
                      <table className="agent__table">
                        <thead><tr><th>File</th><th>Before</th><th>After</th><th>Why</th></tr></thead>
                        <tbody>
                          {run.proposal.edits.map((e) => (
                            <tr key={e.id}>
                              <td className="mono">{e.path}{e.kind === "new" ? " (new)" : ""}</td>
                              <td className="agent__before"><pre>{diff ? e.old : clip(e.old)}</pre></td>
                              <td className="agent__after"><pre>{diff ? e.new : clip(e.new)}</pre></td>
                              <td>{e.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {run.proposal.memory.length > 0 && (
                    <ul className="agent__propmem" aria-label="Proposed memory">
                      {run.proposal.memory.map((m, i) => <li key={i}><span className="agent__kind">{m.kind}</span> {m.text}</li>)}
                    </ul>
                  )}
                  {waiting && <p className="agent__dim agent__note">After apply: the studio's parameter check runs again. A snapshot is kept so you can undo the run.</p>}
                  {run.status === "applied" && run.check && <pre className="agent__check" aria-label="Check after apply">{run.check}</pre>}
                  <div className="agent__actions">
                    {waiting && <>
                      <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void act(async () => follow(await agentClient.approve(pid, run.id)))}>Approve and apply</button>
                      <button type="button" className="btn" onClick={() => setDiff(!diff)}>{diff ? "Short view" : "View full diff"}</button>
                      <button type="button" className="btn" onClick={() => { setFollowUp(true); setTask(""); }}>Ask for changes</button>
                      <button type="button" className="btn agent__reject" disabled={busy} onClick={() => void act(async () => follow(await agentClient.reject(pid, run.id)))}>Reject</button>
                    </>}
                    {run.status === "applied" && run.applied?.undoable && (
                      <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => follow(await agentClient.undo(pid, run.id)))}>Undo this run</button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <form className="agent__composer" onSubmit={(e) => { e.preventDefault(); if (task.trim() && !working) void send(); }}>
          <label htmlFor="agent-task" className="agent__label">{followUp ? "What should change in the proposal?" : "Task for the agent"}</label>
          <textarea id="agent-task" rows={2} value={task} disabled={working || !access.agent}
            placeholder={followUp ? "e.g. Use TOM1 instead of TOM0" : "e.g. Add a DTC for mirror fold overcurrent and update the SWC"}
            onChange={(e) => setTask(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (task.trim() && !working) void send(); } }} />
          <div className="agent__composerfoot">
            <div className="agent__chips">
              <span className="agent__chip">Context: requirements · HSIS · pin map · K-Stack</span>
              <span className="agent__chip">{state.settings.memoryEnabled ? "Memory on" : "Memory off"}</span>
              {access.monthlyLimitUsd !== null && <span className="agent__chip">This month {usd(access.usedUsd)} of {usd(access.monthlyLimitUsd)}</span>}
            </div>
            <div className="agent__actions">
              {followUp && <button type="button" className="btn" onClick={() => setFollowUp(false)}>Cancel</button>}
              <button type="submit" className="btn btn--primary" disabled={!task.trim() || working || busy || !access.agent}>Send</button>
            </div>
          </div>
        </form>
        {error && <p className="wiz__error" role="alert">{error}</p>}
      </section>

      <aside className="agent__side" aria-label="Agent context">
        <Instructions pid={pid} value={state.settings.instructions} onSaved={reload} />
        <Memory pid={pid} items={state.memory} enabled={state.settings.memoryEnabled} onChange={reload} />
        <section className="agent__card">
          <h3 className="agent__h">Run history</h3>
          {state.runs.length === 0 && <p className="agent__dim">No runs yet.</p>}
          <ul className="agent__hist" aria-label="Run history">
            {state.runs.slice(0, 12).map((r) => (
              <li key={r.id}>
                <button type="button" className={`agent__histbtn ${run?.id === r.id ? "is-on" : ""}`}
                  onClick={() => void act(async () => follow(await agentClient.run(pid, r.id)))}>
                  <span className="agent__histtask">{r.task}</span>
                  <span className={`agent__st agent__st--${r.status}`}>{STATUS[r.status]}{r.finishedAt ? ` · ${when(r.finishedAt)}` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
          {run && <p className="agent__dim">This run: {Math.round((run.usage.input + run.usage.output) / 100) / 10}k tokens · about {usd(run.usage.usd)} · {run.model}</p>}
        </section>
      </aside>
      {admin && <AgentAdmin onClose={() => { setAdmin(false); void reload(); }} />}
    </div>
  );
}

function clip(s: string): string {
  const lines = s.split("\n");
  const t = lines.slice(0, 6).join("\n");
  return lines.length > 6 || t.length > 400 ? `${t.slice(0, 400)}\n…` : t;
}

function Instructions({ pid, value, onSaved }: { pid: string; value: string; onSaved: () => Promise<unknown> }) {
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <section className="agent__card">
      <div className="agent__cardhead">
        <h3 className="agent__h">Project instructions</h3>
        {!edit && <button type="button" className="agent__link" onClick={() => setEdit(true)}>Edit</button>}
      </div>
      {edit ? (
        <form onSubmit={(e) => { e.preventDefault(); void agentClient.saveSettings(pid, { instructions: text }).then(onSaved).then(() => setEdit(false)); }}>
          <textarea aria-label="Project instructions" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="agent__actions">
            <button type="button" className="btn btn--sm" onClick={() => { setText(value); setEdit(false); }}>Cancel</button>
            <button type="submit" className="btn btn--sm btn--primary">Save</button>
          </div>
        </form>
      ) : (
        <p className="agent__instr">{value || <span className="agent__dim">None yet. Rules the agent follows in every task of this project.</span>}</p>
      )}
      <p className="agent__dim agent__small">Sent with every task in this project only.</p>
    </section>
  );
}

function Memory({ pid, items, enabled, onChange }: { pid: string; items: MemoryItem[]; enabled: boolean; onChange: () => Promise<unknown> }) {
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const [kind, setKind] = useState<MemoryItem["kind"]>("decision");
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirm, setConfirm] = useState(false);
  const shown = all ? items : items.slice(-5).reverse();
  return (
    <section className="agent__card">
      <div className="agent__cardhead">
        <h3 className="agent__h">Project memory <span className="agent__dim">· {items.length} item{items.length === 1 ? "" : "s"}</span></h3>
        <button type="button" className="agent__link" onClick={() => setAdding(!adding)}>+ Add</button>
      </div>
      <p className="agent__dim agent__small">Saved with this project. Never shared with other projects.{enabled ? "" : " Memory is off for this project."}</p>
      {adding && (
        <form className="agent__memadd" onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return; void agentClient.addMemory(pid, kind, text).then(onChange).then(() => { setText(""); setAdding(false); }); }}>
          <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as MemoryItem["kind"])}>
            {Object.entries(KIND_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input aria-label="Memory text" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Mirror motors use eGTM TOM0" />
          <button type="submit" className="btn btn--sm btn--primary" disabled={!text.trim()}>Add</button>
        </form>
      )}
      <ul className="agent__mem" aria-label="Project memory">
        {shown.map((m) => (
          <li key={m.id}>
            {editing === m.id ? (
              <form className="agent__memedit" onSubmit={(e) => { e.preventDefault(); void agentClient.editMemory(pid, m.id, draft).then(onChange).then(() => setEditing(null)); }}>
                <input aria-label="Edit memory text" value={draft} onChange={(e) => setDraft(e.target.value)} />
                <button type="submit" className="btn btn--sm">Save</button>
              </form>
            ) : (
              <>
                <button type="button" className="agent__memtext" title="Edit" onClick={() => { setEditing(m.id); setDraft(m.text); }}>
                  <span className="agent__kind">{KIND_TEXT[m.kind]}</span>{m.text}
                </button>
                <button type="button" className="agent__x" aria-label={`Delete memory item: ${m.text}`}
                  onClick={() => void agentClient.deleteMemory(pid, m.id).then(onChange)}>✕</button>
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="agent__cardfoot">
        {items.length > 5 && <button type="button" className="agent__link" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length}`}</button>}
        {items.length > 0 && (confirm ? (
          <span>Clear all {items.length}? <button type="button" className="agent__link agent__danger" onClick={() => void agentClient.clearMemory(pid).then(onChange).then(() => setConfirm(false))}>Yes, clear</button>{" "}
            <button type="button" className="agent__link" onClick={() => setConfirm(false)}>No</button></span>
        ) : <button type="button" className="agent__link agent__danger" onClick={() => setConfirm(true)}>Clear memory</button>)}
      </div>
    </section>
  );
}
