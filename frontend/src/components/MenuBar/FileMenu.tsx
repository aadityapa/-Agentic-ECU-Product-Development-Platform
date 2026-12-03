import { useProject } from "../../state/projectStore";

interface Props {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onNewProject: () => void;
  onOpenProject: () => void;
}

// File menu. Items that require an open project are disabled otherwise.
// Actual Save/Import/Export wiring arrives with the phases that own them;
// Phase 1 provides the structure + enable/disable logic.
export function FileMenu({ open, onToggle, onClose, onNewProject, onOpenProject }: Props) {
  const { project, closeProject } = useProject();
  const hasProject = !!project;

  const item = (
    label: string,
    onClick: (() => void) | null,
    enabled = true,
  ) => (
    <button
      className="menu__item"
      disabled={!enabled}
      onClick={() => {
        onClose();
        onClick?.();
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="menu">
      <button className={`menu__button ${open ? "is-open" : ""}`} onClick={onToggle}>
        File
      </button>
      {open && (
        <div className="menu__dropdown" role="menu" data-testid="file-menu">
          {item("New Project", onNewProject)}
          {item("Open Project", onOpenProject)}
          <div className="menu__sep" />
          {item("Save", null, hasProject)}
          {item("Save As…", null, hasProject)}
          {item("Close Project", () => void closeProject(), hasProject)}
          <div className="menu__sep" />
          {item("Import", null, hasProject)}
          {item("Export", null, hasProject)}
          <div className="menu__sep" />
          {item("Recent Projects", onOpenProject)}
          <div className="menu__sep" />
          {item("Exit", () => void closeProject(), hasProject)}
        </div>
      )}
    </div>
  );
}
