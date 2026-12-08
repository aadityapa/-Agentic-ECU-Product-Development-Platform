// Software validation (V&V, KARNEX 2026-12-08): test suites made for a System Engineering baseline and a released
// software built from it (chosen in either order), from every test case approved for that baseline in Test
// specification. A suite is approved for execution (password again, or the name with sign-in off), then each test
// case gets its verdict, evidence and attachments. Server: app/api/test_suites.py.

import { useEffect, useMemo, useState } from "react";
import { authClient } from "../../api/authClient";
import {
  SUITE_STATUS_TEXT, VERDICT_TEXT, testSuitesClient,
  type SuiteCase, type SuitesView, type TestSuite, type Verdict,
} from "../../api/testSuitesClient";
import type { Project } from "../../types/project";
import "./softwareValidation.css";

const VERDICTS: Verdict[] = ["pass", "fail", "blocked", "not_run"];
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const day = (at: string) => (at || "").slice(0, 16).replace("T", " ");

function Counts({ s }: { s: TestSuite }) {
  const m = s.summary;
  return (
    <div className="sv-counts" aria-label="Execution progress">
      <span><b>{m.executed} / {m.total}</b> executed</span>
      <span className="is-pass">{m.pass} pass</span>
      <span className="is-fail">{m.fail} fail</span>
      <span className="is-blocked">{m.blocked} blocked</span>
      <span>{m.not_run} not run</span>
      <span className="sv-bar" aria-hidden><i style={{ width: `${m.total ? Math.round((m.executed / m.total) * 100) : 0}%` }} /></span>
    </div>
  );
}

