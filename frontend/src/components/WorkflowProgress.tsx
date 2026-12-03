import type { Project, WorkflowStageState } from "../types/project";

const DOT: Record<WorkflowStageState, string> = {
  pending: "○",
  active: "◉",
  done: "●",
  blocked: "⊘",
};

export function WorkflowProgress({ project }: { project: Project | null }) {
  if (!project) return null;

  const done = project.workflow.filter((s) => s.state === "done").length;
  const total = project.workflow.length;
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);

  return (
    <section className="workflow" aria-label="Workflow progress">
      <div className="workflow__bar" role="progressbar" aria-valuenow={pct}
           aria-valuemin={0} aria-valuemax={100}>
        <div className="workflow__fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="workflow__stages" data-testid="workflow-stages">
        {project.workflow.map((s) => (
          <span
            key={s.id}
            className={`workflow__stage workflow__stage--${s.state}`}
            title={`${s.label}: ${s.state}`}
          >
            <span className="workflow__dot" aria-hidden>{DOT[s.state]}</span>
            {s.label}
          </span>
        ))}
      </div>
      <span className="workflow__pct">{pct}%</span>
    </section>
  );
}
