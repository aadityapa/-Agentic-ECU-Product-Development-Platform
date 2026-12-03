"""Persistence for the latest AnalysisResult per project."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.analysis import AnalysisResult


class AnalysisStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "analysis.json"

    def save(self, result: AnalysisResult) -> AnalysisResult:
        self._path(result.projectId).write_text(
            result.model_dump_json(indent=2), encoding="utf-8"
        )
        return result

    def load(self, project_id: str) -> AnalysisResult | None:
        path = self._path(project_id)
        if not path.is_file():
            return None
        return AnalysisResult.model_validate(json.loads(path.read_text(encoding="utf-8")))


store = AnalysisStore()
