"""Controller SDK / CMSIS pack resolution + wiring into the generated project."""
from __future__ import annotations

import pytest

from app.models.ecu_arch import EcuArchitecture, Swc
from app.services.arch_gen_service import ArchGenService
from app.services.project_service import ProjectService
from app.services.sdk_service import SdkService
from app.store.ecu_arch_store import EcuArchStore
from app.store.file_store import FileStore


@pytest.fixture(autouse=True)
def _force_offline(monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "openai_api_key", "", raising=False)


def test_resolve_known_controller_offline():
    info = SdkService().resolve("NXP S32K144", check_net=False)
    assert info.vendor == "NXP"
    assert "S32" in info.sdkName
    assert info.packId == "Keil.S32_SDK_DFP"
    assert info.downloadUrl
    assert info.note  # actionable either way


def test_resolve_stm32_family_offline():
    info = SdkService().resolve("STM32F407VG", check_net=False)
    assert info.vendor == "STMicroelectronics"
    assert info.packId == "Keil.STM32F4xx_DFP"


def test_resolve_unknown_controller():
    info = SdkService().resolve("TotallyUnknownChip9000", check_net=False)
    assert info.packId is None
    assert "manually" in info.note


def _wire(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    archs = EcuArchStore(data_dir=data)
    return projects, archs, ArchGenService(arch_store=archs, project_service=projects)


def _s32_arch(pid):
    return EcuArchitecture(
        projectId=pid, ecuType="ABS", controller="NXP S32K144",
        ide="Keil MDK", toolchain=["ARM Compiler 6"],
        swcs=[Swc(id="swc.0", name="WheelSpeedSwc")])


def test_pack_installed_stamps_packid_and_real_device(tmp_path, monkeypatch):
    """Pack present locally -> PackID stamped + the exact pack device id."""
    from pathlib import Path
    monkeypatch.setattr(SdkService, "_net_pack_version", lambda self, pid: None)
    monkeypatch.setattr(SdkService, "_find_local_pack",
                        lambda self, pid: (r"C:\Keil_v5\ARM\PACK\Keil\S32_SDK_DFP\1.5.1", "1.5.1"))
    projects, archs, svc = _wire(tmp_path)
    p = projects.create("X")
    archs.save(_s32_arch(p.id))
    arch = svc.generate_artifacts(p.id)

    by_name = {Path(a.path).name: Path(a.path) for a in arch.artifacts}
    uv = next(by_name[k] for k in by_name if k.endswith(".uvprojx"))
    text = uv.read_text(encoding="utf-8")
    assert "<PackID>Keil.S32_SDK_DFP.1.5.1</PackID>" in text
    assert "<Device>S32K144HAxxxLLx</Device>" in text   # exact pack device id
    assert "<Vendor>NXP</Vendor>" in text
    readme = by_name["README.md"].read_text(encoding="utf-8")
    assert "Controller SDK" in readme and "S32" in readme


def test_pack_missing_no_packid_no_device_dialogs(tmp_path, monkeypatch):
    """Pack NOT installed -> no PackID and the always-available ARMCM4 device,
    so µVision never opens the Pack Installer / 'choose another device'."""
    from pathlib import Path
    monkeypatch.setattr(SdkService, "_net_pack_version", lambda self, pid: None)
    monkeypatch.setattr(SdkService, "_find_local_pack", lambda self, pid: None)
    projects, archs, svc = _wire(tmp_path)
    p = projects.create("X")
    archs.save(_s32_arch(p.id))
    arch = svc.generate_artifacts(p.id)

    uv = next(Path(a.path) for a in arch.artifacts if a.path.endswith(".uvprojx"))
    text = uv.read_text(encoding="utf-8")
    assert "<PackID>" not in text
    assert "<Device>ARMCM4</Device>" in text
    assert "<Vendor>ARM</Vendor>" in text
    assert "startup_generic.s" in text
