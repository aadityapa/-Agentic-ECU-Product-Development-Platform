"""Persistence for structured requirements per project."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.requirement import Requirement


class RequirementStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "requirements.json"

    def load(self, project_id: str) -> list[Requirement]:
        path = self._path(project_id)
        if not path.is_file():
            return []
        return [Requirement.model_validate(r) for r in json.loads(path.read_text(encoding="utf-8"))]

    def save(self, project_id: str, reqs: list[Requirement]) -> list[Requirement]:
        self._path(project_id).write_text(
            json.dumps([r.model_dump() for r in reqs], indent=2), encoding="utf-8"
        )
        return reqs


store = RequirementStore()
