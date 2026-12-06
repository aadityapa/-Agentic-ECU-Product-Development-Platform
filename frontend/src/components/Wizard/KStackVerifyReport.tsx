// What the comparison of K-Stack's configuration with the requirements found: corrected values,
// and what could not be settled. The open points come up in a window when the run ends.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { findingsCsv, type Finding, type Verification } from "../../api/kstackVerify";

const SHOWN = 150;
const label = { error: "Error", refused: "Refused", warning: "Warning", fixed: "Corrected" } as const;

function Rows({ items }: { items: Finding[] }) {
  return (
    <div className="ksv__scroll">
      <table className="ksv__table">
        <thead><tr><th>Module</th><th>Where</th><th>Parameter</th><th>Requirement</th><th>K-Stack</th><th>What to know</th></tr></thead>
        <tbody>
          {items.slice(0, SHOWN).map((f, i) => (
            <tr key={i} className={`is-${f.severity}`}>
              <td>{f.module}</td><td>{f.item}</td><td>{f.parameter}</td><td>{f.expected}</td><td>{f.actual}</td><td>{f.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length > SHOWN && <p className="wiz__hint">The first {SHOWN} of {items.length} are shown. The downloaded list has all of them.</p>}
    </div>
  );
}

function download(findings: Finding[]) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + findingsCsv(findings)], { type: "text/csv" }));
  a.download = "kstack-against-requirements.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function KStackVerifyReport({ result, finished, title = "K-Stack against the requirements" }: { result: Verification; finished: boolean; title?: string }) {
  const by = (s: Finding["severity"]) => result.findings.filter((f) => f.severity === s);
  const errors = by("error"), refused = by("refused"), warnings = by("warning"), fixed = by("fixed");
  const open = [...errors, ...refused, ...warnings];
  const [popup, setPopup] = useState(false);
  // once, when the run has ended with points nobody has settled
  useEffect(() => { if (finished && open.length > 0) setPopup(true); }, [finished]);   // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="ksv" aria-label={title}>
      <h4>{title}</h4>
      <p className="ksv__sum" role="status">
        {result.checked} value{result.checked === 1 ? "" : "s"} compared: {fixed.length} corrected, {errors.length} error{errors.length === 1 ? "" : "s"}, {warnings.length} warning{warnings.length === 1 ? "" : "s"}{refused.length > 0 && `, ${refused.length} refused by K-Stack`}.
        {result.findings.length === 0 && " Every value K-Stack has is the one the requirements state."}
      </p>
      {errors.length > 0 && <details className="ksa__findings" open><summary>{errors.length} error{errors.length === 1 ? "" : "s"}: differ from the requirement and could not be corrected</summary><Rows items={errors} /></details>}
      {refused.length > 0 && <details className="ksa__findings"><summary>{refused.length} value{refused.length === 1 ? "" : "s"} K-Stack refused: AI Studio sent {refused.length === 1 ? "it" : "them"} and K-Stack did not take {refused.length === 1 ? "it" : "them"} (each listed once, here only)</summary><Rows items={refused} /></details>}
      {warnings.length > 0 && <details className="ksa__findings"><summary>{warnings.length} warning{warnings.length === 1 ? "" : "s"}: not clear, check these</summary><Rows items={warnings} /></details>}
      {fixed.length > 0 && <details className="ksa__findings"><summary>{fixed.length} value{fixed.length === 1 ? "" : "s"} corrected to the requirement</summary><Rows items={fixed} /></details>}
      {result.findings.length > 0 && (
        <div className="made__actions">
          {open.length > 0 && <button type="button" className="btn" onClick={() => setPopup(true)}>Show what is still open</button>}
          <button type="button" className="btn" onClick={() => download(result.findings)}>Download the list (CSV)</button>
        </div>
      )}
      {popup && createPortal(
        <div className="fned__veil" role="presentation">
          <div className="fned ksv__dialog" role="dialog" aria-modal="true" aria-label="Not aligned with the requirements">
            <header><h2>{open.length} point{open.length === 1 ? "" : "s"} could not be aligned with the requirements</h2></header>
            <div className="fned__body">
              <p>{fixed.length > 0 ? `${fixed.length} value${fixed.length === 1 ? " was" : "s were"} corrected to the requirement. ` : ""}
                These are left: K-Stack did not take the requirement's value, has nothing configured for it, or the requirement itself is not clear.
                Settle them in the K-Stack app, or change the requirement files and run the configuration again.</p>
              {(["error", "refused", "warning"] as const).map((s) => by(s).length > 0 && (
                <section key={s}>
                  <h3>{label[s]}s ({by(s).length})</h3>
                  <Rows items={by(s)} />
                </section>
              ))}
            </div>
            <footer>
              <button type="button" className="btn" onClick={() => download(open)}>Download this list (CSV)</button>
              <button type="button" className="btn btn--primary" autoFocus onClick={() => setPopup(false)}>Close</button>
            </footer>
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
