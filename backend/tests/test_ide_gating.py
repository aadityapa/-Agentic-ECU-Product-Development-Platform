"""No-generic-fallback gating.

The IDE project is generated for the engineer's chosen IDE/toolchain ONLY:
- no choice -> artifact generation refuses (IdeNotChosen), nothing written;
- known IDE (e.g. Keil) -> that IDE's files only, no CMake/Eclipse extras;
- unknown IDE offline -> deterministic IDE-named skeleton (never Eclipse);
- Build page detection -> `needsIde` instead of a generic Eclipse fallback.
"""
from __future__ import annotations

import pytest

from app.models.ecu_arch import EcuArchitecture, Swc
from app.services.arch_gen_service import ArchGenService, IdeNotChosen
from app.services.build_env_service import BuildEnvService
from app.services.project_service import ProjectService
from app.store.ecu_arch_store import EcuArchStore
from app.store.file_store import FileStore


@pytest.fixture(autouse=True)
def _force_offline(monkeypatch):
    """Deterministic: pin the offline (mock) provider so these assertions don't
    depend on a configured OPENAI_API_KEY. The GPT path is exercised separately
    in the real environment."""
    from app.core.config import settings
    monkeypatch.setattr(settings, "openai_api_key", "", raising=False)


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    archs = EcuArchStore(data_dir=data)
    svc = ArchGenService(arch_store=archs, project_service=projects)
    return projects, archs, svc, data


def _arch(pid: str, **kw) -> EcuArchitecture:
    return EcuArchitecture(
        projectId=pid, ecuType="AbsEcu",
        swcs=[Swc(id="swc.0", name="WheelSpeedSwc")], **kw)


def test_artifacts_blocked_without_ide_or_toolchain(wired):
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id))
    with pytest.raises(IdeNotChosen):
        svc.generate_artifacts(p.id)


def test_keil_choice_generates_keil_only(wired):
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id, ide="Keil MDK", toolchain=["ARM Compiler"]))
    arch = svc.generate_artifacts(p.id)
    paths = [a.path for a in arch.artifacts]
    assert any(x.endswith(".uvprojx") for x in paths)
    # no generic CMake/Make extras and no Eclipse fallback
    assert not any(x.endswith("CMakeLists.txt") for x in paths)
    assert not any(x.endswith(".project") for x in paths)


def test_explicit_cli_choice_still_generates_cmake(wired):
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id, ide="CMake", toolchain=["ARM GCC"]))
    arch = svc.generate_artifacts(p.id)
    paths = [a.path for a in arch.artifacts]
    assert any(x.endswith("CMakeLists.txt") for x in paths)


def test_unknown_ide_gets_ide_specific_skeleton_not_eclipse(wired):
    """Offline (mock provider): an IDE without a built-in template still yields
    files named for THAT IDE — never a generic Eclipse/CMake project. With an
    OpenAI key configured, GPT generates the native project files instead."""
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id, ide="AcmeStudio 9"))
    arch = svc.generate_artifacts(p.id)
    paths = [a.path for a in arch.artifacts]
    assert not any(x.endswith(".project") for x in paths)
    assert not any(x.endswith("CMakeLists.txt") for x in paths)
    assert any("acmestudio" in x.lower() for x in paths)
    assert arch.workspace is not None
    assert "AI-generated" in arch.workspace.notes


def test_keil_project_is_real_uvision5(wired):
    """The generated Keil project is a valid uVision5 (ARM-ADS/AC6) project that
    references the actual generated SWC sources + a scatter file — not a stub."""
    from pathlib import Path
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id, ide="Keil MDK", toolchain=["ARM Compiler 6"]))
    arch = svc.generate_artifacts(p.id)
    uvproj = next(Path(a.path) for a in arch.artifacts if a.path.endswith(".uvprojx"))
    text = uvproj.read_text(encoding="utf-8")
    assert "<ToolsetName>ARM-ADS</ToolsetName>" in text
    assert "<Device>" in text
    assert "WheelSpeedSwc.c" in text          # real source reference
    assert ".\\linker.sct" in text            # scatter file wired
    assert any(a.path.endswith("linker.sct") for a in arch.artifacts)


def test_no_controller_falls_back_to_armcm4_not_generic(wired):
    """Without a selected controller the Keil project must reference the real
    CMSIS device ARMCM4 (vendor ARM) — never 'Generic-MCU(??vendor??)' which
    makes µVision raise error #550 and open the Pack Installer."""
    from pathlib import Path
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id, ide="Keil MDK"))  # no controller set
    arch = svc.generate_artifacts(p.id)
    uv = next(Path(a.path) for a in arch.artifacts if a.path.endswith(".uvprojx"))
    text = uv.read_text(encoding="utf-8")
    assert "<Device>ARMCM4</Device>" in text
    assert "<Vendor>ARM</Vendor>" in text
    assert "Generic-MCU" not in text


def test_clean_device_generic_across_ides(wired):
    """The cleaned device part is applied for WHATEVER IDE was chosen — not a
    Keil special case. A marketing string like 'Infineon AURIX TC375 Lite Kit /
    TC37x' becomes 'TC375' in the IAR and MPLAB project files alike."""
    from pathlib import Path
    projects, archs, svc, _data = wired

    p1 = projects.create("X1")
    archs.save(_arch(p1.id, ide="IAR Embedded Workbench",
                     controller="Infineon AURIX TC375 Lite Kit / TC37x"))
    a1 = svc.generate_artifacts(p1.id)
    ewp = next(Path(a.path) for a in a1.artifacts if a.path.endswith(".ewp"))
    text = ewp.read_text(encoding="utf-8")
    assert "<state>TC375</state>" in text
    assert "Lite Kit" not in text

    p2 = projects.create("X2")
    archs.save(_arch(p2.id, ide="MPLAB X",
                     controller="Microchip dsPIC33CK256MP508 Curiosity Board"))
    a2 = svc.generate_artifacts(p2.id)
    cfg = next(Path(a.path) for a in a2.artifacts if a.path.endswith("configurations.xml"))
    text = cfg.read_text(encoding="utf-8")
    assert "<targetDevice>dsPIC33CK256MP508</targetDevice>" in text
    assert "Curiosity" not in text


def test_detect_needs_ide_without_choice(wired):
    projects, archs, _svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id))
    env = BuildEnvService(arch_store=archs).detect(p.id)
    assert env.needsIde is True
    # no generic Eclipse fallback is auto-selected
    assert not any(t.selected for t in env.tools if t.category == "ide")


def test_detect_uses_explicit_ide_choice(wired):
    projects, archs, _svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id, ide="Keil uVision"))
    env = BuildEnvService(arch_store=archs).detect(p.id)
    assert env.needsIde is False
    sel = [t.id for t in env.tools if t.category == "ide" and t.selected]
    assert sel == ["keil"]
