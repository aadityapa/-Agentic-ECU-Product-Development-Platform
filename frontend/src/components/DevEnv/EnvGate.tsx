import { useEffect, useState, type ReactNode } from "react";
import { devEnvClient, type EnvStatus } from "../../api/devEnvClient";

// IDE & Workspace and Build wait until the project's development environment is set up (KARNEX, 2026-12-08:
// "configure very first time and option to modify it later too but not bounded for each iteration").
// An older server without the status answers an error: the screen is shown as before.
export function EnvGate({ projectId, open, children }: { projectId: string; open: (id: string) => void; children: ReactNode }) {
  const [st, setSt] = useState<EnvStatus | "unknown" | null>(null);
  useEffect(() => {
    let alive = true;
    setSt(null);
    devEnvClient.status(projectId).then((s) => alive && setSt(s)).catch(() => alive && setSt("unknown"));
    return () => { alive = false; };
  }, [projectId]);
  if (st === null) return <p className="ph-note">Checking the development environment…</p>;
  if (st === "unknown" || st.configured) return <>{children}</>;
  return (
    <section className="ph-new" data-testid="env-gate">
      <h2 className="ph-new__title">Set up the development environment first</h2>
      <p className="ph-new__desc">This project's K-Stack, IDE and compiler are not set up yet. Set them once in Development Environment Setup, the first Software Design stage;
        you can change them later when a tool changes.</p>
      <button type="button" className="btn btn--primary" onClick={() => open("devenv")}>Set up development environment</button>
    </section>
  );
}
