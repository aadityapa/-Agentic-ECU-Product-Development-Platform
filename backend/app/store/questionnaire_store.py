"""Persistence for the per-project questionnaire."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.questionnaire import Questionnaire


class QuestionnaireStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "questionnaire.json"

    def save(self, q: Questionnaire) -> Questionnaire:
        self._path(q.projectId).write_text(q.model_dump_json(indent=2), encoding="utf-8")
        return q

    def load(self, project_id: str) -> Questionnaire | None:
        path = self._path(project_id)
        if not path.is_file():
            return None
        return Questionnaire.model_validate(json.loads(path.read_text(encoding="utf-8")))


store = QuestionnaireStore()
