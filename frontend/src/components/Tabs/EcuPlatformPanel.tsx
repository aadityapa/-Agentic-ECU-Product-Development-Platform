import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import type { PlatformRecommendation, PlatformOption, L1Requirement } from "../../types/ecuBuild";
import { ecuBuildClient } from "../../api/ecuBuildClient";
import { AiProgress } from "../AiProgress";

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

// Stage 4 — the AI recommends controller/SoC + toolchain and drafts the Level-1
// (system) requirements. The engineer can edit each L1, add their own, and save.
// The AI call is cancelled if the user navigates away, so loading stops on page
// switch.
export function EcuPlatformPanel({
  project,
  startEnabled,
  onConfirmedChange,
}: {
  project: Project;
  startEnabled: boolean;
  onConfirmedChange?: (confirmed: boolean) => void;
}) {
  const [plat, setPlat] = useState<PlatformRecommendation | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onConfirmedChange?.(!!plat?.confirmed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plat?.confirmed]);

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    setLoading(true);
    ecuBuildClient
      .getPlatform(project.id)
      .then(async (existing) => {
        if (!alive) return;
        if (existing) {
          setPlat(existing);
          setLoading(false);
          return;
        }
        if (!startEnabled) {
          setLoading(false);
          return;
        }
        try {
          const built = await ecuBuildClient.platform(project.id, ctrl.signal);
          if (alive) setPlat(built);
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

  const toggle = (id: string, selected: boolean) =>
    setPlat((prev) =>
      prev
        ? {
            ...prev,
            controllers: prev.controllers.map((o) => (o.id !== id ? o : { ...o, selected })),
            toolchain: prev.toolchain.map((o) => (o.id !== id ? o : { ...o, selected })),
          }
        : prev,
    );

  const setNote = (note: string) => setPlat((prev) => (prev ? { ...prev, manualNote: note } : prev));

  const patchL1 = (id: string, patch: Partial<L1Requirement>) =>
    setPlat((prev) =>
      prev
        ? { ...prev, l1Requirements: prev.l1Requirements.map((r) => (r.id !== id ? r : { ...r, ...patch })) }
        : prev,
    );

  const removeL1 = (id: string) =>
    setPlat((prev) =>
      prev ? { ...prev, l1Requirements: prev.l1Requirements.filter((r) => r.id !== id) } : prev,
    );

  const addL1 = () =>
    setPlat((prev) =>
      prev
        ? {
            ...prev,
            l1Requirements: [
              ...prev.l1Requirements,
              { id: `new-${Date.now()}`, text: "", category: "functional" },
            ],
          }
        : prev,
    );

  const save = async (confirm: boolean) => {
    if (!plat) return;
    setBusy(true);
    setError(null);
    const options = [...plat.controllers, ...plat.toolchain].map((o) => ({ id: o.id, selected: o.selected }));
    const l1 = plat.l1Requirements
      .filter((r) => r.text.trim())
      .map((r) => ({ id: r.id.startsWith("new-") ? undefined : r.id, text: r.text.trim(), category: r.category ?? null }));
    try {
      setPlat(await ecuBuildClient.savePlatform(project.id, options, plat.manualNote, confirm, l1));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!startEnabled && !plat) return null;
  if (error) return <p className="an__error">{error}</p>;
  if (loading && !plat)
    return (
      <div className="ecub">
        <AiProgress label="Recommending platform, toolchain and L1 requirements…" expectedMs={40000} />
      </div>
    );
  if (!plat) return null;

  return (
    <div className="ecub">
      <div className="ecub__head">
        <span className="an__label">
          <span aria-hidden>✦</span> Platform &amp; L1 requirements — {plat.ecuType}
          {plat.confirmed && <span className="chip chip--ok">confirmed</span>}
        </span>
        <div className="ecub__actions">
          {saved && <span className="chip chip--ok">Saved</span>}
          <button className="btn" onClick={() => save(false)} disabled={busy}>Save</button>
          <button className="btn btn--primary" onClick={() => save(true)} disabled={busy}>
            {busy ? "Working…" : "Confirm platform"}
          </button>
        </div>
      </div>

      <OptionGroup label="Controller / SoC" options={plat.controllers} onToggle={toggle} />
      <OptionGroup label="Toolchain" options={plat.toolchain} onToggle={toggle} />

      <textarea
        className="ecub__note"
        placeholder="Add your own controller/toolchain or constraints not listed…"
        value={plat.manualNote}
        onChange={(e) => setNote(e.target.value)}
      />

      <div className="l1">
        <div className="l1__head">
          <span className="an__label">Level-1 requirements ({plat.l1Requirements.length})</span>
          <button className="btn btn--sm" onClick={addL1} disabled={busy}>+ Add requirement</button>
        </div>
        <p className="ecub__hint">Edit any requirement, add your own, or remove ones that don't apply — your changes are saved.</p>
        <ul className="l1__list">
          {plat.l1Requirements.map((r) => (
            <li key={r.id} className="l1__item">
              <div className="l1__top">
                <span className="l1__id">{r.id.startsWith("new-") ? "new" : r.id}</span>
                <input
                  className="l1__cat-input"
                  value={r.category ?? ""}
                  placeholder="category"
                  onChange={(e) => patchL1(r.id, { category: e.target.value })}
                />
                <button className="l1__del" title="Remove" aria-label="Remove requirement" onClick={() => removeL1(r.id)}>×</button>
              </div>
              <textarea
                className="l1__text-input"
                value={r.text}
                placeholder="Write the requirement…"
                onChange={(e) => patchL1(r.id, { text: e.target.value })}
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function OptionGroup({
  label,
  options,
  onToggle,
}: {
  label: string;
  options: PlatformOption[];
  onToggle: (id: string, selected: boolean) => void;
}) {
  if (options.length === 0) return null;
  return (
    <fieldset className="ecub__cat">
      <legend>{label}</legend>
      <div className="ecub__items">
        {options.map((o) => (
          <div key={o.id} className={`ecub__item ${o.selected ? "is-sel" : ""}`}>
            <label className="ecub__pick">
              <input type="checkbox" checked={o.selected} onChange={(e) => onToggle(o.id, e.target.checked)} />
              <span className="ecub__name">
                {o.name}
                {o.kind && o.kind !== "controller" && <span className="ecub__opt">{o.kind}</span>}
                {!o.recommended && <span className="ecub__opt">optional</span>}
              </span>
            </label>
            {o.detail && <span className="ecub__detail-ro">{o.detail}</span>}
            {o.rationale && <span className="ecub__why">{o.rationale}</span>}
          </div>
        ))}
      </div>
    </fieldset>
  );
}
