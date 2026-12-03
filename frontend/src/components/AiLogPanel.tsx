import { useEffect, useState } from "react";
import { analysisClient, type AiInteraction } from "../api/analysisClient";

// Right-side panel showing the AI request/response exchange log: exactly what
// was sent to the model and what came back. The API key is never in the body
// (it travels in the Authorization header), so nothing secret is shown.
export function AiLogPanel({
  projectId,
  refreshKey,
  onClose,
}: {
  projectId: string;
  refreshKey?: unknown; // change this to force a re-fetch (e.g. after Analyze)
  onClose: () => void;
}) {
  const [log, setLog] = useState<AiInteraction[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    analysisClient
      .aiLog(projectId)
      .then((l) => alive && setLog(l))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [projectId, refreshKey]);

  const rows = log ? [...log].reverse() : [];

  return (
    <aside className="ailog" aria-label="AI exchange log">
      <div className="ailog__head">
        <span className="ailog__title">AI exchange log</span>
        <button className="ailog__close" onClick={onClose} aria-label="Close log">×</button>
      </div>

      {error && <p className="ailog__error">{error}</p>}
      {log && rows.length === 0 && (
        <p className="ailog__empty">No AI calls yet. Click “Analyze requirements with AI”.</p>
      )}

      {rows.map((x, i) => (
        <div className="ailog__item" key={i}>
          <div className="ailog__meta">
            <span className={`ailog__prov ailog__prov--${x.provider}`}>{x.provider}</span>
            <span>{x.operation}</span>
            <span className="ailog__time">{new Date(x.at).toLocaleTimeString()}</span>
          </div>
          <div className="ailog__stats">
            in {x.inputChars} chars · out {x.outputItems} items
            {x.injectionAttempts > 0 && (
              <span className="ailog__warn"> · {x.injectionAttempts} injection attempt(s) blocked</span>
            )}
          </div>

          <div className="ailog__block">
            <div className="ailog__k ailog__k--out">→ Request (sent to OpenAI)</div>
            <pre className="ailog__pre">{x.request || "—"}</pre>
          </div>
          <div className="ailog__block">
            <div className="ailog__k ailog__k--in">← Response (received)</div>
            <pre className="ailog__pre">{x.response || "—"}</pre>
          </div>
        </div>
      ))}
    </aside>
  );
}
