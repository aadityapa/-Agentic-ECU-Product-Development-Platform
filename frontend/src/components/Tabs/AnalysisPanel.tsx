import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import type { AnalysisSummary, Clarification } from "../../types/analysis";
import { analysisClient } from "../../api/analysisClient";
import { Gauge } from "../Gauge";
import { useProject } from "../../state/projectStore";
import { EcuBuildPanel } from "./EcuBuildPanel";

// Phase 4 results surface. Shows the AI ECU identification with confidence,
// evidence, and alternatives (rules 8 & 9), plus a confirm gate (rule 6) and a
// manual-entry box so the engineer can name their own ECU + details. Confirming
// (recommended or manual) reveals the AI internal build-out (Stage 2).
export function AnalysisPanel({ project }: { project: Project }) {
  const { refreshProject } = useProject();
  const [summary, setSummary] = useState<AnalysisSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualDetails, setManualDetails] = useState("");
  const [buildDetails, setBuildDetails] = useState("");

  useEffect(() => {
    let alive = true;
    analysisClient
      .get(project.id)
      .then((s) => alive && setSummary(s))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [project.id, project.updatedAt]);

  if (error) return <p className="an__error">{error}</p>;
  // ECU chosen from the catalogue without a requirements analysis: go straight
  // to the top-level profile build-out.
  if (!summary) return project.ecuType ? <EcuBuildPanel project={project} /> : null;

  const ecu = summary.result.ecuIdentification;
  const confirmed = !!project.ecuType;

  const confirm = async (type: string, details = "") => {
    setConfirming(true);
    setError(null);
    try {
      setSummary(await analysisClient.confirmEcu(project.id, type));
      setBuildDetails(details); // fed to the AI build-out for a manual ECU
      await refreshProject(); // updates project.ecuType so the build-out appears
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="an">
      <div className="an__ecu">
        <div className="an__ecu-head">
          <span className="an__ecu-title">
            <span aria-hidden>✦</span> AI ECU identification
          </span>
          <span className={`chip chip--ai ${confirmed ? "chip--ok" : ""}`}>
            {confirmed ? "confirmed" : "AI recommendation"}
          </span>
        </div>

        <div className="an__hero">
          <div className="an__hero-main">
            <div className="an__ecu-name">{project.ecuType ?? ecu.recommended ?? "Not determined"}</div>
            <div className="an__conf-label">
              {confirmed
                ? "confirmed ECU"
                : ecu.lowConfidence
                  ? "low confidence — confirm or enter your own"
                  : "identification confidence"}
            </div>
          </div>
          <div className="an__gauge">
            <Gauge
              value={ecu.confidence * 100}
              tone={ecu.lowConfidence ? "low" : "ok"}
              label="confidence"
            />
          </div>
        </div>

        {ecu.evidence.length > 0 && (
          <>
            <div className="an__label">Evidence</div>
            <ul className="an__evidence">
              {ecu.evidence.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </>
        )}

        {ecu.alternatives.length > 0 && (
          <div className="an__alts">
            <span className="an__label">Alternatives:</span>
            {ecu.alternatives.map((a, i) => (
              <span key={i} className="an__alt">
                {a.type} ({Math.round(a.confidence * 100)}%)
              </span>
            ))}
          </div>
        )}

        {!confirmed && (
          <div className="an__actions">
            {ecu.recommended && (
              <button
                className="btn btn--primary"
                disabled={confirming}
                onClick={() => confirm(ecu.recommended!)}
              >
                {confirming ? "Confirming…" : `Confirm ${ecu.recommended}`}
              </button>
            )}
            {ecu.alternatives.map((a, i) => (
              <button key={i} className="btn" disabled={confirming} onClick={() => confirm(a.type)}>
                Use {a.type}
              </button>
            ))}
          </div>
        )}

        {!confirmed && (
          <div className="an__manual">
            <div className="an__label">…or specify the ECU yourself</div>
            <input
              className="field__input"
              placeholder="ECU name (e.g. Pneumatic ABS ECU for commercial vehicles)"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
            />
            <textarea
              className="an__manual-details"
              placeholder="Optional: key details the AI should use when building the internals…"
              value={manualDetails}
              onChange={(e) => setManualDetails(e.target.value)}
            />
            <button
              className="btn btn--primary btn--ai"
              disabled={confirming || !manualName.trim()}
              onClick={() => confirm(manualName.trim(), manualDetails)}
            >
              <span className="btn__spark" aria-hidden>✦</span>
              {confirming ? "Working…" : "Use this ECU & build internals"}
            </button>
          </div>
        )}
      </div>

      {confirmed && <EcuBuildPanel project={project} autoDetails={buildDetails} />}

      {summary.result.clarifications.length > 0 && (
        <ClarificationsBlock
          projectId={project.id}
          clarifications={summary.result.clarifications}
          onSaved={(s) => {
            setSummary(s);
            void refreshProject();
          }}
        />
      )}

      <div className="an__breakdown">
        <div className="an__col">
          <div className="an__label">Requirement classes</div>
          <div className="an__chips">
            {Object.entries(summary.classificationCounts).map(([k, v]) => (
              <span key={k} className="tag">{k} · {v}</span>
            ))}
          </div>
        </div>
        <div className="an__col">
          <div className="an__label">Flags to resolve</div>
          <div className="an__chips">
            {Object.keys(summary.flagCounts).length === 0 && (
              <span className="an__none">None</span>
            )}
            {Object.entries(summary.flagCounts).map(([k, v]) => (
              <span key={k} className="tag tag--warn">{k.replace(/_/g, " ")} · {v}</span>
            ))}
          </div>
        </div>
      </div>

      {summary.result.statements.length > 0 && (
        <div className="an__statements">
          <div className="an__label">
            Classified requirements ({summary.result.statements.length})
          </div>
          <ul className="stmts">
            {summary.result.statements.map((s) => (
              <li key={s.id} className="stmt">
                <span className="stmt__class">{s.classification}</span>
                <span className="stmt__text">{s.text}</span>
                {s.flags.map((f) => (
                  <span key={f} className="stmt__flag">{f.replace(/_/g, " ")}</span>
                ))}
                {s.suggestion && (
                  <span className="stmt__fix">
                    <span aria-hidden>✦</span> {s.suggestion}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ClarificationsBlock({
  projectId,
  clarifications,
  onSaved,
}: {
  projectId: string;
  clarifications: Clarification[];
  onSaved: (s: AnalysisSummary) => void;
}) {
  const [answers, setAnswers] = useState<Record<number, string>>(() => {
    const init: Record<number, string> = {};
    clarifications.forEach((c, i) => {
      if (c.userAnswer) init[i] = c.userAnswer;
    });
    return init;
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    const payload = Object.entries(answers)
      .filter(([, v]) => v && v.trim())
      .map(([index, answer]) => ({ index: Number(index), answer: answer.trim() }));
    if (payload.length === 0) return;
    setSaving(true);
    setErr(null);
    try {
      const s = await analysisClient.saveClarifications(projectId, payload);
      onSaved(s);
      setSaved(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="clarq">
      <div className="clarq__head">
        <span className="an__label">
          <span aria-hidden>✦</span> AI needs clarification ({clarifications.length})
        </span>
        <div className="clarq__actions">
          {saved && <span className="chip chip--ok">Saved</span>}
          <button className="btn btn--primary" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save answers"}
          </button>
        </div>
      </div>
      {err && <p className="an__error">{err}</p>}

      {clarifications.map((c, i) => (
        <div key={i} className="clarq__item">
          <div className="clarq__q">? {c.question}</div>
          {c.suggestedAnswer && (
            <div className="clarq__ai">
              <span className="clarq__ai-tag">AI suggests</span>
              <span className="clarq__ai-text">{c.suggestedAnswer}</span>
            </div>
          )}
          {c.rationale && <div className="clarq__why">{c.rationale}</div>}
          <textarea
            className="clarq__input"
            placeholder="Your answer (overrides the AI suggestion)…"
            value={answers[i] ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              setAnswers((a) => ({ ...a, [i]: v }));
              setSaved(false);
            }}
          />
          {c.suggestedAnswer && (
            <button
              className="clarq__use"
              type="button"
              onClick={() => {
                setAnswers((a) => ({ ...a, [i]: c.suggestedAnswer }));
                setSaved(false);
              }}
            >
              Use AI suggestion
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
