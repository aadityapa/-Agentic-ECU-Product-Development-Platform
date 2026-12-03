"""Phase 14 — toolchain/IDE project generation tests."""
from __future__ import annotations

from pathlib import Path

import pytest

from app.models.toolchain import IdeKind
from app.services.project_service import ProjectService
from app.services.toolchain_service import IdeNotChosen, NoCode, ToolchainService
from app.store.file_store import FileStore


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    svc = ToolchainService(project_service=projects, data_dir=data)
    return projects, svc, data


def _seed_code(data, project_id):
    src = data / project_id / "code" / "src"
    src.mkdir(parents=True, exist_ok=True)
    (src / "DisplayManager.c").write_text("int x;", encoding="utf-8")
    (src / "main.c").write_text("int main(){return 0;}", encoding="utf-8")


def test_requires_code_first(wired):
    projects, svc, _data = wired
    p = projects.create("X")
    with pytest.raises(NoCode):
        svc.generate(p.id)


def test_no_ide_chosen_raises(wired):
    """No caller IDE + nothing in setup -> refuse; never a generic CMake project."""
    projects, svc, data = wired
    p = projects.create("Cluster")
    _seed_code(data, p.id)
    with pytest.raises(IdeNotChosen):
        svc.generate(p.id)
    # nothing was generated
    assert not (data / p.id / "code" / "CMakeLists.txt").is_file()


def test_generates_cmake_and_linker(wired):
    projects, svc, data = wired
    p = projects.create("Cluster")
    p.setup.microcontroller = "S32K344"
    projects.store.save(p)
    _seed_code(data, p.id)

    result = svc.generate(p.id, IdeKind.CMAKE)
    root = Path(result.projectRoot)
    assert (root / "CMakeLists.txt").is_file()
    assert (root / "linker.ld").is_file()
    assert result.part == "S32K344"
    assert any(c.action == "added" for c in result.changes)


def test_regeneration_backs_up_changed_files(wired):
    projects, svc, data = wired
    p = projects.create("Cluster")
    _seed_code(data, p.id)
    svc.generate(p.id, IdeKind.CMAKE)
    # change a source so CMake source list differs, then regenerate
    (data / p.id / "code" / "src" / "Extra.c").write_text("int y;", encoding="utf-8")
    result = svc.generate(p.id, IdeKind.CMAKE)
    root = Path(result.projectRoot)
    # a backup of the previous CMakeLists should exist
    assert (root / "CMakeLists.txt.bak").is_file()


def test_ide_aware_generation(wired):
    projects, svc, data = wired
    from app.models.toolchain import IdeKind
    p = projects.create("Cluster")
    _seed_code(data, p.id)
    from pathlib import Path
    # Keil -> uvprojx, no CMakeLists
    r = svc.generate(p.id, IdeKind.KEIL)
    root = Path(r.projectRoot)
    assert (root / "Cluster.uvprojx").is_file()
    assert not (root / "CMakeLists.txt").is_file()
    # IAR -> ewp
    r = svc.generate(p.id, IdeKind.IAR)
    assert (Path(r.projectRoot) / "Cluster.ewp").is_file()
    # STM32CubeIDE (eclipse family) -> .project/.cproject
    r = svc.generate(p.id, IdeKind.STM32CUBEIDE)
    assert (Path(r.projectRoot) / ".cproject").is_file()
    # MPLAB -> nbproject
    r = svc.generate(p.id, IdeKind.MPLAB)
    assert (Path(r.projectRoot) / "nbproject" / "configurations.xml").is_file()


def test_ide_resolved_from_setup(wired):
    projects, svc, data = wired
    from pathlib import Path
    p = projects.create("Cluster")
    p.setup.ide = "IAR Embedded Workbench"
    projects.store.save(p)
    _seed_code(data, p.id)
    r = svc.generate(p.id)  # no explicit ide -> resolve from setup
    assert r.ide.value == "iar"
    assert (Path(r.projectRoot) / "Cluster.ewp").is_file()