function NewSuite({ projectId, view, onMade, onCancel }: {
  projectId: string; view: SuitesView; onMade: (s: TestSuite) => void; onCancel: () => void;
}) {
  const [baselineId, setBaselineId] = useState("");
  const [releaseId, setReleaseId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const b = view.baselines.find((x) => x.id === baselineId);
  const releases = baselineId ? view.releases.filter((r) => r.baselineId === baselineId) : view.releases;

  const pickBaseline = (id: string) => {
    setBaselineId(id); setError("");
    const r = view.releases.find((x) => x.id === releaseId);
    if (r && id && r.baselineId !== id) setReleaseId("");
  };
  const pickRelease = (id: string) => {
    setReleaseId(id); setError("");
    const r = view.releases.find((x) => x.id === id);
    if (r?.baselineId) setBaselineId(r.baselineId);
  };
  const create = async () => {
    setBusy(true); setError("");
    try {
      onMade(await testSuitesClient.create(projectId, { name, baselineId, releaseId }));
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sv-card sv-new" aria-label="New test suite">
      <div className="sv-card__head"><h3>New test suite</h3></div>
      <p className="sv-dim">Choose the baseline and the released software built from it, in either order. The suite takes every test case approved for that baseline in Test specification.</p>
      <div className="sv-grid">
        <label className="sv-field">Baseline
          <select aria-label="Baseline" value={baselineId} onChange={(e) => pickBaseline(e.target.value)}>
            <option value="">Choose an approved baseline…</option>
            {view.baselines.map((x) => (
              <option key={x.id} value={x.id}>{x.label}{x.milestone ? ` · ${x.milestone}` : ""} · {x.approvedTests} approved test cases</option>
            ))}
          </select>
        </label>
        <label className="sv-field">Released software
          <select aria-label="Released software" value={releaseId} onChange={(e) => pickRelease(e.target.value)}>
            <option value="">{releases.length ? "Choose a release…" : baselineId ? "No release was built from this baseline" : "No release yet"}</option>
            {releases.map((r) => (
              <option key={r.id} value={r.id} disabled={!r.baselineId}>
                {r.version} ({r.id}) · {r.baselineId ? r.baselineLabel : "built without a baseline"}
              </option>
            ))}
          </select>
        </label>
        <label className="sv-field sv-field--wide">Name (optional)
          <input aria-label="Suite name" value={name} maxLength={120} placeholder="e.g. B-sample release acceptance" onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      {b && <p className="sv-dim">{b.approvedTests ? `${b.approvedTests} test cases approved for ${b.label} go into the suite.` : `No test case is approved for ${b.label} yet: approve them in Test specification.`}</p>}
      {error && <p className="sv-error" role="alert">{error}</p>}
      <div className="sv-actions">
        <button type="button" className="btn btn--primary" disabled={busy || !baselineId || !releaseId} onClick={() => void create()}>Create test suite</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}

function ApproveForm({ projectId, suite, onDone, onCancel }: {
  projectId: string; suite: TestSuite; onDone: (s: TestSuite) => void; onCancel: () => void;
}) {
  const [signIn, setSignIn] = useState<{ enabled: boolean; name: string } | null>(null);
  const [secret, setSecret] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    authClient.status().then((s) => { if (alive) setSignIn({ enabled: !!s.enabled, name: s.user?.name || s.user?.username || "" }); })
      .catch(() => { if (alive) setSignIn({ enabled: false, name: "" }); });
    return () => { alive = false; };
  }, []);
  const go = async () => {
    setBusy(true); setError("");
    try {
      onDone(await testSuitesClient.approve(projectId, suite.id,
        { password: signIn?.enabled ? secret : "", name: signIn?.enabled ? "" : secret, comment }));
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sv-approve" role="group" aria-label="Approve for execution">
      <p className="sv-dim">Approving freezes the suite's {suite.cases.length} test cases. Verdicts can be recorded once it is approved.</p>
      {signIn && (signIn.enabled ? (
        <label className="sv-field">Your password ({signIn.name || "signed-in user"})
          <input type="password" aria-label="Password" autoComplete="current-password" value={secret} onChange={(e) => setSecret(e.target.value)} />
        </label>
      ) : (
        <label className="sv-field">Your name (sign-in is off)
          <input aria-label="Your name" value={secret} maxLength={80} onChange={(e) => setSecret(e.target.value)} />
        </label>
      ))}
      <label className="sv-field">Comment (optional)
        <input aria-label="Approval comment" value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} />
      </label>
      {error && <p className="sv-error" role="alert">{error}</p>}
      <div className="sv-actions">
        <button type="button" className="btn btn--primary" disabled={busy || !secret.trim()} onClick={() => void go()}>Approve for execution</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function CaseRow({ projectId, suite, c, onChange }: {
  projectId: string; suite: TestSuite; c: SuiteCase; onChange: (s: TestSuite) => void;
}) {
  const [open, setOpen] = useState(false);
  const [evidence, setEvidence] = useState(c.evidence);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setEvidence(c.evidence), [c.evidence]);
  const locked = suite.status === "draft";
  const run = async (fn: () => Promise<TestSuite>) => {
    setBusy(true); setError("");
    try { onChange(await fn()); } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  };
  return (
    <li className={`sv-case is-${c.verdict}`} aria-label={c.id}>
      <div className="sv-case__row">
        <button type="button" className="sv-case__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="mono">{c.id}</span>
          <span className="sv-case__title">{c.title}</span>
          <span className="sv-dim">{c.feature} · {c.type}{c.manual ? " · needs a tester" : ""}</span>
        </button>
        <select aria-label={`Verdict of ${c.id}`} value={c.verdict} disabled={locked || busy}
          title={locked ? "Approve the suite for execution first" : undefined}
          onChange={(e) => void run(() => testSuitesClient.record(projectId, suite.id, c.id, { verdict: e.target.value as Verdict }))}>
          {VERDICTS.map((v) => <option key={v} value={v}>{VERDICT_TEXT[v]}</option>)}
        </select>
      </div>
      {open && (
        <div className="sv-case__body">
          {c.requirement && <p><b>Requirement</b> {c.requirement}</p>}
          {c.pre.length > 0 && <div><b>Preconditions</b><ul>{c.pre.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          {c.steps.length > 0 && <div><b>Test actions</b><ol>{c.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></div>}
          {c.expected.length > 0 && <div><b>Expected results</b><ul>{c.expected.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          <label className="sv-field">Evidence (observed values, log or trace reference)
            <textarea aria-label={`Evidence of ${c.id}`} rows={3} value={evidence} disabled={locked} maxLength={4000}
              onChange={(e) => setEvidence(e.target.value)} />
          </label>
          <div className="sv-actions">
            <button type="button" className="btn btn--sm" disabled={locked || busy || evidence === c.evidence}
              onClick={() => void run(() => testSuitesClient.record(projectId, suite.id, c.id, { evidence }))}>Save evidence</button>
            <label className={`btn btn--sm sv-upload${locked ? " is-off" : ""}`}>Add attachment
              <input type="file" multiple aria-label={`Attach files to ${c.id}`} disabled={locked || busy}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  if (files.length) void run(() => testSuitesClient.attach(projectId, suite.id, c.id, files));
                }} />
            </label>
          </div>
          {c.attachments.length > 0 && (
            <ul className="sv-files" aria-label={`Attachments of ${c.id}`}>
              {c.attachments.map((a) => (
                <li key={a.name}>
                  <a href={testSuitesClient.attachmentUrl(projectId, suite.id, c.id, a.name)} download>{a.name}</a>
                  <span className="sv-dim"> {Math.max(1, Math.round(a.size / 1024))} KB · {a.by || "—"} · {day(a.at)}</span>
                  {!locked && <button type="button" className="btn btn--sm" disabled={busy}
                    onClick={() => void run(() => testSuitesClient.removeAttachment(projectId, suite.id, c.id, a.name))}>Remove</button>}
                </li>
              ))}
            </ul>
          )}
          {c.at && <p className="sv-dim">Last recorded by {c.by || "—"} at {day(c.at)}</p>}
        </div>
      )}
      {error && <p className="sv-error" role="alert">{error}</p>}
    </li>
  );
}

function SuiteDetail({ projectId, suite, onChange, onDeleted }: {
  projectId: string; suite: TestSuite; onChange: (s: TestSuite) => void; onDeleted: (v: SuitesView) => void;
}) {
  const [approving, setApproving] = useState(false);
  const [filter, setFilter] = useState<Verdict | "all">("all");
  const [feature, setFeature] = useState("");
  const [error, setError] = useState("");
  const act = async (fn: () => Promise<void>) => { setError(""); try { await fn(); } catch (e) { setError(msg(e)); } };
  const groups = byFeature(suite.cases);
  const match = (c: SuiteCase) => (filter === "all" || c.verdict === filter);
  const cases = suite.cases.filter((c) => match(c) && (!feature || (c.featureCode || c.feature || "—") === feature));
  return (
    <section className="sv-card" aria-label={`Test suite ${suite.id}`}>
      <div className="sv-card__head">
        <div>
          <div className="sv-dim mono">{suite.id}</div>
          <h3>{suite.name}</h3>
          <div className="sv-dim">
            Release <b>{suite.version}</b> ({suite.releaseId}) · {suite.milestone ? `${suite.milestone} · ` : ""}{suite.baselineLabel}
            {suite.binary && <> · <span className="mono" title={suite.binary.sha256}>{suite.binary.name} · sha256 {suite.binary.sha256.slice(0, 12)}…</span></>}
          </div>
          <div className="sv-dim">Created by {suite.createdBy || "—"} at {day(suite.createdAt)}
            {suite.approval && <> · approved for execution by {suite.approval.by} at {day(suite.approval.at)} ({suite.approval.method})</>}
            {suite.completedAt && <> · completed {day(suite.completedAt)}</>}
          </div>
        </div>
        <span className={`sv-pill is-${suite.status}`}>{SUITE_STATUS_TEXT[suite.status]}</span>
      </div>
      <Counts s={suite} />
      <div className="sv-actions">
        {suite.status === "draft" && !approving && <>
          <button type="button" className="btn btn--primary" onClick={() => setApproving(true)}>Approve for execution</button>
          <button type="button" className="btn" onClick={() => void act(async () => onDeleted(await testSuitesClient.remove(projectId, suite.id)))}>Delete draft</button>
        </>}
        {suite.status !== "draft" && suite.status !== "completed" &&
          <button type="button" className="btn" onClick={() => void act(async () => onChange(await testSuitesClient.complete(projectId, suite.id)))}>Mark complete</button>}
        {suite.status === "completed" && suite.manualComplete &&
          <button type="button" className="btn" onClick={() => void act(async () => onChange(await testSuitesClient.reopen(projectId, suite.id)))}>Reopen</button>}
      </div>
      {approving && <ApproveForm projectId={projectId} suite={suite} onDone={(s) => { setApproving(false); onChange(s); }} onCancel={() => setApproving(false)} />}
      {error && <p className="sv-error" role="alert">{error}</p>}
      {suite.status === "draft" && <p className="sv-dim">Draft: approve the suite for execution to record verdicts, evidence and attachments.</p>}
      <div className="sv-filter" role="group" aria-label="Show">
        {(["all", ...VERDICTS] as const).map((v) => (
          <button key={v} type="button" aria-pressed={filter === v} className={filter === v ? "is-on" : ""} onClick={() => setFilter(v)}>
            {v === "all" ? `All ${suite.cases.length}` : `${VERDICT_TEXT[v]} ${suite.summary[v]}`}
          </button>
        ))}
        <select aria-label="Feature" value={feature} onChange={(e) => setFeature(e.target.value)}>
          <option value="">All features ({groups.length})</option>
          {groups.map((g) => <option key={g.code} value={g.code}>{g.name} ({g.code})</option>)}
        </select>
      </div>
      {cases.length === 0 && <p className="sv-dim">No test case with this verdict.</p>}
      {groups.filter((g) => !feature || g.code === feature).map((g) => {
        const shown = g.cases.filter(match);
        if (!shown.length) return null;
        return <FeatureGroup key={g.code} projectId={projectId} suite={suite} group={g} shown={shown} onChange={onChange} />;
      })}
    </section>
  );
}

interface Group { code: string; name: string; cases: SuiteCase[] }

/** The suite's test cases per feature, in the order the features first appear. */
export function byFeature(cases: SuiteCase[]): Group[] {
  const out: Group[] = [];
  for (const c of cases) {
    const code = c.featureCode || c.feature || "—";
    let g = out.find((x) => x.code === code);
    if (!g) out.push(g = { code, name: c.feature || code, cases: [] });
    g.cases.push(c);
  }
  return out;
}

function FeatureGroup({ projectId, suite, group, shown, onChange }: {
  projectId: string; suite: TestSuite; group: Group; shown: SuiteCase[]; onChange: (s: TestSuite) => void;
}) {
  const [open, setOpen] = useState(true);
  const n = (v: Verdict) => group.cases.filter((c) => c.verdict === v).length;
  const executed = n("pass") + n("fail") + n("blocked");
  const label = `${group.name} (${group.code})`;
  return (
    <section className="sv-feature" aria-label={`Feature ${label}`}>
      <button type="button" className="sv-feature__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="sv-feature__caret" aria-hidden>{open ? "▾" : "▸"}</span>
        <b>{group.name}</b><span className="mono sv-dim">{group.code}</span>
        <span className="sv-feature__counts">
          {group.cases.length} test cases · {executed} / {group.cases.length} executed ·{" "}
          <span className="is-pass">{n("pass")} pass</span> · <span className="is-fail">{n("fail")} fail</span> ·{" "}
          <span className="is-blocked">{n("blocked")} blocked</span>
        </span>
      </button>
      {open && (
        <ul className="sv-cases" aria-label={`Test cases of ${group.name}`}>
          {shown.map((c) => <CaseRow key={c.id} projectId={projectId} suite={suite} c={c} onChange={onChange} />)}
        </ul>
      )}
    </section>
  );
}

export function SoftwareValidationArea({ project }: { project: Project }) {
  const [view, setView] = useState<SuitesView | null>(null);
  const [error, setError] = useState("");
  const [making, setMaking] = useState(false);
  const [pick, setPick] = useState("");

  useEffect(() => {
    let live = true;
    testSuitesClient.list(project.id).then((v) => { if (live) setView(v); }).catch((e) => { if (live) setError(msg(e)); });
    return () => { live = false; };
  }, [project.id]);

  const put = (s: TestSuite) => setView((v) => (v ? { ...v, suites: v.suites.some((x) => x.id === s.id) ? v.suites.map((x) => (x.id === s.id ? s : x)) : [s, ...v.suites] } : v));
  const cur = useMemo(() => view?.suites.find((s) => s.id === pick) ?? view?.suites[0] ?? null, [view, pick]);

  if (error) return <p className="sv-error" role="alert">The test suites could not be read: {error}</p>;
  if (!view) return <p className="sv-dim">Reading the test suites…</p>;

  return (
    <div className="sv">
      <section className="sv-card">
        <div className="sv-card__head">
          <div>
            <h3>Test suites</h3>
            <p className="sv-dim">A suite runs the approved test cases of a baseline on a released software built from it.</p>
          </div>
          {!making && <button type="button" className="btn btn--primary" onClick={() => setMaking(true)}>New test suite</button>}
        </div>
        {view.baselines.length === 0 && <p className="sv-dim">No approved System Engineering baseline yet: a suite needs one (System Engineering → Baseline).</p>}
        {view.baselines.length > 0 && view.releases.length === 0 && <p className="sv-dim">No software release yet: make one in Software Design → Release software.</p>}
        {view.suites.length === 0 ? <p className="sv-dim">No test suite yet.</p> : (
          <table className="sv-table" aria-label="Test suites">
            <thead><tr><th>Suite</th><th>Release</th><th>Baseline</th><th>Status</th><th>Executed</th><th>Pass / fail / blocked</th></tr></thead>
            <tbody>
              {view.suites.map((s) => (
                <tr key={s.id} className={cur?.id === s.id ? "is-on" : ""} onClick={() => setPick(s.id)}>
                  <td><button type="button" className="sv-link" onClick={() => setPick(s.id)}>{s.id}</button> {s.name}</td>
                  <td>{s.version}</td><td>{s.baselineLabel}</td>
                  <td><span className={`sv-pill is-${s.status}`}>{SUITE_STATUS_TEXT[s.status]}</span></td>
                  <td>{s.summary.executed} / {s.summary.total}</td>
                  <td>{s.summary.pass} / {s.summary.fail} / {s.summary.blocked}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {making && <NewSuite projectId={project.id} view={view} onCancel={() => setMaking(false)}
        onMade={(s) => { setMaking(false); put(s); setPick(s.id); void testSuitesClient.list(project.id).then(setView).catch(() => undefined); }} />}
      {cur && <SuiteDetail key={cur.id} projectId={project.id} suite={cur} onChange={put}
        onDeleted={(v) => { setView(v); setPick(""); }} />}
    </div>
  );
}
