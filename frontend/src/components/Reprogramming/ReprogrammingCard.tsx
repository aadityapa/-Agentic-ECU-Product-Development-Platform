import { useEffect, useState } from "react";
import {
  ACTION_TYPES, BOOTLOADERS, reprogrammingClient,
  type OpenPoint, type Procedure, type ReprogParams, type ReprogStep,
} from "../../api/reprogrammingClient";
import "./reprogramming.css";

// System Engineering → Analysis: the ECU's reprogramming (bootloader flashing) procedure, read from the customer's
// specification. Not in the specification: the engineer answers whether the ECU needs reprogramming; yes drafts it
// from the Karnex standard UDS bootloader. Then customer approval (sent as Word / PDF, the answer recorded here),
// and the baseline freezes it for K-Flash. (KARNEX, 2026-12-08, from the approved mock-up.)

const PILL: Record<string, string> = {
  none: "", not_required: "", draft: "rp-pill--warn", sent: "rp-pill--info", approved: "rp-pill--ok", change_requested: "rp-pill--err",
};
const SOURCE_LABEL = { spec: "Spec", template: "Standard UDS", engineer: "Engineer" } as const;
const PARAM_FIELDS: [keyof ReprogParams, string, string][] = [
  ["txId", "Request ID (tester → ECU)", "7E0"], ["rxId", "Response ID (ECU → tester)", "7E8"], ["functionalId", "Functional ID", "7DF"],
  ["securityLevel", "Security level (seed)", "11"], ["p2Ms", "P2 (ms)", "50"], ["p2StarMs", "P2* (ms)", "5000"], ["s3Ms", "S3 (ms)", "5000"],
  ["paddingByte", "Padding byte", "CC"], ["eraseRoutine", "Erase routine", "FF 00"], ["checkRoutine", "Check memory routine", "02 02"],
  ["dependencyRoutine", "Dependency routine", "FF 01"], ["reset", "Reset", "11 01"],
];
const when = (iso?: string) => (iso ? iso.slice(0, 16).replace("T", " ") : "");

function SourceCell({ s }: { s: ReprogStep }) {
  const src = s.source;
  if (!src) return null;
  if (src.kind === "spec") {
    return <span className="rp-src" title={src.text || ""}><span className="rp-pill rp-pill--ok">Spec</span> {src.where || src.doc}</span>;
  }
  return <span className={`rp-pill ${src.kind === "template" ? "rp-pill--ai" : ""}`}>{SOURCE_LABEL[src.kind] ?? src.kind}</span>;
}

