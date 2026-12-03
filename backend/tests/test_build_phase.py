"""P6/P7 — build-phase detection, ARXML staging for K-Stack, and post-KStack rebuild."""
from __future__ import annotations

import shutil

import pytest

from app.services.build_env_service import BuildEnvService
from app.services.build_service import BuildService
from app.services.project_service import ProjectService
from app.store.ecu_arch_store import EcuArchStore
from app.store.file_store import FileStore
from app.models.ecu_arch import EcuArchitecture, Workspace


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    return projects, data


def test_detect_reports_missing_kstack_for_popup(wired):
    projects, data = wired
    p = projects.create("X")
    env = BuildEnvService(arch_store=EcuArchStore(data_dir=data)).detect(p.id)
    # K-Stack is required; when absent it must surface in `missing` so the UI can
    # show a "tool not found" popup.
    kstack = next(t for t in env.tools if t.category == "kstack")
    if not kstack.installed:
        assert "kstack" in env.missing
        assert kstack.note  # actionable message for the popup


def test_open_stages_arxml_for_kstack(wired):
    projects, data = wired
    p = projects.create("X")
    # fake a generated project with ARXML
    proj_dir = data / p.id / "gen"
    (proj_dir / "arxml").mkdir(parents=True)
    (proj_dir / "arxml" / "Swc_A.arxml").write_text("<AUTOSAR/>", encoding="utf-8")
    (proj_dir / "arxml" / "Mcal.arxml").write_text("<AUTOSAR/>", encoding="utf-8")
    archs = EcuArchStore(data_dir=data)
    arch = EcuArchitecture(projectId=p.id, workspace=Workspace(projectPath=str(proj_dir)))
    archs.save(arch)

    res = BuildEnvService(arch_store=archs).open(p.id)
    assert set(res.arxmlLoaded) == {"Swc_A.arxml", "Mcal.arxml"}
    staged = data / p.id / "kstack" / "input"
    assert (staged / "Swc_A.arxml").is_file()


def test_full_build_includes_kstack_sources(wired):
    projects, data = wired
    p = projects.create("X")
    # base project source
    src = data / p.id / "code" / "src"
    src.mkdir(parents=True)
    (src / "main.c").write_text("int main(void){return 0;}", encoding="utf-8")
    # K-Stack generated BSW source
    ks = data / p.id / "kstack" / "generated"
    ks.mkdir(parents=True)
    (ks / "Can_Cfg.c").write_text("int can_cfg(void){return 1;}", encoding="utf-8")

    svc = BuildService(project_service=projects, data_dir=data)
    base = svc.build(p.id, "base")
    full = svc.build(p.id, "full")
    assert base.kind == "base"
    assert full.kind == "full"
    if shutil.which("gcc") or shutil.which("cc") or shutil.which("clang"):
        assert full.kstackSourcesUsed == 1  # the K-Stack source was included
