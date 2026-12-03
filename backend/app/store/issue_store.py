"""Persistence for validation issues per project."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.issue import ValidationIssue


class IssueStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "issues.json"

    def load(self, project_id: str) -> list[ValidationIssue]:
        path = self._path(project_id)
        if not path.is_file():
            return []
        return [ValidationIssue.model_validate(i) for i in json.loads(path.read_text(encoding="utf-8"))]

    def save(self, project_id: str, issues: list[ValidationIssue]) -> list[ValidationIssue]:
        self._path(project_id).write_text(
            json.dumps([i.model_dump() for i in issues], indent=2), encoding="utf-8"
        )
        return issues


store = IssueStore()
