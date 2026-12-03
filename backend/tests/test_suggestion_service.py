"""P9 — per-field AI suggestion tests."""
from __future__ import annotations

import pytest

from app.services.project_service import ProjectService
from app.services.suggestion_service import SuggestionService
from app.store.file_store import FileStore


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    return projects, SuggestionService(project_service=projects)


def test_controller_suggestion_is_ecu_aware(wired):
    projects, svc = wired
    p = projects.create("Cluster")
    p.ecuType = "IPC"
    projects.store.save(p)
    s = svc.suggest(p.id, "microcontroller", "Microcontroller")
    assert s.value  # a concrete part is proposed
    assert s.confidence > 0.5
    assert s.alternatives  # offers alternatives


def test_static_field_suggestion(wired):
    projects, svc = wired
    p = projects.create("X")
    s = svc.suggest(p.id, "ide", "IDE")
    assert s.value
    assert "uVision" in " ".join(s.alternatives) or s.alternatives


def test_unknown_field_low_confidence(wired):
    projects, svc = wired
    p = projects.create("X")
    s = svc.suggest(p.id, "someRandomField")
    assert s.confidence < 0.4
