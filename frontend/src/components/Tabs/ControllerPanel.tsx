import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import type { ControllerResult } from "../../types/controller";
import { controllerClient } from "../../api/controllerClient";

// Phase 10 controller/SoC recommendation. Ranked options with reason,
// limitations, required compiler/debugger and KStack compatibility. The target
// device must be approved by the user (rule 6).
export function ControllerPanel({ project }: { project: Project }) {
  const [result, setResult] = useState<ControllerResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    controllerClient
      .get(project.id)
      .then(setResult)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [project.id]);

  const run = async (fn: () => Promise<ControllerResult>) => {
    setBusy(true);
    setError(null);
    try {
      setResult(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ctrl">
      <div className="ctrl__head">
        <div>
          <h3 className="ctrl__title">Controller / SoC recommendation</h3>
          <p className="ctrl__sub">
            {result?.approvedPart
              ? `Approved: ${result.approvedPart}`
              : "Ranked against ECU type, safety, comms and memory."}
          </p>
        </div>
        <button
          className="btn btn--primary"
          disabled={busy}
          onClick={() => run(() => controllerClient.recommend(project.id))}
        >
          {busy ? "Scoring…" : result ? "Re-run" : "Recommend controller"}
        </button>
      </div>

      {error && <p className="ctrl__error">{error}</p>}

      <div className="ctrl__grid">
        {result?.recommendations.map((r, i) => (
          <div key={r.part} className={`dev ${result.approvedPart === r.part ? "is-approved" : ""} ${i === 0 ? "is-top" : ""}`}>
            <div className="dev__head">
              <span className="dev__part">{r.part}</span>
              {i === 0 && !result.approvedPart && <span className="dev__badge">Best fit</span>}
              {result.approvedPart === r.part && <span className="dev__badge dev__badge--ok">Approved</span>}
            </div>
            <span className="dev__fam">{r.manufacturer} · {r.family}</span>
            <div className="dev__features">
              {r.features.map((f) => (
                <span key={f} className="tag">{f}</span>
              ))}
            </div>
            <p className="dev__reason">{r.reason}</p>
            {r.limitations.length > 0 && (
              <p className="dev__limits">⚠ {r.limitations.join("; ")}</p>
            )}
            <p className="dev__tools">
              {r.compiler} · {r.debugger} · KStack {r.kstackCompatible ? "✓" : "✗"}
            </p>
            {result.approvedPart !== r.part && (
              <button
                className="btn"
                disabled={busy}
                onClick={() => run(() => controllerClient.approve(project.id, r.part))}
              >
                Approve {r.part}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
