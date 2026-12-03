"""Persistence for the per-project architecture."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.architecture import Architecture


class ArchitectureStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "architecture.json"

    def load(self, project_id: str) -> Architecture | None:
        path = self._path(project_id)
        if not path.is_file():
            return None
        return Architecture.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def save(self, arch: Architecture) -> Architecture:
        self._path(arch.projectId).write_text(arch.model_dump_json(indent=2), encoding="utf-8")
        return arch


store = ArchitectureStore()
