import { useState } from "react";
import { FileMenu } from "./FileMenu";
import { ProjectMenu } from "./ProjectMenu";

interface Props {
  onNewProject: () => void;
  onOpenProject: () => void;
}

// Owns which top-level menu (if any) is open, so only one drops down at a time.
export function MenuBar({ onNewProject, onOpenProject }: Props) {
  const [openMenu, setOpenMenu] = useState<"file" | "project" | null>(null);
  const close = () => setOpenMenu(null);
  const toggle = (m: "file" | "project") =>
    setOpenMenu((cur) => (cur === m ? null : m));

  return (
    <nav className="menubar" data-testid="menubar">
      <FileMenu
        open={openMenu === "file"}
        onToggle={() => toggle("file")}
        onClose={close}
        onNewProject={onNewProject}
        onOpenProject={onOpenProject}
      />
      <ProjectMenu
        open={openMenu === "project"}
        onToggle={() => toggle("project")}
        onClose={close}
      />
    </nav>
  );
}
