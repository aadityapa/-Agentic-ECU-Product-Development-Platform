// Test case review and approval per baseline, shown in Test specification (KARNEX, 2026-12-08): each test case goes
// Draft -> Reviewed (reviewer, comment) -> Approved (password again, or the name with sign-in off; with sign-in on the
// approver is not the reviewer), and can be sent back to Draft with a reason. The bar also shows V&V's test coverage
// and the requirements still pending a test specification, with Generate. Server: app/api/test_suites.py
// (test-catalogue) and app/api/spec_analysis.py (coverage, generate).

import { useCallback, useEffect, useState } from "react";
import { authClient } from "../../api/authClient";
import { specAnalysisClient, type SpecView } from "../../api/specAnalysisClient";
import { testSuitesClient, type Catalogue, type TestState, type TestText } from "../../api/testSuitesClient";

export const STATE_TEXT: Record<TestState, string> = {
  draft: "Draft", changed: "Changed since review", reviewed: "Reviewed", approved: "Approved", retired: "Retired",
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type Approval = ReturnType<typeof useTestApproval>;

export function useTestApproval(projectId?: string) {
  const [cat, setCat] = useState<Catalogue | null>(null);
  const [spec, setSpec] = useState<SpecView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** the approval form: undefined closed, null every reviewed test case, else these ids */
  const [approving, setApproving] = useState<string[] | null | undefined>(undefined);
  /** the test case whose steps are being edited */
  const [editing, setEditing] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      const [c, s] = await Promise.all([testSuitesClient.catalogue(projectId), specAnalysisClient.get(projectId, "vv").catch(() => null)]);
      setCat(c); setSpec(s);
    } catch (e) {
      setError(`Test review and approval could not be read: ${msg(e)}`);
    }
  }, [projectId]);
  useEffect(() => { void reload(); }, [reload]);

  const act = async (fn: () => Promise<Catalogue | void>, after?: () => void) => {
    setBusy(true); setError("");
    try {
      const c = await fn();
      if (c) setCat(c);
      after?.();
      if (projectId) specAnalysisClient.get(projectId, "vv").then(setSpec).catch(() => undefined);
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };
  const row = (id: string) => cat?.tests.find((x) => x.id === id);
  return { projectId, cat, spec, busy, error, approving, setApproving, editing, setEditing, act, reload, row };
}

function ApproveForm({ a }: { a: Approval }) {
  const [signIn, setSignIn] = useState<{ enabled: boolean; name: string } | null>(null);
  const [secret, setSecret] = useState("");
  useEffect(() => {
    let alive = true;
    authClient.status().then((s) => { if (alive) setSignIn({ enabled: !!s.enabled, name: s.user?.name || s.user?.username || "" }); })
      .catch(() => { if (alive) setSignIn({ enabled: false, name: "" }); });
    return () => { alive = false; };
  }, []);
  if (a.approving === undefined || !a.cat || !a.projectId) return null;
  const ids = a.approving;
  const n = ids ? ids.length : a.cat.summary.reviewed;
  const go = () => a.act(() => testSuitesClient.approveTests(a.projectId!, a.cat!.baselineId, ids,
    signIn?.enabled ? { password: secret } : { name: secret }), () => a.setApproving(undefined));
  return (
    <div className="tsv__approve" role="group" aria-label="Approve test cases">
      <span>Approve {ids && ids.length === 1 ? ids[0] : `${n} reviewed test cases`} for {a.cat.baselineLabel}.
        {signIn?.enabled ? " With sign-in on, the reviewer of a test case does not approve it." : ""}</span>
      {signIn && (signIn.enabled
        ? <input type="password" aria-label="Password" placeholder={`Password (${signIn.name || "signed-in user"})`} autoComplete="current-password"
            value={secret} onChange={(e) => setSecret(e.target.value)} />
        : <input aria-label="Your name" placeholder="Your name (sign-in is off)" maxLength={80} value={secret} onChange={(e) => setSecret(e.target.value)} />)}
      <button type="button" className="btn btn--primary btn--sm" disabled={a.busy || !secret.trim()} onClick={() => void go()}>Approve</button>
      <button type="button" className="btn btn--sm" onClick={() => a.setApproving(undefined)}>Cancel</button>
    </div>
  );
}

