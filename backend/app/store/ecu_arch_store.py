"""Persistence for the per-project AI-generated ECU architecture."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.ecu_arch import EcuArchitecture


class EcuArchStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "ecu_arch.json"

    def save(self, arch: EcuArchitecture) -> EcuArchitecture:
        self._path(arch.projectId).write_text(
            arch.model_dump_json(indent=2), encoding="utf-8"
        )
        return arch

    def load(self, project_id: str) -> EcuArchitecture | None:
        p = self._path(project_id)
        if not p.is_file():
            return None
        return EcuArchitecture.model_validate(json.loads(p.read_text(encoding="utf-8")))

    def project_dir(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d


store = EcuArchStore()
