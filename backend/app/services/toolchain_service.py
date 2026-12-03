"""Phase 14 — IDE/toolchain project generation (IDE-aware).

Generates the project files appropriate for the selected IDE (Keil, IAR,
Eclipse-family, MPLAB, CMake, Make/GCC, VS Code) into the code root. Records
every file change (added/modified/preserved/backed_up), backs up overwritten
generated files, and never clobbers user files (rule 8).

No generic fallback: when neither the caller nor the project setup names an
IDE/toolchain, generation is refused (`IdeNotChosen`) so a generic CMake/Eclipse
project is never silently produced.
"""
from __future__ import annotations

import shutil
from pathlib import Path

from app.core.config import settings
from app.generate import toolchain
from app.models.project import HistoryEventKind
from app.models.toolchain import FileChange, IdeKind, ToolchainProject, resolve_ide
from app.services import history_service
from app.services.project_service import ProjectService
from app.store.controller_store import ControllerStore, store as default_ctrl_store


class NoCode(Exception):
    pass


class IdeNotChosen(Exception):
    """No IDE/toolchain chosen for the project — nothing is generated."""


class ToolchainService:
    def __init__(
        self,
        project_service: ProjectService | None = None,
        ctrl_store: ControllerStore | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self.projects = project_service or ProjectService()
        self.ctrl = ctrl_store or default_ctrl_store
        self.data_dir = data_dir or settings.data_dir

    def _code_root(self, project_id: str) -> Path:
        return self.data_dir / project_id / "code"

    def get(self, project_id: str) -> ToolchainProject | None:
        import json

        path = self._code_root(project_id) / "toolchain.json"
        if not path.is_file():
            return None
        return ToolchainProject.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def generate(self, project_id: str, ide: IdeKind | None = None) -> ToolchainProject:
        code_root = self._code_root(project_id)
        src_dir = code_root / "src"
        if not src_dir.is_dir():
            raise NoCode("Generate source code (Phase 13) first.")

        project = self.projects.get(project_id)
        ctrl = self.ctrl.load(project_id)
        part = (ctrl.approvedPart if ctrl and ctrl.approvedPart else None) or \
            project.setup.microcontroller or "GENERIC_MCU"
        compiler = project.setup.compiler or "gcc"

        # Resolve the IDE from the caller, else from what the user chose in setup
        # (or the recommended toolchain). No match -> refuse: never assume a
        # generic Eclipse/CMake project.
        if ide is None:
            ide = resolve_ide(project.setup.ide, project.setup.compiler)
        if ide is None:
            raise IdeNotChosen(
                "No IDE/toolchain chosen. Choose the IDE on the Architecture page "
                "(or in project setup) first — no generic project is generated.")

        sources = [f"src/{p.name}" for p in sorted(src_dir.glob("*.c"))]
        changes: list[FileChange] = []

        proj_name = _safe(project.name)
        files = self._files_for_ide(ide, proj_name, sources, part, compiler)

        for rel, content in files.items():
            changes.append(self._write(code_root, rel, content))

        result = ToolchainProject(
            projectId=project_id, ide=ide, compiler=compiler, part=part,
            changes=changes, projectRoot=str(code_root),
        )
        (code_root / "toolchain.json").write_text(
            result.model_dump_json(indent=2), encoding="utf-8"
        )

        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED,
            f"{ide.value} project generated for {part}.",
        )
        self.projects.store.save(project)  # persist history before advancing
        try:
            self.projects.advance_stage(project_id, "build")
        except Exception:
            pass
        return result

    def _files_for_ide(
        self, ide: IdeKind, proj: str, sources: list[str], part: str, compiler: str
    ) -> dict[str, str]:
        """Return the {relative_path: content} set appropriate for the IDE."""
        linker = toolchain.linker_script(part)
        eclipse_family = {
            IdeKind.ECLIPSE, IdeKind.STM32CUBEIDE, IdeKind.S32DS, IdeKind.E2STUDIO,
        }
        if ide == IdeKind.KEIL:
            return {f"{proj}.uvprojx": toolchain.keil_project(proj, sources, part),
                    "linker.ld": linker}
        if ide == IdeKind.IAR:
            return {f"{proj}.ewp": toolchain.iar_project(proj, sources, part),
                    "linker.icf": linker}
        if ide == IdeKind.MPLAB:
            return {
                "nbproject/project.xml": toolchain.mplab_project(proj),
                "nbproject/configurations.xml":
                    toolchain.mplab_configurations(proj, part, sources),
            }
        if ide in eclipse_family:
            return {
                ".project": toolchain.eclipse_project(proj),
                ".cproject": toolchain.eclipse_cproject(proj, part, compiler),
                "linker.ld": linker,
            }
        if ide in (IdeKind.MAKE, IdeKind.GCC):
            return {"Makefile": toolchain.makefile(proj, sources, part, compiler),
                    "linker.ld": linker}
        if ide == IdeKind.VSCODE:
            return {
                "CMakeLists.txt": toolchain.cmake_lists(proj, sources, part),
                ".vscode/settings.json": toolchain.vscode_cmake_tools(part),
                "linker.ld": linker,
            }
        # CMAKE — only when explicitly chosen (resolve_ide no longer defaults here)
        return {
            "CMakeLists.txt": toolchain.cmake_lists(proj, sources, part),
            "linker.ld": linker,
        }

    def _write(self, root: Path, rel: str, content: str) -> FileChange:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        action = "added"
        if path.is_file():
            old = path.read_text(encoding="utf-8")
            if old == content:
                return FileChange(path=rel, action="preserved")
            backup = path.with_suffix(path.suffix + ".bak")
            shutil.copy(path, backup)
            action = "modified"
        path.write_text(content, encoding="utf-8")
        return FileChange(path=rel, action=action)


def _safe(name: str) -> str:
    return "".join(c if c.isalnum() or c in "-_" else "_" for c in name) or "project"