/** Above the specification: counts, coverage, bulk review / approval, and the requirements pending a test specification. */
export function TestApprovalBar({ a }: { a: Approval }) {
  const [showPending, setShowPending] = useState(false);
  const c = a.cat;
  if (!c) return a.error ? <p className="tsv__note" role="alert">{a.error}</p> : null;
  if (!c.baselineId) return <div className="tsv__approval" data-testid="test-approval"><span>{c.reason}</span></div>;
  const m = c.summary;
  const sm = a.spec?.summary;
  const pending = (a.spec?.features ?? []).flatMap((f) => f.requirements.filter((r) => r.coverage && !["covered", "na", ""].includes(r.coverage))
    .map((r) => ({ f, r })));
  const drafts = m.draft + m.changed;
  return (
    <div className="tsv__approval" data-testid="test-approval">
      <div className="tsv__approval-row">
        <span>
          Test cases for <b>{c.baselineLabel}</b>: {m.draft} draft · {m.reviewed} reviewed · <b>{m.approved} approved</b>
          {m.changed > 0 && <> · <b className="tsv__warn">{m.changed} changed since review</b></>}
          {m.retired > 0 && <> · {m.retired} retired</>}
          {" "}· only approved test cases go into a test suite (Software validation).
        </span>
        <span className="tsv__approval-btns">
          <button type="button" className="btn btn--sm" disabled={a.busy || !drafts}
            onClick={() => void a.act(() => testSuitesClient.reviewTests(a.projectId!, c.baselineId, null, ""))}>Mark all drafts reviewed ({drafts})</button>
          <button type="button" className="btn btn--primary btn--sm" disabled={a.busy || !m.reviewed}
            onClick={() => a.setApproving(null)}>Approve all reviewed ({m.reviewed})</button>
        </span>
      </div>
      {sm && (
        <div className="tsv__approval-row" aria-label="Test coverage">
          <span>Test coverage <b>{sm.covered ?? 0} / {sm.testable ?? 0}</b> accepted requirements ({sm.coverage ?? 0} %) ·{" "}
            <b>{sm.pending ?? 0}</b> pending test specification</span>
          {pending.length > 0 && (
            <button type="button" className="btn btn--sm" aria-expanded={showPending} onClick={() => setShowPending(!showPending)}>
              {showPending ? "Hide" : "Show"} pending requirements ({pending.length})</button>
          )}
        </div>
      )}
      {a.approving === null && <ApproveForm a={a} />}
      {a.error && <p className="tsv__note" role="alert">{a.error}</p>}
      {showPending && pending.length > 0 && (
        <ul className="tsv__pending" aria-label="Pending test specification">
          {pending.map(({ f, r }) => (
            <li key={r.key}>
              <span className="mono">{r.id}</span> <span className="tsv__meta">{f.name}</span>
              <span className="tsv__pt">{r.text}</span>
              <span className="tsv__meta">{r.coverage === "no_tests" ? "No test case yet" : r.coverage === "in_review" ? "Test cases reviewed, not approved" : `Test cases in draft: ${Object.keys(r.testStates ?? {}).join(", ")}`}</span>
              {r.coverage === "no_tests" && (
                <button type="button" className="btn btn--sm btn--primary" disabled={a.busy}
                  onClick={() => void a.act(async () => { await specAnalysisClient.generate(a.projectId!, "vv", [r.key]); return testSuitesClient.catalogue(a.projectId!); })}>
                  Generate test cases</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** On one test sheet: its state and the review / approval actions. */
export function TestApprovalControls({ a, id }: { a: Approval; id: string }) {
  const [note, setNote] = useState("");
  const r = a.row(id);
  if (!a.cat?.baselineId || !r) return null;
  const pid = a.projectId!, bid = a.cat.baselineId;
  const who = r.status === "approved" ? `${r.approvedBy}${r.carriedFrom ? ` · carried from ${r.carriedFrom}` : ""}`
    : r.status === "reviewed" ? r.reviewedBy : "";
  return (
    <div className="tsv__appr">
      <span className={`tsv__ap tsv__ap--${r.status}`}>{STATE_TEXT[r.status]}{who ? ` · ${who}` : ""}</span>
      {r.reviewComment && r.status !== "draft" && <span className="tsv__meta">Review: {r.reviewComment}</span>}
      {r.status === "draft" && r.returnComment && <span className="tsv__meta">Sent back by {r.returnedBy}: {r.returnComment}</span>}
      {r.status === "retired" && <span className="tsv__meta">{r.retiredReason}</span>}
      {r.status !== "retired" && (
        <input className="tsv__comment" aria-label={`Comment on ${id}`} maxLength={1000} value={note}
          placeholder={r.status === "draft" || r.status === "changed" ? "Review comment (optional)" : "Reason to send back"}
          onChange={(e) => setNote(e.target.value)} />
      )}
      {r.status !== "retired" && a.editing !== id && (
        <button type="button" className="btn btn--sm" disabled={a.busy} onClick={() => a.setEditing(id)}>Edit steps</button>
      )}
      {(r.status === "draft" || r.status === "changed") && (
        <button type="button" className="btn btn--primary btn--sm" disabled={a.busy}
          onClick={() => void a.act(() => testSuitesClient.reviewTests(pid, bid, [id], note), () => setNote(""))}>Mark reviewed</button>
      )}
      {r.status === "reviewed" && (
        <button type="button" className="btn btn--primary btn--sm" disabled={a.busy} onClick={() => a.setApproving([id])}>Approve</button>
      )}
      {(r.status === "reviewed" || r.status === "approved") && (
        <button type="button" className="btn btn--sm" disabled={a.busy || !note.trim()} title={!note.trim() ? "Write the reason first" : undefined}
          onClick={() => void a.act(() => testSuitesClient.sendBack(pid, bid, [id], note), () => setNote(""))}>Send back to draft</button>
      )}
      {Array.isArray(a.approving) && a.approving.length === 1 && a.approving[0] === id && <ApproveForm a={a} />}
    </div>
  );
}

const SECTIONS: { key: keyof Omit<TestText, "title">; label: string; numbered?: boolean }[] = [
  { key: "pre", label: "Preconditions" }, { key: "steps", label: "Test actions", numbered: true },
  { key: "expected", label: "Expected results" }, { key: "pass", label: "Pass criteria" },
];

function LinesEditor({ label, lines, onChange }: { label: string; lines: string[]; onChange: (v: string[]) => void }) {
  const set = (i: number, v: string) => onChange(lines.map((x, k) => (k === i ? v : x)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= lines.length) return;
    const n = [...lines];
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  return (
    <fieldset className="tsv__lines" aria-label={label}>
      <legend>{label}</legend>
      {lines.map((x, i) => (
        <div key={i} className="tsv__line">
          <span className="tsv__meta">{i + 1}.</span>
          <input aria-label={`${label} line ${i + 1}`} value={x} maxLength={1000} onChange={(e) => set(i, e.target.value)} />
          <button type="button" className="btn btn--sm" aria-label={`Move ${label} line ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
          <button type="button" className="btn btn--sm" aria-label={`Move ${label} line ${i + 1} down`} disabled={i === lines.length - 1} onClick={() => move(i, 1)}>↓</button>
          <button type="button" className="btn btn--sm" aria-label={`Delete ${label} line ${i + 1}`} onClick={() => onChange(lines.filter((_, k) => k !== i))}>×</button>
        </div>
      ))}
      <button type="button" className="btn btn--sm" onClick={() => onChange([...lines, ""])}>+ Add line</button>
    </fieldset>
  );
}

function TextView({ t }: { t: TestText }) {
  return (
    <>
      {SECTIONS.map((s) => (t[s.key].length > 0 ? (
        <section key={s.key}>
          <h4>{s.label}</h4>
          {s.numbered ? <ol className="tsv__edited">{t[s.key].map((x, i) => <li key={i}>{x}</li>)}</ol>
            : <ul className="tsv__edited">{t[s.key].map((x, i) => <li key={i}>{x}</li>)}</ul>}
        </section>
      ) : null))}
    </>
  );
}

/** Replaces the generated steps on the sheet while the test is edited (the editor) or once it has an edit. */
export function TestStepsOverride({ a, id }: { a: Approval; id: string }) {
  const r = a.row(id);
  const [draft, setDraft] = useState<TestText | null>(null);
  const [history, setHistory] = useState(false);
  useEffect(() => {
    if (a.editing === id && r) setDraft({ title: r.title, pre: [...r.pre], steps: [...r.steps], expected: [...r.expected], pass: [...r.pass] });
    if (a.editing !== id) setDraft(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.editing, id]);
  if (!r || !a.cat?.baselineId || !a.projectId) return null;
  const pid = a.projectId, bid = a.cat.baselineId;
  if (a.editing === id && draft) {
    const save = () => a.act(() => testSuitesClient.editTest(pid, bid, id, {
      ...draft, pre: draft.pre.filter((x) => x.trim()), steps: draft.steps.filter((x) => x.trim()),
      expected: draft.expected.filter((x) => x.trim()), pass: draft.pass.filter((x) => x.trim()),
    }), () => a.setEditing(null));
    return (
      <section className="tsv__editor" aria-label={`Edit ${id}`}>
        <p className="tsv__meta">Editing {id} for {a.cat.baselineLabel}. Saving keeps your version for this baseline and the next ones;
          {r.status === "approved" || r.status === "reviewed" ? " it goes back to review and approval." : " it is then reviewed and approved as usual."}</p>
        <label className="tsv__lines">Title
          <input aria-label="Test title" value={draft.title} maxLength={300} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </label>
        {SECTIONS.map((s) => (
          <LinesEditor key={s.key} label={s.label} lines={draft[s.key]} onChange={(v) => setDraft({ ...draft, [s.key]: v })} />
        ))}
        <div className="tsv__approval-btns">
          <button type="button" className="btn btn--primary btn--sm" disabled={a.busy || !draft.title.trim()
            || !draft.steps.some((x) => x.trim()) || !draft.expected.some((x) => x.trim())} onClick={() => void save()}>Save test case</button>
          <button type="button" className="btn btn--sm" onClick={() => a.setEditing(null)}>Cancel</button>
        </div>
      </section>
    );
  }
  if (!r.edited) return null;
  return (
    <div className="tsv__editedbox">
      <p className="tsv__meta">
        <span className="tsv__ap tsv__ap--reviewed">Edited</span> by {r.editedBy || "—"} {r.editedAt ? `at ${r.editedAt.slice(0, 16).replace("T", " ")}` : ""}
        {r.editCarriedFrom ? ` · carried from ${r.editCarriedFrom}` : ""} · the scripts run it as a tester's procedure.
      </p>
      {r.generatedChanged && r.generated && (
        <div className="tsv__conflict" role="alert" aria-label="Generated test changed">
          <b>The generated test changed in {a.cat.baselineLabel} since your edit.</b>
          <div className="tsv__side">
            <div><h4>Your edit</h4><TextView t={r} /></div>
            <div><h4>Generated now</h4><TextView t={r.generated} /></div>
          </div>
          <div className="tsv__approval-btns">
            <button type="button" className="btn btn--sm btn--primary" disabled={a.busy}
              onClick={() => void a.act(() => testSuitesClient.keepEdit(pid, bid, id))}>Keep my edit</button>
            <button type="button" className="btn btn--sm" disabled={a.busy}
              onClick={() => void a.act(() => testSuitesClient.revertTest(pid, bid, id))}>Take generated</button>
            <button type="button" className="btn btn--sm" disabled={a.busy} onClick={() => a.setEditing(id)}>Merge by hand</button>
          </div>
        </div>
      )}
      <TextView t={r} />
      <div className="tsv__approval-btns">
        <button type="button" className="btn btn--sm" disabled={a.busy}
          onClick={() => void a.act(() => testSuitesClient.revertTest(pid, bid, id))}>Back to generated</button>
        {(r.editHistory?.length ?? 0) > 0 && (
          <button type="button" className="btn btn--sm" aria-expanded={history} onClick={() => setHistory(!history)}>
            {history ? "Hide" : "Show"} earlier versions ({r.editHistory!.length})</button>
        )}
      </div>
      {history && (
        <ol className="tsv__history" aria-label={`Earlier versions of ${id}`}>
          {r.editHistory!.map((h, i) => (
            <li key={i}>
              <p className="tsv__meta">{h.edited ? `Edit by ${h.by || "—"}` : "Generated"} · replaced {h.replacedAt.slice(0, 16).replace("T", " ")}{h.replacedBy ? ` by ${h.replacedBy}` : ""}</p>
              <TextView t={h} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
