import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  saveBlob, testSpecClient,
  type DownloadKind, type FeatureSpec, type SpecSource, type SpecTest, type TestSpecification, type TestStep,
} from "../../api/testSpecClient";
import { STATE_TEXT, TestApprovalBar, TestApprovalControls, TestStepsOverride, useTestApproval } from "../SoftwareValidation/TestApproval";
import "./testSpec.css";

type Fw = "py" | "capl";
const TYPES = ["All", "Functional", "Network", "Hardware"] as const;

/** How a value reads on the sheet: `2 (Closed)`, `13.5 V`. */
function valueText(f: FeatureSpec, s: string | undefined, v: number | string): string {
  const sig = s ? f.signals[s] : undefined;
  const e = sig?.enum?.[String(v)];
  if (e !== undefined) return `${v} (${e})`;
  return sig?.unit ? `${v} ${sig.unit}` : String(v);
}

/** [action, signal, message or pin, value] of one step. */
export function stepCells(f: FeatureSpec, p: TestStep, expect = false): [string, string, string, string] {
  const where = (s: string) => f.signals[s]?.where ?? "";
  const ms = (x: number | string | undefined) => (x === undefined ? "" : `${x} ms`);
  switch (p.k) {
    case "set": {
      const sig = f.signals[p.s];
      const act = sig?.via === "hw" ? (sig.unit && !p.raw ? "Apply voltage" : "Drive input") : sig?.via === "internal" ? "Write over XCP" : "Send";
      return [act, p.s, where(p.s), valueText(f, p.s, p.v) + (p.ms !== undefined ? `, hold ${ms(p.ms)}` : "")];
    }
    case "req": return ["Check", p.s, where(p.s), valueText(f, p.s, p.v)];
    case "exp": return [expect ? "Expect" : "Check", p.s, where(p.s), valueText(f, p.s, p.v) + (p.ms ? ` within ${p.ms} ms` : "") + (p.first ? " (first frame)" : "")];
    case "stay": return ["Stays", p.s, where(p.s), `${valueText(f, p.s, p.v)} for ${p.ms} ms`];
    case "meas": return ["Read over XCP", p.s, where(p.s), `${valueText(f, p.s, p.v)} ± ${p.tol}`];
    case "wait": return ["Wait", "", "", ms(p.ms) + (p.why ? ` (${p.why})` : "")];
    case "stop": return ["Stop sending", p.m, "rest-bus simulation", "last frame, then silence"];
    case "cyc": return ["Measure cycle", p.m, "", `${p.n} gaps, ${p.lo} to ${p.hi} ms`];
    case "dtc": return ["Read event / DTC", p.c, "UDS 0x19 02", p.txt];
    case "man": return ["Tester", p.t, "", ""];
  }
}

