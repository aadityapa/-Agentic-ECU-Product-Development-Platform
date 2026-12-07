import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { label, undecided, type Choice, type SyncChange, type SyncError, type SyncResult, type SyncSettings, type SyncState, type Synced } from "../../api/kstackSync";

// Sync from K-Stack on the Review page: what the engineer changed in the K-Stack workspace since the last push,
// the error list with each error's status, and the decisions that make K-Stack's edits the new baseline.

const time = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};
const show = (v: string | null) => (v === null ? "(none)" : v === "" ? "(empty)" : v);
const STATUS: Record<SyncError["status"], string> = { new: "New", open: "Open", resolved: "Resolved" };

export interface SyncPanelProps {
  state: SyncState | null;
  synced: Synced | null;
  busy: boolean;
  note: string;
  error: string;
  /** The changes view is open (e.g. after "Review the edits first" before a push). */
  reviewing: boolean;
  onReview: (open: boolean) => void;
  onSync: () => void;
  onAdopt: (choices: Record<string, Choice>) => void;
  onSettings: (s: Partial<SyncSettings>) => void;
}

export function KStackSyncPanel({ state, synced, busy, note, error, reviewing, onReview, onSync, onAdopt, onSettings }: SyncPanelProps) {
  const r = synced?.result ?? null;
  const [filter, setFilter] = useState<"all" | "open" | "resolved">("all");
  const errors = (r?.errors ?? []).filter((e) => filter === "all" || (filter === "open" ? e.status !== "resolved" : e.status === "resolved"));
  const s = r?.summary;
  const settings = state?.settings;
  return (
    <section className="kss" aria-label="Sync from K-Stack">
      <div className="kss__head">
        <div>
          <h4>Sync from K-Stack</h4>
          <p className="wiz__hint">Reads the project back from K-Stack, shows what you changed there since the last push, and refreshes the error list.
            Nothing in K-Stack is changed by a sync.</p>
        </div>
        <button type="button" className="btn" disabled={busy} onClick={onSync}>{busy ? "Syncing…" : r ? "Sync again" : "Sync from K-Stack"}</button>
      </div>
      {busy && <p role="status" className="kss__note">{note || "Reading K-Stack…"}</p>}
      {!busy && !r && state?.baseline && (
        <p className="wiz__hint">Baseline: K-Stack as it was {state.baseline.reason === "push" ? "after the push" : state.baseline.reason === "adopt" ? "after your last adoption" : "at the first sync"} on {time(state.baseline.takenAt)}.</p>
      )}
      {!busy && !r && state && !state.baseline && <p className="wiz__hint">No baseline yet: the first sync takes K-Stack as it is now.</p>}
      {error && <p className="wiz__error" role="alert">{error}</p>}

      {r && s && (
        <>
          <div className="kss__banner" role="status">
            {!r.hasBaseline
              ? <strong>First sync: K-Stack as it is now is the baseline. Edits you make in K-Stack from now on show up here.</strong>
              : <>
                <strong>Synced with the K-Stack workspace at {time(r.at)}</strong>
                <span>{s.edited === 0 ? "No edits in K-Stack since the last push." : `K-Stack has ${s.edited} edit${s.edited === 1 ? "" : "s"} made since ${time(r.baselineAt)}.`}{" "}
                  {s.resolved} error{s.resolved === 1 ? " is" : "s are"} now fixed, {s.open} still open, {s.new} new.
                  {s.conflicts ? ` ${s.conflicts} edit${s.conflicts === 1 ? " conflicts" : "s conflict"} with changes in the studio.` : ""}
                  {r.adopted ? ` ${r.adopted.adopted} edit(s) adopted without asking (Sync settings).` : ""}</span>
              </>}
            {r.hasBaseline && s.edited > 0 && <button type="button" className="btn btn--primary btn--sm" onClick={() => onReview(true)}>Review {s.edited} change{s.edited === 1 ? "" : "s"}</button>}
          </div>
          <dl className="kss__tiles" aria-label="Sync summary">
            <div><dt>Edited in K-Stack</dt><dd>{s.edited}</dd></div>
            <div className="is-ok"><dt>Resolved</dt><dd>{s.resolved}</dd></div>
            <div className="is-warn"><dt>Still open</dt><dd>{s.open}</dd></div>
            <div className="is-bad"><dt>New</dt><dd>{s.new}</dd></div>
            <div className="is-conflict"><dt>Conflicts</dt><dd>{s.conflicts}</dd></div>
          </dl>
          <div className="kss__errors">
            <div className="kss__bar">
              <h5>Error list</h5>
              <div role="group" aria-label="Show errors" className="kss__chips">
                {([["all", `All ${r.errors.length}`], ["open", `Open ${s.open + s.new}`], ["resolved", `Resolved in K-Stack ${s.resolved}`]] as const).map(([v, t]) => (
                  <button key={v} type="button" className={`kss__chip ${filter === v ? "is-on" : ""}`} aria-pressed={filter === v} onClick={() => setFilter(v)}>{t}</button>
                ))}
              </div>
            </div>
            {errors.length === 0 ? <p className="wiz__hint">{r.errors.length ? "None in this view." : "K-Stack reports no errors or warnings."}</p> : (
              <div className="kss__scroll">
                <table className="kss__table" aria-label="Errors from K-Stack">
                  <thead><tr><th>Status</th><th>Severity</th><th>Module</th><th>Path · field</th><th>Message</th></tr></thead>
                  <tbody>
                    {errors.map((e, i) => (
                      <tr key={i} className={`is-${e.status}`}>
                        <td><span className={`kss__tag is-${e.status}`}>{STATUS[e.status]}</span></td>
                        <td>{/^err/i.test(e.severity) ? "Error" : "Warning"}</td>
                        <td>{e.module}</td>
                        <td className="kss__mono">{e.path}{e.field ? ` · ${e.field}` : ""}</td>
                        <td className="kss__msg">{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="wiz__hint">Resolved means K-Stack's validation no longer reports it after your edits in the workspace.</p>
          </div>
        </>
      )}

      {settings && (
        <fieldset className="kss__settings">
          <legend>Sync settings</legend>
          <label className="wiz__check"><input type="checkbox" checked={settings.beforePush} onChange={(e) => onSettings({ beforePush: e.target.checked })} />
            <span>Sync before every push <span className="wiz__hint">(the push stops when K-Stack has edits the studio has not seen)</span></span></label>
          <label className="wiz__check"><input type="checkbox" checked={settings.onOpen} onChange={(e) => onSettings({ onOpen: e.target.checked })} />
            <span>Sync when K-Stack is connected</span></label>
          <label className="wiz__check"><input type="checkbox" checked={settings.autoAdopt} onChange={(e) => onSettings({ autoAdopt: e.target.checked })} />
            <span>Adopt K-Stack edits without asking <span className="wiz__hint">(only when none conflicts)</span></span></label>
        </fieldset>
      )}
      {!!state?.history.length && (
        <details className="kss__history">
          <summary>Sync history</summary>
          <ul>{state.history.slice(0, 8).map((h, i) => <li key={i}><span>{time(h.at)} · {h.kind}</span><span>{h.note}</span></li>)}</ul>
        </details>
      )}
      {r && reviewing && <ChangesDialog result={r} busy={busy} onClose={() => onReview(false)} onAdopt={onAdopt} />}
    </section>
  );
}

/** What changed in K-Stack: conflicts first (K-Stack or Studio for each), then the edits made only in K-Stack. */
export function ChangesDialog({ result, busy, onClose, onAdopt }: { result: SyncResult; busy: boolean; onClose: () => void; onAdopt: (c: Record<string, Choice>) => void }) {
  const conflicts = result.changes.filter((c) => c.conflict);
  const only = result.changes.filter((c) => !c.conflict);
  const [choice, setChoice] = useState<Record<string, Choice>>(() => Object.fromEntries(result.changes.map((c) => [c.key, c.conflict ? "later" : "kstack"])));
  useEffect(() => { setChoice(Object.fromEntries(result.changes.map((c) => [c.key, c.conflict ? "later" : "kstack"]))); }, [result]);
  const decided = Object.values(choice).filter((c) => c !== "later").length;
  const open = conflicts.filter((c) => choice[c.key] === "later").length;
  const set = (key: string, c: Choice) => setChoice((x) => ({ ...x, [key]: c }));
  return createPortal(
    <div className="fned__veil" role="presentation">
      <div className="fned kss__dialog" role="dialog" aria-modal="true" aria-label="What changed in K-Stack">
        <header>
          <h2>What changed in K-Stack</h2>
          <p className="wiz__hint">Your workspace compared with the baseline of {time(result.baselineAt)}. Adopted edits become the new baseline, so the next push keeps them.</p>
        </header>
        <div className="fned__body">
          {conflicts.length > 0 && (
            <section className="kss__group is-conflict" aria-label="Conflicts">
              <h3>Conflicts <span className="wiz__hint">· changed in K-Stack and in the studio since the last push</span></h3>
              <div className="kss__scroll">
                <table className="kss__table">
                  <thead><tr><th>Module</th><th>Item</th><th>Last pushed</th><th>K-Stack now</th><th>Studio now</th><th>Keep</th></tr></thead>
                  <tbody>{conflicts.map((c) => <ChangeRow key={c.key} c={c} conflict choice={choice[c.key]} onChoice={(v) => set(c.key, v)} />)}</tbody>
                </table>
              </div>
              <p className="wiz__hint">Studio means the next push sets the studio's value over your K-Stack edit.</p>
            </section>
          )}
          {only.length > 0 && (
            <section className="kss__group" aria-label="Edits made only in K-Stack">
              <h3>Edits made only in K-Stack <span className="wiz__hint">· {only.length}, no conflict</span></h3>
              <div className="kss__scroll">
                <table className="kss__table">
                  <thead><tr><th><span className="kss__sr">Adopt</span></th><th>Module</th><th>Item</th><th>Last pushed</th><th>K-Stack now</th><th>Fixes</th></tr></thead>
                  <tbody>{only.map((c) => <ChangeRow key={c.key} c={c} choice={choice[c.key]} onChoice={(v) => set(c.key, v)} />)}</tbody>
                </table>
              </div>
              {only.some((c) => c.overwritten) && <p className="wiz__hint">Marked "push would overwrite": the studio sends this value. Adopt it so the next push leaves K-Stack's.</p>}
            </section>
          )}
          {result.changes.length === 0 && <p>No edits in K-Stack since the last push.</p>}
        </div>
        <footer>
          <span className="wiz__hint">{decided} of {result.changes.length} chosen{open ? ` · ${open} conflict(s) not decided yet` : ""}</span>
          <button type="button" className="btn" onClick={onClose}>Decide later</button>
          <button type="button" className="btn btn--primary" disabled={busy || decided === 0} onClick={() => onAdopt(choice)}>Adopt as new baseline</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function ChangeRow({ c, conflict, choice, onChoice }: { c: SyncChange; conflict?: boolean; choice: Choice; onChoice: (c: Choice) => void }) {
  const l = label(c);
  const what = `${l.item}${l.field ? ` · ${l.field}` : ""}`;
  return (
    <tr>
      {!conflict && <td><input type="checkbox" aria-label={`Adopt ${what}`} checked={choice === "kstack"} onChange={(e) => onChoice(e.target.checked ? "kstack" : "later")} /></td>}
      <td>{c.module}</td>
      <td className="kss__mono" title={c.key}>{what}{c.change !== "changed" && <span className="kss__tag"> {c.change}</span>}</td>
      <td className="kss__mono kss__was">{show(c.before)}</td>
      <td className="kss__mono kss__now">{show(c.after)}</td>
      {conflict ? (
        <>
          <td className="kss__mono kss__studio">{show(c.studio)}</td>
          <td>
            <div role="radiogroup" aria-label={`Keep for ${what}`} className="kss__pick">
              <label><input type="radio" name={`k-${c.key}`} checked={choice === "kstack"} onChange={() => onChoice("kstack")} /> K-Stack</label>
              <label><input type="radio" name={`k-${c.key}`} checked={choice === "studio"} onChange={() => onChoice("studio")} /> Studio</label>
            </div>
          </td>
        </>
      ) : (
        <td>{c.fixes.length ? <span className="kss__fix" title={c.fixes.join("\n")}>{c.fixes.length} error{c.fixes.length === 1 ? "" : "s"}</span>
          : c.overwritten ? <span className="kss__tag is-open">push would overwrite</span> : ""}</td>
      )}
    </tr>
  );
}

/** Before a push: K-Stack has edits the studio has not seen. */
export function PrePushDialog({ result, onKeep, onReview, onStudio, onCancel }: {
  result: SyncResult; onKeep: () => void; onReview: () => void; onStudio: () => void; onCancel: () => void;
}) {
  const list = useMemo(() => undecided(result), [result]);
  const conflicts = list.filter((c) => c.conflict).length;
  const [pick, setPick] = useState<"keep" | "review" | "studio">("keep");
  return createPortal(
    <div className="fned__veil" role="presentation">
      <div className="fned fned--small" role="dialog" aria-modal="true" aria-label="Sync check before push">
        <header><h2>K-Stack has {list.length} edit{list.length === 1 ? "" : "s"} the studio has not seen</h2></header>
        <div className="fned__body fned__review">
          <p>The studio synced first, as set in Sync settings. Pushing now would set the studio's values over these edits.</p>
          <ul className="kss__pre">
            {list.slice(0, 8).map((c) => {
              const l = label(c);
              return <li key={c.key} className={c.conflict ? "is-conflict" : ""}><span><strong>{c.module}</strong> <code>{l.item}{l.field ? ` · ${l.field}` : ""} → {show(c.after)}</code></span>
                <span>{c.conflict ? "Conflicts with studio" : "No conflict"}</span></li>;
            })}
            {list.length > 8 && <li><span>and {list.length - 8} more</span></li>}
          </ul>
          <fieldset className="kss__settings">
            <legend>How do you want to push?</legend>
            <label className="wiz__check"><input type="radio" name="kss-pre" checked={pick === "keep"} onChange={() => setPick("keep")} />
              <span>Keep K-Stack edits, then push{conflicts ? <span className="wiz__hint"> · adopts the {list.length - conflicts} safe edit(s); the push waits until you decide the {conflicts} conflict(s)</span> : ""}</span></label>
            <label className="wiz__check"><input type="radio" name="kss-pre" checked={pick === "review"} onChange={() => setPick("review")} />
              <span>Review the edits first</span></label>
            <label className="wiz__check"><input type="radio" name="kss-pre" checked={pick === "studio"} onChange={() => setPick("studio")} />
              <span>Push the studio's version anyway <span className="wiz__error">· sets the studio's values over these {list.length} K-Stack edit(s)</span></span></label>
          </fieldset>
        </div>
        <footer>
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn--primary" onClick={() => (pick === "keep" ? onKeep() : pick === "review" ? onReview() : onStudio())}>Continue</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
