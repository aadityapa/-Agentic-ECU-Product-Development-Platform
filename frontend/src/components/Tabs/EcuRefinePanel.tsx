import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import type { EcuRefinement } from "../../types/ecuBuild";
import { ecuBuildClient } from "../../api/ecuBuildClient";
import { AiProgress } from "../AiProgress";

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

// Stage 3 — once the top-level profile is confirmed, the AI turns the SELECTED
// elements into concrete per-segment parameters (e.g. CAN → channels + baud
// rate). Every segment has a manual box. The AI call is cancelled if the user
// navigates away, so loading stops on page switch.
export function EcuRefinePanel({
  project,
  startEnabled,
  onConfirmedChange,
}: {
  project: Project;
  startEnabled: boolean;
  onConfirmedChange?: (confirmed: boolean) => void;
}) {
  const [ref, setRef] = useState<EcuRefinement | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onConfirmedChange?.(!!ref?.confirmed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref?.confirmed]);

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    setLoading(true);
    ecuBuildClient
      .getRefinement(project.id)
      .then(async (existing) => {
        if (!alive) return;
        if (existing) {
          setRef(existing);
          setLoading(false);
          return;
        }
        if (!startEnabled) {
          setLoading(false);
          return;
        }
        try {
          const built = await ecuBuildClient.refine(project.id, ctrl.signal);
          if (alive) setRef(built);
        } catch (e) {
          if (!alive || isAbort(e)) return;
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          if (alive) setLoading(false);
        }
      })
      .catch((e) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, startEnabled]);

  const patch = (segId: string, fieldId: string, value: unknown) =>
    setRef((prev) =>
      prev
        ? {
            ...prev,
            segments: prev.segments.map((s) =>
              s.id !== segId
                ? s
                : { ...s, fields: s.fields.map((f) => (f.id !== fieldId ? f : { ...f, value })) },
            ),
          }
        : prev,
    );

  const setNote = (segId: string, note: string) =>
    setRef((prev) =>
      prev
        ? { ...prev, segments: prev.segments.map((s) => (s.id !== segId ? s : { ...s, manualNote: note })) }
        : prev,
    );

  const save = async (confirm: boolean) => {
    if (!ref) return;
    setBusy(true);
    setError(null);
    const segments = ref.segments.map((s) => ({
      id: s.id,
      manualNote: s.manualNote,
      fields: Object.fromEntries(s.fields.map((f) => [f.id, f.value ?? null])),
    }));
    try {
      setRef(await ecuBuildClient.saveRefinement(project.id, segments, confirm));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!startEnabled && !ref) return null;
  if (error) return <p className="an__error">{error}</p>;
  if (loading && !ref)
    return (
      <div className="ecub">
        <AiProgress label="Generating the detailed classification…" expectedMs={40000} />
      </div>
    );
  if (!ref) return null;

  return (
    <div className="ecub">
      <div className="ecub__head">
        <span className="an__label">
          <span aria-hidden>✦</span> Segment details — {ref.ecuType}
          {ref.confirmed && <span className="chip chip--ok">confirmed</span>}
        </span>
        <div className="ecub__actions">
          {saved && <span className="chip chip--ok">Saved</span>}
          <button className="btn" onClick={() => save(false)} disabled={busy}>Save</button>
          <button className="btn btn--primary" onClick={() => save(true)} disabled={busy}>
            {busy ? "Working…" : "Confirm details"}
          </button>
        </div>
      </div>
      <p className="ecub__hint">
        Concrete parameters for what you selected. Fill or adjust each field; every
        section has a manual box for anything not listed.
      </p>

      {ref.segments.map((seg) => (
        <fieldset key={seg.id} className="ecub__cat">
          <legend>{seg.label}</legend>
          <div className="rf__grid">
            {seg.fields.map((f) => (
              <label key={f.id} className="rf__field">
                <span className="rf__label">
                  {f.label}
                  {f.unit ? ` (${f.unit})` : ""}
                </span>
                {f.type === "boolean" ? (
                  <input
                    type="checkbox"
                    checked={!!f.value}
                    onChange={(e) => patch(seg.id, f.id, e.target.checked)}
                  />
                ) : f.type === "select" ? (
                  <select
                    className="field__input"
                    value={(f.value as string) ?? ""}
                    onChange={(e) => patch(seg.id, f.id, e.target.value)}
                  >
                    <option value="">—</option>
                    {f.options.map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="field__input"
                    type={f.type === "number" ? "number" : "text"}
                    value={(f.value as string | number) ?? ""}
                    onChange={(e) =>
                      patch(seg.id, f.id, f.type === "number" ? Number(e.target.value) : e.target.value)
                    }
                  />
                )}
                {f.rationale && <span className="rf__why">{f.rationale}</span>}
              </label>
            ))}
          </div>
          <textarea
            className="ecub__note"
            placeholder={`Add anything else for ${seg.label.toLowerCase()} (not in the fields)…`}
            value={seg.manualNote}
            onChange={(e) => setNote(seg.id, e.target.value)}
          />
        </fieldset>
      ))}
    </div>
  );
}
