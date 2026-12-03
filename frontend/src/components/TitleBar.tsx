import type { Project, ProjectStatus } from "../types/project";

const STATUS_LABEL: Record<ProjectStatus, string> = {
  draft: "Draft",
  analyzing: "Analyzing",
  in_progress: "In Progress",
  validated: "Validated",
  error: "Error",
};

export function TitleBar({ project }: { project: Project | null }) {
  return (
    <header className="titlebar">
      <div className="titlebar__brand">
        <span className="titlebar__logo" aria-hidden>▚</span>
        <span className="titlebar__title">KARNEX AI Studio</span>
      </div>

      <div className="titlebar__meta">
        <div className="titlebar__field">
          <span className="titlebar__label">Project</span>
          <span className="titlebar__value" data-testid="project-name">
            {project ? project.name : "— none —"}
          </span>
        </div>

        <div className="titlebar__field">
          <span className="titlebar__label">Status</span>
          {project ? (
            <span
              className={`badge badge--${project.status}`}
              data-testid="project-status"
            >
              {STATUS_LABEL[project.status]}
            </span>
          ) : (
            <span className="titlebar__value">—</span>
          )}
        </div>

        <div className="titlebar__field">
          <span className="titlebar__label">ECU Type</span>
          <span className="titlebar__value" data-testid="project-ecu-type">
            {project?.ecuType ?? "Not identified"}
          </span>
        </div>
      </div>
    </header>
  );
}