function StepTable({ f, steps, numbered, expect, head }: { f: FeatureSpec; steps: TestStep[]; numbered?: boolean; expect?: boolean; head: string[] }) {
  return (
    <div className="tsv__scroll">
      <table className="tsv__table">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {steps.map((p, i) => {
            const [a, s, w, v] = stepCells(f, p, expect);
            return (
              <tr key={i}>
                {numbered && <td className="tsv__n">{i + 1}</td>}
                <td>{a}</td><td className="tsv__sig">{s}</td><td className="tsv__where">{w}</td><td className="tsv__val">{v}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Sheet({ f, t, onScript, approval, override }: {
  f: FeatureSpec; t: SpecTest; onScript: (fw: Fw) => void; approval?: ReactNode; override?: ReactNode;
}) {
  return (
    <article className="tsv__sheet" aria-label={t.id}>
      <div>
        <div className="tsv__meta mono">{t.id} · <span className={`tsv__typ tsv__typ--${t.type}`}>{t.type}</span> · {t.manual ? "needs a tester" : "runs unattended"}</div>
        <h3 className="tsv__h">{t.title}</h3>
        {approval}
      </div>
      <section>
        <h4>Requirement reference</h4>
        <div className="tsv__req"><b>{t.req[0]}</b><q>{t.req[1]}</q>{f.document && <div className="tsv__meta">{f.document}</div>}</div>
      </section>
      {override ?? (
        <>
          {t.pre.length > 0 && <section><h4>Preconditions</h4><StepTable f={f} steps={t.pre} head={["Check / set", "Signal", "Message or pin", "Value"]} /></section>}
          {t.steps.length > 0 && <section><h4>Test actions</h4><StepTable f={f} steps={t.steps} numbered head={["#", "Action", "Signal", "Message or pin", "Value"]} /></section>}
          {t.exp.length > 0 && <section><h4>Expected results</h4><StepTable f={f} steps={t.exp} expect head={["Check", "Signal", "Message or pin", "Expected value"]} /></section>}
          <section>
            <h4>Pass criteria (all must hold)</h4>
            <ul className="tsv__pass">{t.pass.map((p) => <li key={p}><span>{p}</span></li>)}</ul>
          </section>
        </>
      )}
      <section>
        <h4>Automation scripts</h4>
        <div className="tsv__links">
          <button type="button" className="tsv__link" onClick={() => onScript("py")}>
            <b>Python · pytest</b><span className="mono">{f.scripts.py.file}::test_{t.id.toLowerCase()}</span><span> · line {f.scripts.py.lines[t.id]}</span>
          </button>
          <button type="button" className="tsv__link" onClick={() => onScript("capl")}>
            <b>CAPL · CANoe</b><span className="mono">{f.scripts.capl.file} :: {t.id}()</span><span> · line {f.scripts.capl.lines[t.id]}</span>
          </button>
        </div>
      </section>
    </article>
  );
}

function Code({ text, from, to }: { text: string; from: number | null; to: number | null }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!from || !ref.current) return;
    const el = ref.current.querySelector<HTMLElement>(`[data-line="${from}"]`);
    if (el) ref.current.scrollTop = el.offsetTop - 40;
  }, [from, text]);
  return (
    <pre className="tsv__code" ref={ref}>
      {text.split("\n").map((l, i) => (
        <div key={i} data-line={i + 1} className={from && to && i + 1 >= from && i + 1 <= to ? "is-hl" : undefined}>
          <i>{i + 1}</i>{l}
        </div>
      ))}
    </pre>
  );
}

/** Lines of a test in its script: from its first line to the blank line after it. */
function span(text: string, from: number | undefined): [number | null, number | null] {
  if (!from) return [null, null];
  const lines = text.split("\n");
  let to = from;
  while (to < lines.length && lines[to] !== "") to++;
  return [from, to];
}

interface Props {
  source: SpecSource;
  /** Used for the name of the downloaded files. */
  projectName?: string;
  /** which tab opens first: the specification (default) or the automation scripts */
  initialTab?: "spec" | "auto";
  /** the project whose test cases are approved here for V&V's baseline (Test specification area only) */
  approvalProjectId?: string;
}

/** The test specification of each feature, and its automation scripts in their own tab. */
export function TestSpecView({ source, projectName = "", initialTab = "spec", approvalProjectId }: Props) {
  const key = useMemo(() => JSON.stringify(source), [source]);
  const [spec, setSpec] = useState<TestSpecification | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [fi, setFi] = useState(0);
  const [tab, setTab] = useState<"spec" | "auto">(initialTab);
  const [type, setType] = useState<(typeof TYPES)[number]>("All");
  const [ti, setTi] = useState(0);
  const [fw, setFw] = useState<Fw>("py");
  const [lib, setLib] = useState(false);
  const [jump, setJump] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const approval = useTestApproval(approvalProjectId);

  useEffect(() => {
    let live = true;
    setBusy(true); setError(null);
    testSpecClient.load(source)
      .then((s) => { if (live) { setSpec(s); setFi((i) => (i < s.features.length ? i : 0)); } })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const download = async (kind: DownloadKind, code = "") => {
    setNote("");
    try {
      const { blob, filename } = await testSpecClient.file(source, kind, code, projectName);
      saveBlob(blob, filename);
    } catch (e) {
      setNote(`The download failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  if (busy && !spec) return <p className="tsv__empty">Writing the test specification…</p>;
  if (error) return <p className="wiz__error" role="alert">The test specification could not be made: {error}</p>;
  if (!spec || spec.features.length === 0)
    return <p className="tsv__empty">There are no features yet. The test specification is written from the features, their network signals and the pin mapping.</p>;

  const f = spec.features[Math.min(fi, spec.features.length - 1)];
  const shown = f.tests.filter((t) => type === "All" || t.type === type);
  const t = shown.includes(f.tests[ti]) ? f.tests[ti] : shown[0];
  const count = (k: SpecTest["type"]) => f.tests.filter((x) => x.type === k).length;
  const total = spec.features.reduce((n, x) => n + x.tests.length, 0);

  const pickFeature = (i: number) => { setFi(i); setTi(0); setType("All"); setJump(null); setLib(false); };
  const toScript = (to: Fw, id: string) => { setFw(to); setTab("auto"); setLib(false); setJump(id); setTi(f.tests.findIndex((x) => x.id === id)); };
  const script = f.scripts[fw];
  const [from, to] = jump && !lib ? span(script.text, script.lines[jump]) : [null, null];
  const copy = (text: string) => {
    Promise.resolve().then(() => navigator.clipboard.writeText(text))
      .then(() => setNote("Copied."), () => setNote("Copying is not allowed here."));
  };

  const statusOf = (id: string) => approval.row(id)?.status ?? null;
  const approvalBar = approvalProjectId ? <TestApprovalBar a={approval} /> : null;
  const approvalOf = (id: string) => (approvalProjectId ? <TestApprovalControls a={approval} id={id} /> : null);
  const overrideOf = (id: string) => {
    if (!approvalProjectId) return undefined;
    const r = approval.row(id);
    return r && (r.edited || approval.editing === id) ? <TestStepsOverride a={approval} id={id} /> : undefined;
  };

  return (
    <>
    {approvalBar}
    <div className="tsv">
      <aside className="tsv__feats" aria-label="Features">
        <div className="tsv__meta">{spec.features.length} features · {total} tests · one specification each</div>
        {spec.features.map((x, i) => (
          <button type="button" key={x.code} className={`tsv__feat ${i === fi ? "is-on" : ""}`} onClick={() => pickFeature(i)}>
            <small><span className="mono">TS_{x.code}</span><span>{x.tests.length} tests</span></small>
            {x.name}
          </button>
        ))}
      </aside>

      <section className="tsv__main">
        <div className="tsv__head">
          <div>
            <div className="tsv__meta mono">TS_{f.code}</div>
            <h3 className="tsv__title">{f.name}</h3>
            <div className="tsv__meta">Based on {f.document || "the feature"}, the project's network databases and the HSIS pin mapping</div>
            <div className="tsv__chips">
              {f.asil && <span>{f.asil}</span>}
              {f.requirements > 0 && <span>{f.requirements} requirements in the document</span>}
              <span>{count("Functional")} functional</span><span>{count("Network")} network</span><span>{count("Hardware")} hardware</span>
            </div>
          </div>
          <div className="tsv__actions">
            <button type="button" className="btn" onClick={() => void download("xlsx", f.code)}>Specification (.xlsx)</button>
            <button type="button" className="btn btn--primary" onClick={() => void download("zip")}>All features and scripts (.zip)</button>
          </div>
        </div>
        {note && <p className="tsv__note" role="status">{note}</p>}

        <div className="tsv__tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "spec"} className={tab === "spec" ? "is-on" : ""} onClick={() => setTab("spec")}>
            Test specification <em>{f.tests.length}</em>
          </button>
          <button type="button" role="tab" aria-selected={tab === "auto"} className={tab === "auto" ? "is-on" : ""} onClick={() => setTab("auto")}>
            Test automation scripts <em>Python · CAPL</em>
          </button>
        </div>

        {tab === "spec" ? (
          f.tests.length === 0 ? (
            <p className="tsv__empty">The documents state nothing this feature can be tested on yet: no state machine, no network message and no wired signal with values.</p>
          ) : (
            <>
              <div className="tsv__pills" role="group" aria-label="Test type">
                {TYPES.map((p) => (
                  <button type="button" key={p} className={type === p ? "is-on" : ""} onClick={() => { setType(p); setTi(f.tests.indexOf(f.tests.find((x) => p === "All" || x.type === p) ?? f.tests[0])); }}>{p}</button>
                ))}
              </div>
              <div className="tsv__split">
                <div className="tsv__list">
                  {shown.map((x) => (
                    <button type="button" key={x.id} className={`tsv__row ${x === t ? "is-on" : ""}`} onClick={() => setTi(f.tests.indexOf(x))}>
                      <span className="mono">{x.id}</span>
                      <span className="tsv__rt">{x.title}</span>
                      <span><span className={`tsv__typ tsv__typ--${x.type}`}>{x.type}</span></span>
                      <span className="tsv__rr">{x.req[0]}{x.manual ? " · needs a tester" : ""}{statusOf(x.id) ? ` · ${STATE_TEXT[statusOf(x.id)!]}` : ""}</span>
                    </button>
                  ))}
                </div>
                {t && <Sheet f={f} t={t} onScript={(to) => toScript(to, t.id)} approval={approvalOf(t.id)} override={overrideOf(t.id)} />}
              </div>
            </>
          )
        ) : (
          <>
            <div className="tsv__pills" role="group" aria-label="Framework">
              <button type="button" className={fw === "py" ? "is-on" : ""} onClick={() => setFw("py")}>Python · pytest + python-can</button>
              <button type="button" className={fw === "capl" ? "is-on" : ""} onClick={() => setFw("capl")}>CAPL · Vector CANoe</button>
            </div>
            <div className="tsv__auto">
              <div className="tsv__files">
                <button type="button" className={!lib ? "is-on" : ""} onClick={() => { setLib(false); setJump(null); }}>{script.file}</button>
                {f.tests.map((x) => (
                  <button type="button" key={x.id} className={`tsv__fn ${jump === x.id && !lib ? "is-on" : ""}`} onClick={() => toScript(fw, x.id)}>
                    {fw === "py" ? `test_${x.id.toLowerCase()}` : `${x.id}()`}
                  </button>
                ))}
                <button type="button" className={lib ? "is-on" : ""} onClick={() => setLib(true)}>{spec.library[fw].file}</button>
              </div>
              <div className="tsv__codebox">
                <div className="tsv__cap">
                  <span className="mono">{lib ? spec.library[fw].file : script.file}</span>
                  <span>
                    <button type="button" className="btn btn--sm" onClick={() => copy(lib ? spec.library[fw].text : script.text)}>Copy</button>{" "}
                    {!lib && <button type="button" className="btn btn--sm" onClick={() => void download(fw, f.code)}>Download</button>}{" "}
                    {jump && !lib && <button type="button" className="btn btn--sm" onClick={() => setTab("spec")}>Back to the test sheet</button>}
                  </span>
                </div>
                <Code text={lib ? spec.library[fw].text : script.text} from={from} to={to} />
              </div>
            </div>
          </>
        )}
      </section>
    </div>
    </>
  );
}
