"""Persistence for the controller recommendation result."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.controller import ControllerResult


class ControllerStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "controller.json"

    def load(self, project_id: str) -> ControllerResult | None:
        path = self._path(project_id)
        if not path.is_file():
            return None
        return ControllerResult.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def save(self, result: ControllerResult) -> ControllerResult:
        self._path(result.projectId).write_text(result.model_dump_json(indent=2), encoding="utf-8")
        return result


store = ControllerStore()
