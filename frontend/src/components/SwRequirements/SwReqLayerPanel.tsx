// K-Stack stage: the application layer the approved software requirements give (KARNEX, 2026-12-08: "Fix the GAP that
// AI Studio should read the SWE requirement and based on it update the KSTACK Application layer and runnables and port
// interfaces"). Read from the auto-configuration plan the K-Stack agent and the K-Stack project use
// (GET /workspace/autoconfig → swRequirements; app/generate/kstack_swreq.py).

import { useEffect, useState } from "react";

export interface SwReqLayer {
  used: number; total: number; note: string;
  swcs: {
    swc: string; added: boolean; requirements: string[]; dem: string[];
    runnables: { name: string; periodMs: number; requirements: string[] }[];
    ports: { name: string; direction: "provide" | "require"; via: string; requirements: string[] }[];
  }[];
  findings: { level: string; swc: string; port: string; text: string }[];
}

export function SwReqLayerPanel({ projectId, onOpenTab }: { projectId: string; onOpenTab?: (tab: string) => void }) {
  const [layer, setLayer] = useState<SwReqLayer | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/projects/${encodeURIComponent(projectId)}/workspace/autoconfig`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => { if (alive && b && b.swRequirements) setLayer(b.swRequirements as SwReqLayer); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [projectId]);
  if (!layer) return null;
  const issues = layer.findings.filter((f) => f.level !== "info");
  return (
    <section className="ssa-card swr-layer" aria-label="Application layer from the software requirements">
      <div className="ssa-card__head">
        <h3>Application layer from the software requirements</h3>
        <span className="ssa-src">{layer.used} of {layer.total} software requirements approved</span>
        <span className="ssa-grow" />
        {onOpenTab && <button type="button" className="ssa-btn ssa-btn--sm" onClick={() => onOpenTab("swreq")}>Open Software requirements</button>}
      </div>
      {!layer.swcs.length ? <p className="ssa-src swr-layer__note" role="status">{layer.note}</p> : (
        <>
          <p className="ssa-src swr-layer__note">
            The SWCs below get their runnables and ports from their approved software requirements when K-Stack is configured
            (the K-Stack project and the K-Stack agent's push). Other SWCs stay as the features plan them.
          </p>
          <table className="swr-ports" aria-label="SWCs from the software requirements">
            <thead><tr><th>SWC</th><th>Runnables</th><th>Ports</th><th>Dem events</th></tr></thead>
            <tbody>
              {layer.swcs.map((s) => (
                <tr key={s.swc}>
                  <td><b className="ssa-mono">{s.swc}</b>{s.added && <span className="ssa-pill is-acc">new SWC</span>}
                    <div className="ssa-src">{s.requirements.join(", ")}</div></td>
                  <td>{s.runnables.length ? s.runnables.map((r) => (
                    <div key={r.name}><span className="ssa-mono">{r.name}</span> · {r.periodMs} ms <span className="ssa-src">({r.requirements.join(", ")})</span></div>
                  )) : <span className="ssa-src">as planned</span>}</td>
                  <td>{s.ports.map((p) => (
                    <div key={`${p.direction}-${p.name}`}><span className="ssa-mono">{p.name}</span> · {p.direction} · {p.via}
                      {p.requirements.length ? <span className="ssa-src"> ({p.requirements.join(", ")})</span> : <span className="ssa-src"> (not traced)</span>}</div>
                  ))}</td>
                  <td>{s.dem.length ? s.dem.join("; ") : <span className="ssa-src">none</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {issues.length > 0 && (
        <ul className="swr-layer__issues" aria-label="Software requirement findings">
          {issues.map((f, i) => <li key={i} className={f.level === "error" ? "ssa-error" : "ssa-src"}>{f.swc}{f.port ? ` / ${f.port}` : ""}: {f.text}</li>)}
        </ul>
      )}
    </section>
  );
}
