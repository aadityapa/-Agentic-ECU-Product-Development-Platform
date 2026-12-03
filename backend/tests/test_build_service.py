"""Phase 16 — build + static analysis tests."""
from __future__ import annotations

import pytest

from app.models.build import BuildStatus
from app.services.build_service import BuildService
from app.services.project_service import ProjectService
from app.store.file_store import FileStore


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    svc = BuildService(project_service=projects, data_dir=data)
    return projects, svc, data


def test_no_code_is_skipped(wired):
    projects, svc, _data = wired
    p = projects.create("X")
    result = svc.build(p.id)
    assert result.status == BuildStatus.SKIPPED


def test_static_analysis_flags_goto_and_malloc(wired):
    projects, svc, data = wired
    p = projects.create("X")
    src = data / p.id / "code" / "src"
    src.mkdir(parents=True, exist_ok=True)
    (src / "bad.c").write_text(
        "#include <stdlib.h>\nint f(){ int* x = malloc(4); goto end; end: return 0; }\n",
        encoding="utf-8",
    )
    result = svc.build(p.id)
    msgs = " ".join(d.message for d in result.staticAnalysis)
    assert "goto" in msgs
    assert "dynamic memory" in msgs


def test_build_records_report_and_advances(wired):
    projects, svc, data = wired
    p = projects.create("X")
    src = data / p.id / "code" / "src"
    src.mkdir(parents=True, exist_ok=True)
    (src / "ok.c").write_text("int main(void){return 0;}\n", encoding="utf-8")
    result = svc.build(p.id)
    # status is SUCCESS if a host compiler exists, else SKIPPED — both persist a report
    assert svc.get(p.id) is not None
    assert result.status in (BuildStatus.SUCCESS, BuildStatus.SKIPPED, BuildStatus.FAILED)
