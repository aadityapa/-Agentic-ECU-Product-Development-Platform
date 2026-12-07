import type { Project, ProjectStatus } from "../types/project";
import { kstackProjectOf } from "../api/kstackAgent";
import { requestSync } from "../api/kstackSync";
import { SignedInUser } from "./UserMenu";

const STATUS_LABEL: Record<ProjectStatus, string> = {
  draft: "Draft",
  analyzing: "Analyzing",
  in_progress: "In Progress",
  validated: "Validated",
  error: "Error",
};

export function TitleBar({ project, onOpenTab }: { project: Project | null; onOpenTab?: (tab: string) => void }) {
  // only when this project was pushed to K-Stack on this PC: there is something to read back
  const pushed = !!project && !!kstackProjectOf(project.id);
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
      {project && pushed && (
        <button type="button" className="btn btn--sm titlebar__sync" title="Read the project back from K-Stack, show your edits there and refresh the error list"
          onClick={() => { onOpenTab?.("dashboard"); requestSync(project.id); }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5" /><path d="M3 21v-5h5" />
          </svg>
          Sync from K-Stack
        </button>
      )}
      <div className="titlebar__user"><SignedInUser /></div>
    </header>
  );
}
