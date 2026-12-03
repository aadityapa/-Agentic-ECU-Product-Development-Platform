import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import type { Architecture } from "../../types/architecture";
import { architectureClient } from "../../api/architectureClient";
import { useProject } from "../../state/projectStore";

// Phase 9 architecture proposal. Generation is gated on requirement approval
// (Phase 8) and the architecture itself needs approval before configuration
// and code generation (rule 6).
export function ArchitecturePanel({ project }: { project: Project }) {
  const { refreshProject } = useProject();
  const [arch, setArch] = useState<Architecture | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    architectureClient
      .get(project.id)
      .then(setArch)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [project.id]);

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      setArch(await architectureClient.generate(project.id));
      await refreshProject();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    setBusy(true);
    try {
      setArch(await architectureClient.approve(project.id));
      await refreshProject();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const views: [string, keyof Architecture][] = [
    ["System context", "systemContext"],
    ["SW/HW boundary", "swBoundary"],
    ["Communication", "communicationArch"],
    ["Diagnostics", "diagnosticArch"],
    ["Memory", "memoryArch"],
    ["Mode management", "modeArch"],
    ["Safety", "safetyArch"],
    ["Security", "securityArch"],
    ["Boot & update", "bootArch"],
    ["Deployment", "deploymentArch"],
  ];

  return (
    <div className="arch">
      <div className="arch__head">
        <div>
          <h2 className="arch__title">ECU architecture</h2>
          <p className="arch__sub">
            {arch
              ? `${arch.swcs.length} SWCs · ${arch.bsw.length} BSW · ${arch.mcal.length} MCAL`
              : "Generate after requirements are approved."}
          </p>
        </div>
        <div className="arch__actions">
          {arch && (
            <span className={`appr appr--${arch.approvalStatus}`}>{arch.approvalStatus}</span>
          )}
          {!arch ? (
            <button className="btn btn--primary" onClick={generate} disabled={busy}>
              {busy ? "Generating…" : "Generate architecture"}
            </button>
          ) : arch.approvalStatus === "draft" ? (
            <>
              <button className="btn" onClick={generate} disabled={busy}>Regenerate</button>
              <button className="btn btn--primary" onClick={approve} disabled={busy}>
                Approve architecture
              </button>
            </>
          ) : null}
        </div>
      </div>

      {error && <p className="arch__error" role="alert">{error}</p>}
      {!arch && !error && (
        <p className="arch__empty">
          No architecture yet. Approve the generated requirements first, then generate.
        </p>
      )}

      {arch && (
        <>
          <div className="arch__views">
            {views.map(([label, key]) => (
              <div key={label} className="arch__view">
                <span className="arch__view-label">{label}</span>
                <p className="arch__view-text">{String(arch[key]) || "—"}</p>
              </div>
            ))}
          </div>

          <h3 className="arch__h3">Open decisions & trade-offs</h3>
          <div className="arch__decisions">
            {arch.decisions.map((d) => (
              <div key={d.topic} className="decision">
                <div className="decision__top">
                  <span className="decision__topic">{d.topic}</span>
                  <span className={`decision__state ${d.open ? "is-open" : "is-closed"}`}>
                    {d.open ? "open" : "decided"}
                  </span>
                </div>
                <p className="decision__rec">→ {d.recommendation}</p>
                {d.alternatives.length > 0 && (
                  <p className="decision__alt">alternatives: {d.alternatives.join(", ")}</p>
                )}
                {d.tradeoff && <p className="decision__meta">trade-off: {d.tradeoff}</p>}
                {d.risk && <p className="decision__meta decision__risk">risk: {d.risk}</p>}
              </div>
            ))}
          </div>

          <h3 className="arch__h3">Risks</h3>
          <ul className="arch__risks">
            {arch.risks.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
