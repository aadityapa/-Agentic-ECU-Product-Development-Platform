import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import type { EcuExpansion } from "../../types/ecuBuild";
import { ecuBuildClient } from "../../api/ecuBuildClient";
import { AiProgress } from "../AiProgress";

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

// Top-level ECU profile (dashboard). As soon as the ECU is confirmed, the AI
// proposes the TOP-LEVEL profile — safety (ASIL), communication/network,
// diagnostics, sensors, inputs, outputs, features, and anything else relevant.
// Top-level only: the deeper technical detail is generated on the Clarifications
// page once this profile is confirmed. The AI call is cancelled if the user
// navigates away, so loading stops on page switch.
export function EcuBuildPanel({
  project,
  autoDetails,
  onConfirmedChange,
}: {
  project: Project;
  autoDetails?: string;
  onConfirmedChange?: (confirmed: boolean) => void;
}) {
  const [exp, setExp] = useState<EcuExpansion | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (exp) onConfirmedChange?.(!!exp.confirmed);   // only once the profile is read: no flicker of the steps after it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exp?.confirmed, !!exp]);

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    setLoading(true);
    ecuBuildClient
      .get(project.id)
      .then(async (existing) => {
        if (!alive) return;
        if (existing) {
          setExp(existing);
          setLoading(false);
          return;
        }
        try {
          const built = await ecuBuildClient.expand(project.id, autoDetails, ctrl.signal);
          if (alive) setExp(built);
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
  }, [project.id]);

  const toggle = (catId: string, itemId: string, selected: boolean) =>
    setExp((prev) =>
      prev
        ? {
            ...prev,
            categories: prev.categories.map((c) =>
              c.id !== catId
                ? c
                : { ...c, items: c.items.map((i) => (i.id !== itemId ? i : { ...i, selected })) },
            ),
          }
        : prev,
    );

  const setNote = (catId: string, note: string) =>
    setExp((prev) =>
      prev
        ? { ...prev, categories: prev.categories.map((c) => (c.id !== catId ? c : { ...c, manualNote: note })) }
        : prev,
    );

  const rebuild = async () => {
    setBusy(true);
    setError(null);
    setLoading(true);
    try {
      setExp(await ecuBuildClient.expand(project.id, autoDetails));
      setSaved(false);
    } catch (e) {
      if (!isAbort(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setLoading(false);
    }
  };

  const save = async (confirm: boolean) => {
    if (!exp) return;
    setBusy(true);
    setError(null);
    const categories = exp.categories.map((c) => ({
      id: c.id,
      manualNote: c.manualNote,
      items: c.items.map((i) => ({ id: i.id, selected: i.selected })),
    }));
    try {
      setExp(await ecuBuildClient.select(project.id, categories, confirm));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="an__error">{error}</p>;
  if (loading && !exp)
    return (
      <div className="ecub">
        <AiProgress label="Generating the top-level ECU profile…" expectedMs={25000} />
      </div>
    );
  if (!exp) return null;

  return (
    <div className="ecub">
      <div className="ecub__head">
        <span className="an__label">
          <span aria-hidden>✦</span> Top-level ECU profile — {exp.ecuType}
          {exp.confirmed && <span className="chip chip--ok">confirmed</span>}
        </span>
        <div className="ecub__actions">
          {saved && <span className="chip chip--ok">Saved</span>}
          <button className="btn" onClick={rebuild} disabled={busy}>Rebuild with AI</button>
          <button className="btn" onClick={() => save(false)} disabled={busy}>Save</button>
          <button className="btn btn--primary" onClick={() => save(true)} disabled={busy}>
            {busy ? "Working…" : "Confirm profile"}
          </button>
        </div>
      </div>
      <p className="ecub__hint">
        Top-level items the AI recommends for this ECU. Select what applies or add
        your own in each section. After you confirm, the detailed technical
        breakdown is generated from it (step 2).
      </p>

      {exp.categories.map((cat) => (
        <fieldset key={cat.id} className="ecub__cat">
          <legend>{cat.label}</legend>
          <div className="tl__items">
            {cat.items.map((it) => (
              <label key={it.id} className={`tl__chip ${it.selected ? "is-sel" : ""}`} title={it.rationale ?? undefined}>
                <input
                  type="checkbox"
                  checked={it.selected}
                  onChange={(e) => toggle(cat.id, it.id, e.target.checked)}
                />
                <span className="tl__name">{it.name}</span>
                {!it.recommended && <span className="ecub__opt">optional</span>}
              </label>
            ))}
          </div>
          <input
            className="ecub__note"
            placeholder={`Add anything else for ${cat.label.toLowerCase()}…`}
            value={cat.manualNote}
            onChange={(e) => setNote(cat.id, e.target.value)}
          />
        </fieldset>
      ))}
    </div>
  );
}