function Steps({ steps, edit, onChange }: { steps: ReprogStep[]; edit: boolean; onChange: (s: ReprogStep[]) => void }) {
  const set = (i: number, patch: Partial<ReprogStep>) => onChange(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  return (
    <div className="rp-tablewrap">
      <table className="rp-table" aria-label="Procedure steps">
        <thead><tr><th>#</th><th>Step</th><th>Action</th><th>Request</th><th>Expected</th><th>Per block</th><th>Mandatory</th><th>Source</th>{edit && <th />}</tr></thead>
        <tbody>
          {steps.map((s, i) => edit ? (
            <tr key={i}>
              <td>{i + 1}</td>
              <td><input aria-label={`Step ${i + 1} name`} value={s.name} onChange={(e) => set(i, { name: e.target.value })} /></td>
              <td><select aria-label={`Step ${i + 1} action`} value={s.actionType} onChange={(e) => set(i, { actionType: e.target.value })}>
                {ACTION_TYPES.map((a) => <option key={a}>{a}</option>)}</select></td>
              <td><input className="rp-mono" aria-label={`Step ${i + 1} request`} value={s.actionCommand} onChange={(e) => set(i, { actionCommand: e.target.value })} /></td>
              <td><input className="rp-mono" aria-label={`Step ${i + 1} expected`} value={s.expectedResult} onChange={(e) => set(i, { expectedResult: e.target.value })} /></td>
              <td><input type="checkbox" aria-label={`Step ${i + 1} per block`} checked={!!s.forEachSegment} onChange={(e) => set(i, { forEachSegment: e.target.checked })} /></td>
              <td><input type="checkbox" aria-label={`Step ${i + 1} mandatory`} checked={s.isMandatory !== false} onChange={(e) => set(i, { isMandatory: e.target.checked })} /></td>
              <td><SourceCell s={s} /></td>
              <td className="rp-nowrap">
                <button type="button" className="rp-link" aria-label={`Move step ${i + 1} up`} onClick={() => move(i, -1)}>↑</button>{" "}
                <button type="button" className="rp-link" aria-label={`Move step ${i + 1} down`} onClick={() => move(i, 1)}>↓</button>{" "}
                <button type="button" className="rp-link" aria-label={`Remove step ${i + 1}`} onClick={() => onChange(steps.filter((_, j) => j !== i))}>Remove</button>
              </td>
            </tr>
          ) : (
            <tr key={i} className={s.enabled === false ? "rp-off" : ""}>
              <td>{i + 1}</td><td>{s.name}</td><td className="rp-dim">{s.actionType}</td>
              <td className="rp-mono">{s.actionCommand}</td><td className="rp-mono">{s.expectedResult}</td>
              <td>{s.forEachSegment ? "yes" : ""}</td><td>{s.isMandatory === false ? "no" : "yes"}</td><td><SourceCell s={s} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && (
        <button type="button" className="rp-btn rp-btn--sm"
          onClick={() => onChange([...steps, { name: "New step", actionType: "DIAGNOSTIC_REQUEST", actionCommand: "", expectedResult: "", isMandatory: true, enabled: true }])}>
          Add step
        </button>
      )}
    </div>
  );
}

function OpenPoints({ points, busy, onSet }: { points: OpenPoint[]; busy: boolean; onSet: (id: string, body: { status?: OpenPoint["status"]; answer?: string; text?: string }) => void }) {
  const [answering, setAnswering] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [adding, setAdding] = useState("");
  const open = points.filter((p) => p.status === "open" || p.status === "asked").length;
  return (
    <div className="rp-points" aria-label="Open points">
      <h3 className="rp-h3">Open points {points.length > 0 && <span className={`rp-pill ${open ? "rp-pill--warn" : "rp-pill--ok"}`}>{open ? `${open} open` : "all closed"}</span>}</h3>
      {points.length === 0 && <p className="rp-dim">None.</p>}
      <ul className="rp-list">
        {points.map((p) => (
          <li key={p.id} className={`rp-point rp-point--${p.status}`}>
            <span className="rp-dim">{p.id}</span> {p.text}
            {p.status !== "open" && <span className="rp-dim"> · {p.status === "asked" ? "asked the customer" : p.status}{p.answer ? `: ${p.answer}` : ""}{p.by ? ` (${p.by})` : ""}</span>}
            {(p.status === "open" || p.status === "asked") && (
              <span className="rp-acts">
                {p.status === "open" && <button type="button" className="rp-link" disabled={busy} onClick={() => onSet(p.id, { status: "asked" })}>Ask customer</button>}
                <button type="button" className="rp-link" disabled={busy} onClick={() => onSet(p.id, { status: "accepted" })}>Accept assumption</button>
                <button type="button" className="rp-link" disabled={busy} onClick={() => { setAnswering(p.id); setAnswer(""); }}>Answer</button>
              </span>
            )}
            {answering === p.id && (
              <span className="rp-row">
                <input aria-label={`Answer to ${p.id}`} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="The answer (e.g. from the customer's mail)" />
                <button type="button" className="rp-btn rp-btn--sm" disabled={busy || !answer.trim()} onClick={() => { onSet(p.id, { status: "answered", answer }); setAnswering(null); }}>Save</button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="rp-row">
        <input aria-label="New open point" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add an open point for the customer" />
        <button type="button" className="rp-btn rp-btn--sm" disabled={busy || !adding.trim()} onClick={() => { onSet("new", { text: adding }); setAdding(""); }}>Add</button>
      </div>
    </div>
  );
}

function Approval({ projectId, proc, busy, run }: { projectId: string; proc: Procedure; busy: boolean; run: (fn: () => Promise<Procedure>) => void }) {
  const [to, setTo] = useState("");
  const [approver, setApprover] = useState("");
  const [reference, setReference] = useState("");
  const [comment, setComment] = useState("");
  const ap = proc.approval;
  if (proc.status === "approved" && ap) {
    return (
      <div className="rp-note rp-note--ok" data-testid="reprog-approved">
        <span className="rp-pill rp-pill--ok">Customer approved</span> by <b>{ap.approver}</b>, {when(ap.at)}, ref. <b>{ap.reference}</b>
        {ap.recordedBy ? ` · recorded by ${ap.recordedBy}` : ""}. Freeze it in the next baseline (System Engineering → Baseline); K-Flash takes it from there.
      </div>
    );
  }
  return (
    <div className="rp-approval">
      {proc.status === "change_requested" && ap && (
        <p className="rp-note rp-note--err"><span className="rp-pill rp-pill--err">Change requested</span> by {ap.approver}: {ap.comment}</p>
      )}
      {(proc.status === "draft" || proc.status === "change_requested") && (
        <div className="rp-row">
          <label className="rp-lbl">Customer contact (optional)
            <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="e.g. A. Rao, OEM bootloader team" /></label>
          <button type="button" className="rp-btn rp-btn--go" disabled={busy || proc.problems.length > 0}
            onClick={() => run(() => reprogrammingClient.sendForApproval(projectId, to))}>Send for customer approval</button>
          <span className="rp-dim">Export it as Word or PDF for the customer; record their answer here.</span>
        </div>
      )}
      {proc.status === "sent" && ap && (
        <div className="rp-stack">
          <p className="rp-small"><span className="rp-pill rp-pill--info">Awaiting customer</span> sent {when(ap.sentAt)}{ap.sentBy ? ` by ${ap.sentBy}` : ""}{ap.to ? ` to ${ap.to}` : ""}. Record the customer's answer when it comes back:</p>
          <div className="rp-row">
            <label className="rp-lbl">Customer approver<input aria-label="Customer approver" value={approver} onChange={(e) => setApprover(e.target.value)} placeholder="Name (company)" /></label>
            <label className="rp-lbl">Reference<input aria-label="Approval reference" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Mail / MoM / document no." /></label>
            <label className="rp-lbl rp-lbl--wide">Comment / requested changes<input aria-label="Customer comment" value={comment} onChange={(e) => setComment(e.target.value)} /></label>
          </div>
          <div className="rp-row">
            <button type="button" className="rp-btn rp-btn--go" disabled={busy || !approver.trim() || !reference.trim()}
              onClick={() => run(() => reprogrammingClient.record(projectId, { decision: "approved", approver, reference, comment }))}>Record approval</button>
            <button type="button" className="rp-btn" disabled={busy || !approver.trim() || !comment.trim()}
              onClick={() => run(() => reprogrammingClient.record(projectId, { decision: "change_requested", approver, reference, comment }))}>Record change request</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ReprogrammingCard({ projectId, onOpenBaseline }: { projectId: string; onOpenBaseline?: () => void }) {
  const [proc, setProc] = useState<Procedure | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [edit, setEdit] = useState(false);
  const [params, setParams] = useState<Partial<ReprogParams>>({});
  const [steps, setSteps] = useState<ReprogStep[]>([]);
  const [note, setNote] = useState("");
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    let alive = true;
    reprogrammingClient.get(projectId).then((p) => { if (alive) setProc(p); }).catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [projectId]);

  const run = (fn: () => Promise<Procedure>, name = "work", after?: () => void) => {
    setBusy(name); setError("");
    fn().then((p) => { setProc(p); after?.(); }).catch((e) => setError(e instanceof Error ? e.message : String(e))).finally(() => setBusy(""));
  };
  const startEdit = () => { if (!proc) return; setParams({ ...proc.params }); setSteps(proc.steps.map((s) => ({ ...s }))); setEdit(true); };
  const save = (rebuild = false) => {
    if (!proc) return;
    const changedParams = Object.fromEntries(Object.entries(params).filter(([k, v]) => String(v ?? "") !== String(proc.params[k as keyof ReprogParams] ?? "")));
    run(() => reprogrammingClient.update(projectId, rebuild ? { params: changedParams, rebuild: true } : { params: changedParams, steps }), "save", () => setEdit(false));
  };

  if (!proc) return <section className="rp" aria-busy="true">{error ? <p className="rp-error">{error}</p> : <p className="rp-dim">Loading the reprogramming procedure…</p>}</section>;
  const b = !!busy;
  const approvedLock = proc.status === "approved" || proc.status === "sent";
  const askQuestion = proc.status === "none" && proc.scan && !proc.scan.found;

  return (
    <section className="rp" data-testid="reprog-card" aria-labelledby="rp-title">
      <header className="rp-head">
        <div>
          <h2 className="rp-title" id="rp-title">Reprogramming procedure</h2>
          <p className="rp-dim">The bootloader / reprogramming procedure from the customer's specification. Once a baseline freezes it, K-Flash takes its flashing sequence from it.</p>
        </div>
        <div className="rp-row">
          {proc.status !== "none" && <span className={`rp-pill ${PILL[proc.status] ?? ""}`} data-testid="reprog-status">{proc.statusLabel}</span>}
          {proc.steps.length > 0 && <span className="rp-dim">{proc.label}</span>}
          <button type="button" className="rp-btn" disabled={b} onClick={() => run(() => reprogrammingClient.scan(projectId), "scan")}>
            {busy === "scan" ? "Reading…" : proc.scan ? "Read the specification again" : "Read the specification"}
          </button>
        </div>
      </header>
      {error && <p className="rp-error" role="alert">{error}</p>}

      {proc.scan && (
        <p className="rp-small" data-testid="reprog-scan">
          {proc.scan.found
            ? <>Found in the specification: {proc.scan.inContext.join(", ") || "the documents"} ({proc.scan.hits} parts of the procedure{proc.scan.method === "openai" ? ", read with AI" : ""}).</>
            : <>Read {proc.scan.documents.length} document{proc.scan.documents.length === 1 ? "" : "s"}: no bootloader or reprogramming procedure is described.</>}
          {" "}<span className="rp-dim">{when(proc.scan.at)}</span>
        </p>
      )}
      {proc.scan?.found && proc.source !== "spec" && proc.steps.length > 0 && (
        <p className="rp-note">The specification describes a procedure, and this one is {proc.source === "template" ? "drafted from the standard template" : "the engineer's"}.{" "}
          <button type="button" className="rp-link" disabled={b} onClick={() => run(() => reprogrammingClient.scan(projectId, true), "scan")}>Replace it with the specification's</button></p>
      )}

      {proc.status === "none" && !proc.scan && (
        <p className="rp-dim">Not read yet. Click Read the specification: the steps, CAN IDs, security level and timings are taken from it, each step linked to where it says so.</p>
      )}

      {askQuestion && (
        <div className="rp-question" data-testid="reprog-question">
          <b>Does this ECU need reprogramming</b> (a bootloader and a flashing procedure, in the field or at end of line)?
          <p className="rp-dim">The specification does not say. Answer for the customer, or ask them in Clarifications first.</p>
          <div className="rp-row">
            <button type="button" className="rp-btn rp-btn--go" disabled={b} onClick={() => run(() => reprogrammingClient.setRequired(projectId, true), "q")}>Yes, define the procedure</button>
            <input aria-label="Why no reprogramming" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why not (optional)" />
            <button type="button" className="rp-btn" disabled={b} onClick={() => run(() => reprogrammingClient.setRequired(projectId, false, note), "q")}>No reprogramming</button>
          </div>
        </div>
      )}

      {proc.status === "not_required" && (
        <div className="rp-note">
          Recorded: <b>no reprogramming</b> for this ECU{proc.history.length ? ` (${proc.history[proc.history.length - 1].by || "engineer"}, ${when(proc.history[proc.history.length - 1].at)})` : ""}.
          The baseline keeps it; K-Flash has no sequence from the specification.{" "}
          <button type="button" className="rp-link" disabled={b} onClick={() => run(() => reprogrammingClient.setRequired(projectId, true), "q")}>Reprogramming is needed after all</button>
        </div>
      )}

      {proc.steps.length > 0 && proc.status !== "not_required" && (
        <>
          {proc.source === "template" && (
            <p className="rp-note">Drafted from the <b>{proc.bootloader}</b> template (ISO 14229, the same steps as K-Flash's UDS default). Change what the customer needs; every step stays marked until the customer approves it.</p>
          )}
          <div className="rp-grid">
            <div className="rp-kv"><span>Bootloader</span>
              {edit ? (
                <select aria-label="Bootloader" value={proc.bootloader || BOOTLOADERS[0]} onChange={(e) => run(() => reprogrammingClient.update(projectId, { bootloader: e.target.value }))}>
                  {BOOTLOADERS.map((x) => <option key={x}>{x}</option>)}
                </select>
              ) : proc.bootloader || "—"}</div>
            <div className="rp-kv"><span>Bus · addressing</span>
              {edit ? (
                <span className="rp-row">
                  <select aria-label="Bus" value={params.bus ?? proc.params.bus} onChange={(e) => setParams({ ...params, bus: e.target.value as ReprogParams["bus"] })}>
                    <option>CAN</option><option>CANFD</option><option>LIN</option></select>
                  <select aria-label="Addressing" value={params.interface ?? proc.params.interface} onChange={(e) => setParams({ ...params, interface: e.target.value })}>
                    {["Bits11Normal", "Bits11Extended", "Bits29NormalIso", "Bits29NormalJ1939"].map((x) => <option key={x}>{x}</option>)}</select>
                </span>
              ) : `${proc.params.bus} · ${proc.params.interface}`}</div>
            <div className="rp-kv"><span>Checksum</span>
              {edit ? (
                <select aria-label="Checksum" value={params.checksum ?? proc.params.checksum} onChange={(e) => setParams({ ...params, checksum: e.target.value as ReprogParams["checksum"] })}>
                  <option>CRC32</option><option>CRC16</option><option>Signature</option></select>
              ) : proc.params.checksum}</div>
            {PARAM_FIELDS.map(([k, label, ph]) => (
              <div className="rp-kv" key={k}><span>{label}</span>
                {edit ? <input aria-label={label} className="rp-mono" placeholder={ph} value={String(params[k] ?? "")} onChange={(e) => setParams({ ...params, [k]: e.target.value })} />
                  : <b className={proc.params[k] === "" ? "rp-missing" : "rp-mono"}>{String(proc.params[k] || "not given")}</b>}
              </div>
            ))}
          </div>

          <h3 className="rp-h3">Steps</h3>
          <Steps steps={edit ? steps : proc.steps} edit={edit} onChange={setSteps} />
          {proc.problems.length > 0 && <p className="rp-error">K-Flash would refuse: {proc.problems.join("; ")}</p>}

          <div className="rp-row">
            {!edit ? (
              <>
                <button type="button" className="rp-btn" disabled={b} onClick={startEdit}>Edit{approvedLock ? " (starts a new revision)" : ""}</button>
                <button type="button" className="rp-btn" disabled={b || approvedLock} onClick={() => run(() => reprogrammingClient.useTemplate(projectId), "tpl")}>Use the standard UDS template</button>
                <a className="rp-btn" href={reprogrammingClient.exportUrl(projectId, "docx")} download>Export Word</a>
                <a className="rp-btn" href={reprogrammingClient.exportUrl(projectId, "pdf")} download>Export PDF</a>
              </>
            ) : (
              <>
                <button type="button" className="rp-btn rp-btn--go" disabled={b} onClick={() => save(false)}>{busy === "save" ? "Saving…" : "Save"}</button>
                <button type="button" className="rp-btn" disabled={b} onClick={() => save(true)} title="Make the steps again from the parameters (security level, routines, checksum, reset)">Save and rebuild steps from the parameters</button>
                <button type="button" className="rp-btn" disabled={b} onClick={() => setEdit(false)}>Cancel</button>
              </>
            )}
          </div>

          <OpenPoints points={proc.openPoints} busy={b} onSet={(id, body) => run(() => reprogrammingClient.openPoint(projectId, id, body))} />
          <h3 className="rp-h3">Customer approval</h3>
          <Approval projectId={projectId} proc={proc} busy={b} run={(fn) => run(fn)} />
          {proc.status === "approved" && onOpenBaseline && (
            <button type="button" className="rp-link" onClick={onOpenBaseline}>Open Baseline</button>
          )}
        </>
      )}

      {proc.history.length > 0 && (
        <div>
          <button type="button" className="rp-link" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide history" : `History (${proc.history.length})`}</button>
          {showHistory && (
            <ul className="rp-list rp-dim">{[...proc.history].reverse().map((h, i) => <li key={i}>{when(h.at)} · {h.by || "—"} · {h.event}</li>)}</ul>
          )}
        </div>
      )}
    </section>
  );
}
