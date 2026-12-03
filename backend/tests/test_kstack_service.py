"""Phase 11 — KStack adapter tests (tool-absent path + input guard)."""
from __future__ import annotations

import zipfile

import pytest

from app.integration import kstack_adapter
from app.models.kstack import KStackStatus
from app.services.kstack_service import KStackService
from app.services.project_service import ProjectService
from app.store.file_store import FileStore


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    svc = KStackService(project_service=projects, data_dir=data)
    return projects, svc, data


def test_run_without_input_errors(wired):
    projects, svc, _data = wired
    p = projects.create("X")
    run = svc.run(p.id)
    assert run.status == KStackStatus.ERROR
    assert any("input not found" in e.lower() for e in run.errors)


def test_run_exports_package_when_tool_absent(wired):
    projects, svc, data = wired
    p = projects.create("X")
    # place a kstack input artifact
    art = data / p.id / "artifacts"
    art.mkdir(parents=True, exist_ok=True)
    (art / "kstack_input.xml").write_text("<KStackConfig/>", encoding="utf-8")

    run = svc.run(p.id)
    assert run.status == KStackStatus.EXPORTED
    assert run.packagePath
    with zipfile.ZipFile(run.packagePath) as z:
        names = z.namelist()
    assert any("README" in n for n in names)
    assert any("kstack_input.xml" in n for n in names)


def test_locate_returns_none_for_missing():
    assert kstack_adapter.locate(None) is None
    assert kstack_adapter.locate("definitely-not-a-real-kstack-binary-xyz") is None
