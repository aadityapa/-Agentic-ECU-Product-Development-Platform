import { useEffect, useMemo, useState } from "react";
import type { Project } from "../../types/project";
import type { Requirement, ReqGroup } from "../../types/requirement";
import { requirementClient } from "../../api/requirementClient";
import { exportClient } from "../../api/exportClient";

// Phase 7/8 review surface for structured requirements. Filter + search, expand
// to see the full quality field-set and traceability, edit inline, and approve.
export function RequirementsReview({
  project,
  group,
  title,
}: {
  project: Project;
  group: ReqGroup;
  title: string;
}) {
  const [all, setAll] = useState<Requirement[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setAll(await requirementClient.list(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const rows = useMemo(() => {
    const q = query.toLowerCase();
    return all
      .filter((r) => r.group === group)
      .filter((r) => !q || r.statement.toLowerCase().includes(q) || r.id.toLowerCase().includes(q));
  }, [all, group, query]);

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      setAll(await requirementClient.generate(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const approveVisible = async () => {
    setBusy(true);
    try {
      await requirementClient.approve(project.id, rows.map((r) => r.id));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportXlsx = () => exportClient.downloadRequirements(project.id);

  return (
    <div className="rr">
      <div className="rr__head">
        <div>
          <h2 className="rr__title">{title}</h2>
          <p className="rr__sub">{rows.length} requirement(s)</p>
        </div>
        <div className="rr__actions">
          <input
            className="rr__search"
            placeholder="Search…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {all.length === 0 ? (
            <button className="btn btn--primary" onClick={generate} disabled={busy}>
              {busy ? "Generating…" : "Generate requirements"}
            </button>
          ) : (
            <>
              <button className="btn" onClick={approveVisible} disabled={busy}>
                Approve shown
              </button>
              <button className="btn" onClick={exportXlsx}>Export Excel</button>
            </>
          )}
        </div>
      </div>

      {error && <p className="rr__error">{error}</p>}
      {all.length > 0 && rows.length === 0 && (
        <p className="rr__empty">No {group} requirements match.</p>
      )}

      <ul className="rr__list">
        {rows.map((r) => (
          <li key={r.id} className="rreq">
            <button className="rreq__row" onClick={() => setOpenId(openId === r.id ? null : r.id)}>
              <span className="rreq__id">{r.id}</span>
              <span className="rreq__stmt">{r.title}</span>
              <span className={`pri pri--${r.priority}`}>{r.priority}</span>
              <span className={`appr appr--${r.approvalStatus}`}>{r.approvalStatus}</span>
            </button>
            {openId === r.id && <RequirementDetail project={project} req={r} onSaved={load} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RequirementDetail({
  project,
  req,
  onSaved,
}: {
  project: Project;
  req: Requirement;
  onSaved: () => void;
}) {
  const [statement, setStatement] = useState(req.statement);
  const [acceptance, setAcceptance] = useState(req.acceptanceCriteria);

  const save = async () => {
    await requirementClient.patch(project.id, req.id, {
      statement,
      acceptanceCriteria: acceptance,
    });
    onSaved();
  };

  return (
    <div className="rreq__detail">
      <div className="rreq__grid">
        <Field label="Type" value={req.type} />
        <Field label="Safety class" value={req.safetyClass} />
        <Field label="Verification" value={req.verificationMethod} />
        <Field label="Source" value={req.source.join(", ")} />
        <Field label="Rationale" value={req.rationale} wide />
      </div>
      <label className="rreq__edit">
        <span>Statement</span>
        <textarea rows={2} value={statement} onChange={(e) => setStatement(e.target.value)} />
      </label>
      <label className="rreq__edit">
        <span>Acceptance criteria</span>
        <textarea
          rows={2}
          placeholder="Define measurable acceptance criteria"
          value={acceptance}
          onChange={(e) => setAcceptance(e.target.value)}
        />
      </label>
      <div className="rreq__detail-actions">
        <button className="btn btn--primary" onClick={save}>Save changes</button>
        <span className="rreq__trace">traces to {req.sourceStatementId ?? "—"}</span>
      </div>
    </div>
  );
}

function Field({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`rreq__field ${wide ? "rreq__field--wide" : ""}`}>
      <span className="rreq__field-label">{label}</span>
      <span className="rreq__field-value">{value || "—"}</span>
    </div>
  );
}
