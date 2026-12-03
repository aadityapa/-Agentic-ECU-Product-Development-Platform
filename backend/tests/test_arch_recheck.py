"""P8 — architecture recheck loop honours check/uncheck + comments."""
from __future__ import annotations

import pytest

from app.services.arch_gen_service import ArchGenService
from app.services.project_service import ProjectService
from app.store.ecu_arch_store import EcuArchStore
from app.store.ecu_build_store import EcuBuildStore
from app.store.file_store import FileStore
from app.models.ecu_build import PlatformRecommendation, PlatformOption, L1Requirement


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    archs = EcuArchStore(data_dir=data)
    ecus = EcuBuildStore(data_dir=data)
    svc = ArchGenService(arch_store=archs, ecu_store=ecus, project_service=projects)
    return projects, ecus, svc


def _confirm_platform(ecus, project_id):
    plat = PlatformRecommendation(
        projectId=project_id, ecuType="IPC", confirmed=True,
        controllers=[PlatformOption(id="c1", name="NXP S32K344", kind="controller", selected=True)],
        toolchain=[PlatformOption(id="t1", name="Eclipse", kind="config", selected=True)],
        l1Requirements=[L1Requirement(id="L1-1", text="Show speed")],
    )
    ecus.save_platform(plat)


def test_recheck_excludes_rejected_and_keeps_comment(wired):
    projects, ecus, svc = wired
    p = projects.create("Cluster")
    p.ecuType = "IPC"
    projects.store.save(p)
    _confirm_platform(ecus, p.id)

    arch = svc.generate(p.id)
    assert arch.swcs, "mock should produce SWCs"

    # reviewer unchecks the first SWC and adds a comment
    reject_name = arch.swcs[0].name
    patch = {
        "swcs": [{**s.model_dump(), "selected": (i != 0)} for i, s in enumerate(arch.swcs)],
        "comment": "Please simplify the diagnostics layer.",
    }
    out = svc.recheck(p.id, patch)

    names = [s.name.lower() for s in out.swcs]
    assert reject_name.lower() not in names  # rejected item stays out
    assert out.layerNotes.get("review") == "Please simplify the diagnostics layer."
    assert out.confirmed is False
