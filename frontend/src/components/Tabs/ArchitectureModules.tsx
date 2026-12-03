import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import type { Architecture } from "../../types/architecture";
import { architectureClient } from "../../api/architectureClient";

// Renders the SWC, BSW or MCAL view of the generated architecture.
export function ArchitectureModules({
  project,
  view,
}: {
  project: Project;
  view: "swc" | "bsw" | "mcal";
}) {
  const [arch, setArch] = useState<Architecture | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    architectureClient
      .get(project.id)
      .then(setArch)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [project.id]);

  if (error) return <p className="arch__error">{error}</p>;
  if (!arch)
    return (
      <p className="arch__empty">
        No architecture yet. Generate it from the Architecture tab.
      </p>
    );

  if (view === "swc") {
    return (
      <div className="mods">
        <h2 className="mods__title">Software components ({arch.swcs.length})</h2>
        <ul className="mods__list">
          {arch.swcs.map((s) => (
            <li key={s.id} className="swc">
              <button className="swc__row" onClick={() => setOpenId(openId === s.id ? null : s.id)}>
                <span className="swc__id">{s.id}</span>
                <span className="swc__name">{s.name}</span>
                <span className="swc__timing">{s.timing}</span>
              </button>
              {openId === s.id && (
                <div className="swc__detail">
                  <p className="swc__purpose">{s.purpose}</p>
                  <Row label="Responsibilities" items={s.responsibilities} />
                  <Row label="Provided" items={s.providedInterfaces} />
                  <Row label="Required" items={s.requiredInterfaces} />
                  <Row label="Runnables" items={s.runnables.map((r) => `${r.name} (${r.period_ms ?? "?"} ms)`)} />
                  <Row label="Data elements" items={s.dataElements} />
                  <Row label="Traces to" items={s.requirementIds} />
                  <p className="swc__meta">Safety: {s.safetyClass} · {s.resourceEstimate}</p>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const modules = view === "bsw" ? arch.bsw : arch.mcal;
  const cats = Array.from(new Set(modules.map((m) => m.category)));
  return (
    <div className="mods">
      <h2 className="mods__title">
        {view === "bsw" ? "Basic Software" : "MCAL drivers"} ({modules.length})
      </h2>
      {cats.map((c) => (
        <div key={c} className="modcat">
          <div className="modcat__label">{c}</div>
          <div className="modcat__grid">
            {modules
              .filter((m) => m.category === c)
              .map((m) => (
                <div key={m.name} className="module" title={m.rationale}>
                  <span className="module__name">{m.name}</span>
                  <span className="module__why">{m.rationale}</span>
                </div>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Row({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="swc__field">
      <span className="swc__field-label">{label}</span>
      <span className="swc__field-value">{items.join(", ")}</span>
    </div>
  );
}
