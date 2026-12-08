import type { Project, ProjectStatus } from "../types/project";
import { kstackProjectOf } from "../api/kstackAgent";
import { requestSync } from "../api/kstackSync";
import { SignedInUser } from "./UserMenu";
import { KarnexLogo } from "./KarnexLogo";

const STATUS_LABEL: Record<ProjectStatus, string> = {
  draft: "Draft",
  analyzing: "Analyzing",
  in_progress: "In Progress",
  validated: "Validated",
  error: "Error",
};

interface Props {
  project: Project | null;
  onOpenTab?: (tab: string) => void;
  /** closes the project: back to Start here and My projects */
  onBack?: () => void;
  /** the studio is working on something (was in the old notification bar) */
  busy?: boolean;
  /** the last request that failed, until dismissed (was in the old notification bar) */
  error?: string | null;
  onDismissError?: () => void;
}

// The one bar above a project: back to My projects, the project's name, status and ECU, what is going on,
// Sync from K-Stack, and the signed-in user. The File / Project menus, the Ready / Validation bar and the
// workflow stage bar are gone (engineer, 2026-12-07): the phase tabs below carry the navigation and progress.
export function TitleBar({ project, onOpenTab, onBack, busy, error, onDismissError }: Props) {
  // only when this project was pushed to K-Stack on this PC: there is something to read back
  const pushed = !!project && !!kstackProjectOf(project.id);
  return (
    <header className="titlebar">
      {onBack && (
        <button type="button" className="btn btn--sm titlebar__back" onClick={onBack} title="Close the project and go back to Start here">
          ‹ My projects
        </button>
      )}
      {onBack ? (
        <button type="button" className="titlebar__brand" onClick={onBack} title="Home: Start here and your projects">
          <KarnexLogo />
          <span className="titlebar__product" aria-hidden="true">AI Studio</span>
        </button>
      ) : (
        <div className="titlebar__brand">
          <KarnexLogo />
          <span className="titlebar__product" aria-hidden="true">AI Studio</span>
        </div>
      )}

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
      {(busy || error) && (
        <div className="titlebar__state">
          {busy && <span className="chip chip--busy">Working…</span>}
          {error && (
            <span className="chip chip--error" role="alert">
              {error}
              <button type="button" className="chip__close" onClick={onDismissError} aria-label="Dismiss">×</button>
            </span>
          )}
        </div>
      )}
      {project && pushed && (
        <button type="button" className="btn btn--sm titlebar__sync" title="Read the project back from K-Stack, show your edits there and refresh the error list"
          onClick={() => { onOpenTab?.("kstack"); requestSync(project.id); }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5" /><path d="M3 21v-5h5" />
          </svg>
          Sync from K-Stack
        </button>
      )}
      {onBack && (
        <button type="button" className="btn btn--sm titlebar__home" onClick={onBack} title="Home: Start here and your projects">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M10 21v-6h4v6" />
          </svg>
          Home
        </button>
      )}
      <div className="titlebar__user"><SignedInUser /></div>
    </header>
  );
}
