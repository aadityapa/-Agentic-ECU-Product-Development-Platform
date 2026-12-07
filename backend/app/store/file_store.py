"""JSON-file persistence: one <project-id>.json file per project.

A deliberately simple, inspectable, git-friendly store. The interface is narrow
(list / load / save / delete) so it can be swapped for SQLite or a real DB in a
later phase without touching the services above it.
"""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.project import Project, ProjectSummary, WorkflowStage
from app.services import progress

_STAGE_STATES = {"pending", "active", "done", "blocked"}


class ProjectNotFound(Exception):
    """Raised when a project id has no backing file."""


class FileStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir
        self.data_dir.mkdir(parents=True, exist_ok=True)

    def _path(self, project_id: str) -> Path:
        # Metadata lives INSIDE the per-project directory so backup / export /
        # restore (which zip <data>/<id>/) capture it too.
        return self.data_dir / project_id / "project.json"

    def exists(self, project_id: str) -> bool:
        return self._path(project_id).is_file()

    def save(self, project: Project) -> Project:
        path = self._path(project.id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            project.model_dump_json(indent=2, by_alias=True),
            encoding="utf-8",
        )
        return project

    def load(self, project_id: str) -> Project:
        path = self._path(project_id)
        if not path.is_file():
            raise ProjectNotFound(project_id)
        data = json.loads(path.read_text(encoding="utf-8"))
        return Project.model_validate(data)

    def delete(self, project_id: str) -> None:
        """Remove the entire project directory (metadata + documents, analysis,
        code, artifacts, everything)."""
        import shutil

        proj_dir = self.data_dir / project_id
        if proj_dir.is_dir():
            shutil.rmtree(proj_dir, ignore_errors=True)

    def list_summaries(self) -> list[ProjectSummary]:
        summaries: list[ProjectSummary] = []
        for path in self.data_dir.glob("*/project.json"):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                stages = [w for w in data.get("workflow") or [] if isinstance(w, dict)]
                done = sum(1 for w in stages if w.get("state") == "done")
                setup = data.get("setup") if isinstance(data.get("setup"), dict) else {}
                # the project information (Project setup), when there is any: the customer and the project's phase
                try:
                    info = json.loads((path.parent / "info.json").read_text(encoding="utf-8"))
                    info = info if isinstance(info, dict) else {}
                except (OSError, ValueError):
                    info = {}
                current = next((w.get("label", "") for w in stages if w.get("state") != "done"), "")
                summaries.append(
                    ProjectSummary(
                        id=data["id"],
                        name=data["name"],
                        status=data["status"],
                        ecuType=data.get("ecuType"),
                        updatedAt=data["updatedAt"],
                        stage=current,
                        stagesDone=done,
                        stagesTotal=len(stages),
                        workflow=[
                            WorkflowStage(id=w["id"], label=w.get("label", w["id"]), state=w["state"])
                            for w in stages if isinstance(w.get("id"), str) and w.get("state") in _STAGE_STATES
                        ],
                        customer=(info.get("customer") or {}).get("oem") or setup.get("customer") or None,
                        projectStatus=info.get("status") or "",
                        mcu=setup.get("microcontroller") or None,
                        progress=progress.gather(path.parent),
                    )
                )
            except (json.JSONDecodeError, KeyError):
                # Skip corrupt/incompatible files rather than failing the list.
                continue
        summaries.sort(key=lambda s: s.updatedAt, reverse=True)
        return summaries


# Default store used by the app; tests inject their own tmp-dir store.
store = FileStore()
