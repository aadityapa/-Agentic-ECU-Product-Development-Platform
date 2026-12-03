"""Append-only project history — seeds requirement->artifact traceability.

History is never mutated or reordered; events are only appended. Later phases
extend the event kinds (e.g. artifact_generated, test_run) but the append-only
guarantee is preserved.
"""
from __future__ import annotations

from app.models.project import (
    HistoryEvent,
    HistoryEventKind,
    Project,
    utcnow_iso,
)


def append(project: Project, kind: HistoryEventKind, message: str) -> Project:
    """Append an event and bump updatedAt. Returns the same project instance."""
    project.history.append(
        HistoryEvent(at=utcnow_iso(), kind=kind, message=message)
    )
    project.updatedAt = utcnow_iso()
    return project
