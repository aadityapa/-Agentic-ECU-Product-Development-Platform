import { useProject } from "../../state/projectStore";

interface Props {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}

// Project menu. Everything requires an open project. Each item navigates to the
// tab that will own the action; deep behavior arrives with later phases.
export function ProjectMenu({ open, onToggle, onClose }: Props) {
  const { project, setActiveTab } = useProject();
  const hasProject = !!project;

  const go = (tab: string) => () => {
    onClose();
    if (project?.tabAvailability[tab]) setActiveTab(tab);
    else setActiveTab("dashboard");
  };

  const item = (label: string, onClick: () => void, enabled = hasProject) => (
    <button className="menu__item" disabled={!enabled} onClick={onClick}>
      {label}
    </button>
  );

  return (
    <div className="menu">
      <button className={`menu__button ${open ? "is-open" : ""}`} onClick={onToggle}>
        Project
      </button>
      {open && (
        <div className="menu__dropdown" role="menu" data-testid="project-menu">
          {item("Project Information", go("dashboard"))}
          {item("Analyze Requirements", go("requirements"))}
          {item("Validate Project", go("dashboard"))}
          <div className="menu__sep" />
          {item("Project Settings", go("settings"))}
          {item("Toolchain Settings", go("settings"))}
          {item("Integration Settings", go("settings"))}
          <div className="menu__sep" />
          {item("Generate Artifacts", go("architecture"))}
          {item("Build Project", go("build"))}
          {item("Run Tests", go("simulation"))}
          <div className="menu__sep" />
          {item("Project History", go("dashboard"))}
        </div>
      )}
    </div>
  );
}
