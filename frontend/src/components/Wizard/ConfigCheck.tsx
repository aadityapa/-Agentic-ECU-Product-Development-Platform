import { useEffect, useState } from "react";
import type { Finding, Verification } from "../../api/kstackVerify";
import { ClockPlanView, type ClockPlan } from "./ClockPlanView";
import { KStackVerifyReport } from "./KStackVerifyReport";

// Right after the project is made: the hardware modules of its configuration (Port, Dio, Adc, IoHwAb,
// Mcu and the clock references) against the requirement of every signal. What is certain is
// corrected in the project's files at once; what is not is listed, and comes up in a window.

type Answer = { status: number; body?: { checked: number; findings: (Finding & { fix?: unknown })[]; clockPlan?: ClockPlan } };
// one run per project at a time: a second screen (or React's double start) waits for the same answer
const running = new Map<string, Promise<Answer>>();
function checkOnce(projectId: string, again: boolean): Promise<Answer> {
  const cur = running.get(projectId);
  if (cur && !again) return cur;
  const p = fetch(`/api/projects/${projectId}/workspace/verify-hardware`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fix: true }),
  }).then(async (r) => ({ status: r.status, body: r.ok ? await r.json() : undefined }))
    .finally(() => setTimeout(() => { if (running.get(projectId) === p) running.delete(projectId); }, 2000));
  running.set(projectId, p);
  return p;
}

export function ConfigCheck({ projectId }: { projectId: string }) {
  const [state, setState] = useState<"busy" | "done" | "none" | "failed">("busy");
  const [result, setResult] = useState<Verification | null>(null);
  const [clock, setClock] = useState<ClockPlan | null>(null);
  const [error, setError] = useState("");

  const run = async (again = false) => {
    setState("busy");
    try {
      const r = await checkOnce(projectId, again);
      if (r.status === 404) { setState("none"); return; }
      if (!r.body) throw new Error(`AI Studio answered ${r.status}`);
      const out = r.body;
      const order = { error: 0, refused: 1, warning: 2, fixed: 3 } as const;
      const findings = out.findings.map(({ fix: _fix, ...f }) => f)
        .sort((a, b) => order[a.severity] - order[b.severity] || a.module.localeCompare(b.module) || a.item.localeCompare(b.item));
      setResult({ checked: out.checked, findings });
      setClock(out.clockPlan ?? null);
      setState("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState("failed");
    }
  };
  useEffect(() => { void run(); }, [projectId]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (state === "none") return null;
  return (
    <div className="wiz__note" role="group" aria-label="Configuration against the requirements">
      {state === "busy" && <p className="wiz__hint" role="status">Checking Port, Dio, Adc, IoHwAb, Mcu and the clock references against the requirement of every signal…</p>}
      {state === "failed" && (
        <p className="wiz__error" role="alert">
          The configuration could not be checked: {error}. <button type="button" className="btn btn--sm" onClick={() => void run(true)}>Check again</button>
        </p>
      )}
      {state === "done" && result && (
        <>
          <KStackVerifyReport result={result} finished title="Configuration against the requirements" />
          {clock && <ClockPlanView key={JSON.stringify(clock).length} plan={clock} projectId={projectId} />}
          <div className="made__actions"><button type="button" className="btn btn--sm" onClick={() => void run(true)}>Check again</button></div>
        </>
      )}
    </div>
  );
}
