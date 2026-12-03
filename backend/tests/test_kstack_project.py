"""K-Stack Configurator integration: .kpa generation from the architecture,
Config XML creation, GenFolder <-> toolchain path sync, and workspace detection.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from app.models.ecu_arch import (
    BswModule, ConfigParam, EcuArchitecture, McalModule,
    PimVariable, PortInterface, Runnable, Swc,
)
from app.services.arch_gen_service import ArchGenService
from app.services.build_env_service import (
    BuildEnvService, _kstack_project_file, _kstack_workspace,
)
from app.services.project_service import ProjectService
from app.store.ecu_arch_store import EcuArchStore
from app.store.file_store import FileStore


@pytest.fixture(autouse=True)
def _force_offline(monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "openai_api_key", "", raising=False)


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    archs = EcuArchStore(data_dir=data)
    svc = ArchGenService(arch_store=archs, project_service=projects)
    return projects, archs, svc, data


def _arch(pid: str) -> EcuArchitecture:
    swc = Swc(
        id="swc.0", name="AntilockBrakingSwc", feature="Anti-lock braking",
        runnables=[
            Runnable(name="AntilockBraking_Init", event="InitEvent", code="    ;"),
            Runnable(name="AntilockBraking_Main", event="TimingEvent", periodMs=10.0, code="    ;"),
        ],
        ports=[
            PortInterface(name="Whl_In", direction="required", elements=["Signal"]),
            PortInterface(name="MV_Out", direction="provided", elements=["Status"]),
        ],
        pim=[PimVariable(name="AbsState", type="uint16", init="0")],
    )
    return EcuArchitecture(
        projectId=pid, ecuType="ABS", controller="NXP S32K144",
        ide="Keil MDK", toolchain=["ARM Compiler 6"],
        swcs=[swc],
        bsw=[BswModule(id="b0", name="Com", config=[ConfigParam(name="Signals", value=4)]),
             BswModule(id="b1", name="Dcm", config=[ConfigParam(name="Protocol", value="UDS")])],
        mcal=[McalModule(id="m0", name="Can", config=[ConfigParam(name="Baudrate", value=500)])],
    )


def test_kpa_written_with_full_architecture(wired):
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id))
    arch = svc.generate_artifacts(p.id)

    kpa_art = next(a for a in arch.artifacts if a.kind == "kstack_project")
    kpa = json.loads(Path(kpa_art.path).read_text(encoding="utf-8"))

    # device identity from the controller
    assert kpa["DevicePartNumber"] == "S32K144"
    assert kpa["DeviceVendor"] == "NXP"
    assert kpa["DeviceFamily"] == "S32K1xx"

    # every selected BSW + MCAL module referenced with a Config XML
    refs = {m["ShortName"] for m in kpa["ModuleRefs"]}
    assert refs == {"Com", "Dcm", "Can"}
    cfg_dir = Path(kpa["ConfigFolder"])
    for n in refs:
        assert (cfg_dir / f"{n}.xml").is_file()

    # SWC fully described: runnables, ports (provides/requires), PIM
    comp = kpa["Composition"]["Components"][0]
    assert comp["Name"] == "AntilockBrakingSwc"
    syms = {r["Symbol"] for r in comp["Runnables"]}
    assert syms == {"AntilockBraking_Init", "AntilockBraking_Main"}
    assert any(r["MinimumStartInterval"] == "0.01 s" for r in comp["Runnables"])
    assert comp["Provides"] and comp["Provides"][0]["Direction"] == 0
    assert comp["Requires"] and comp["Requires"][0]["Direction"] == 1
    assert comp["Pims"][0]["Name"] == "AbsState"
    assert comp["Pims"][0]["TypeName"] == "uint16"


def test_kpa_genfolder_syncs_with_toolchain(wired):
    """GenFolder must be the IDE project's src/bsw — where the buildable stubs
    are and where the Keil groups point — so K-Stack output replaces in place."""
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id))
    arch = svc.generate_artifacts(p.id)

    kpa_art = next(a for a in arch.artifacts if a.kind == "kstack_project")
    kpa = json.loads(Path(kpa_art.path).read_text(encoding="utf-8"))
    gen = Path(kpa["GenFolder"])
    assert gen == Path(arch.workspace.projectPath) / "src" / "bsw"
    # the stubs K-Stack will replace are already there (BSW + MCAL together)
    assert (gen / "Com.c").is_file()
    assert (gen / "Can.c").is_file()
    # and the Keil project references those same paths
    uv = next(Path(a.path) for a in arch.artifacts if a.path.endswith(".uvprojx"))
    text = uv.read_text(encoding="utf-8")
    assert ".\\src\\bsw\\Com.c" in text
    assert ".\\src\\bsw\\Can.c" in text  # MCAL entry points at src\bsw too


def test_existing_config_xml_never_overwritten(wired, tmp_path):
    projects, archs, svc, _data = wired
    ws = Path(os.environ["KSTACK_WORKSPACE"])
    (ws / "Config").mkdir(parents=True, exist_ok=True)
    (ws / "Config" / "Com.xml").write_text("<ModuleDto>engineer-tuned</ModuleDto>", encoding="utf-8")
    p = projects.create("X")
    archs.save(_arch(p.id))
    svc.generate_artifacts(p.id)
    assert "engineer-tuned" in (ws / "Config" / "Com.xml").read_text(encoding="utf-8")


def test_controller_from_setup_when_arch_missing_it(wired):
    """No controller on the architecture -> fall back to Project Setup's
    microcontroller so the .kpa carries NXP/S32K1xx/S32K144 (never GENERIC)
    and the Keil project uses the real device."""
    projects, archs, svc, _data = wired
    p = projects.create("X")
    p.setup.microcontroller = "S32K144"
    projects.store.save(p)
    a = _arch(p.id)
    a.controller = None
    archs.save(a)
    arch = svc.generate_artifacts(p.id)

    kpa_art = next(x for x in arch.artifacts if x.kind == "kstack_project")
    kpa = json.loads(Path(kpa_art.path).read_text(encoding="utf-8"))
    assert kpa["DevicePartNumber"] == "S32K144"
    assert kpa["DeviceVendor"] == "NXP"
    assert kpa["DeviceFamily"] == "S32K1xx"
    assert kpa["DevicePackage"] == "LQFP100"
    assert kpa["Target"] == "S32K144"

    uv = next(Path(x.path) for x in arch.artifacts if x.path.endswith(".uvprojx"))
    text = uv.read_text(encoding="utf-8")
    # without the S32 pack installed locally the project uses the safe ARMCM4
    # device (no 'device not found' / Pack Installer dialogs); the .kpa above
    # still carries the REAL part for K-Stack
    assert "<Device>ARMCM4</Device>" in text
    assert "Generic-MCU" not in text
    assert "Lite Kit" not in text  # marketing strings never reach <Device>


def test_sync_ide_picks_up_kstack_module_folders(wired):
    """After K-Stack generates per-module FOLDERS into src/bsw, sync-ide must
    rewrite the .uvprojx to include every generated source, drop the same-named
    flat stub, and add the generated header dirs to the include path."""
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id))
    arch = svc.generate_artifacts(p.id)
    root = Path(arch.workspace.projectPath)

    # simulate K-Stack output: module folder with sources + headers
    com_dir = root / "src" / "bsw" / "Com"
    (com_dir / "inc").mkdir(parents=True)
    (com_dir / "Com.c").write_text("void Com_Init(void){}", encoding="utf-8")
    (com_dir / "Com_Cfg.c").write_text("int com_cfg;", encoding="utf-8")
    (com_dir / "inc" / "Com.h").write_text("#pragma once", encoding="utf-8")

    res = BuildEnvService(arch_store=archs).sync_ide(p.id)
    assert res.updated is True

    uv = next(root.glob("*.uvprojx"))
    text = uv.read_text(encoding="utf-8")
    assert ".\\src\\bsw\\Com\\Com.c" in text          # generated sources in project
    assert ".\\src\\bsw\\Com\\Com_Cfg.c" in text
    assert "<FilePath>.\\src\\bsw\\Com.c</FilePath>" not in text  # flat stub dropped
    assert ".\\src\\bsw\\Com\\inc" in text            # header dir on include path
    assert ".\\src\\bsw;" in text or ".\\src\\bsw<" in text  # bsw root on include path
    assert ".\\src\\bsw\\Com;" in text or ".\\src\\bsw\\Com<" in text  # module root too
    # untouched stub modules stay in the project (still buildable)
    assert ".\\src\\bsw\\Can.c" in text

    # second sync with no changes -> no rewrite
    res2 = BuildEnvService(arch_store=archs).sync_ide(p.id)
    assert res2.updated is False


def test_sync_ide_is_ide_agnostic_iar(wired):
    """The sync must follow the CHOSEN toolchain — an IAR project gets its .ewp
    rebuilt with the K-Stack folder sources (nothing is hardcoded to Keil)."""
    projects, archs, svc, _data = wired
    p = projects.create("X")
    a = _arch(p.id)
    a.ide = "IAR Embedded Workbench"
    a.toolchain = ["IAR C/C++ Compiler"]
    archs.save(a)
    arch = svc.generate_artifacts(p.id)
    root = Path(arch.workspace.projectPath)
    assert list(root.glob("*.ewp")), "IAR project generated"

    com_dir = root / "src" / "bsw" / "Com"
    com_dir.mkdir(parents=True)
    (com_dir / "Com.c").write_text("void Com_Init(void){}", encoding="utf-8")

    res = BuildEnvService(arch_store=archs).sync_ide(p.id)
    assert res.updated is True
    ewp = next(root.glob("*.ewp")).read_text(encoding="utf-8")
    assert "$PROJ_DIR$\\src\\bsw\\Com\\Com.c" in ewp   # generated source listed
    assert "$PROJ_DIR$\\src\\bsw\\Com.c" not in ewp    # flat stub dropped


def test_pick_best_exe_never_chooses_runtime_helpers(tmp_path):
    """Regression: detection once picked createdump.exe (a .NET helper bundled
    with the Configurator). The ranked chooser must pick the product exe."""
    from app.services.build_env_service import KSTACK_SPEC, _pick_best_exe, _walk_for_exe
    app_dir = tmp_path / "KSTACK Configurator"
    app_dir.mkdir()
    helper = app_dir / "createdump.exe"
    helper.write_bytes(b"x" * 10)
    product = app_dir / "KSTACK Configurator.exe"
    product.write_bytes(b"x" * 100)
    other = app_dir / "somelib.exe"
    other.write_bytes(b"x" * 5000)

    picked = _pick_best_exe([str(helper), str(product), str(other)], KSTACK_SPEC)
    assert picked == str(product)
    # deep walk uses the same ranking
    assert _walk_for_exe([str(app_dir)], KSTACK_SPEC) == str(product)


def test_keil_scatter_is_used_not_auto_generated(wired):
    """Regression for linker L6031U: the project must point the linker at the
    generated .\\linker.sct (umfTarg=0), not an auto-generated Objects\\*.sct."""
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id))
    arch = svc.generate_artifacts(p.id)
    uv = next(Path(a.path) for a in arch.artifacts if a.path.endswith(".uvprojx"))
    text = uv.read_text(encoding="utf-8")
    assert "<umfTarg>0</umfTarg>" in text
    assert "<ScatterFile>.\\linker.sct</ScatterFile>" in text
    assert any(a.path.endswith("linker.sct") for a in arch.artifacts)


def test_workspace_and_kpa_detected_in_build_env(wired):
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_arch(p.id))
    svc.generate_artifacts(p.id)

    ws = _kstack_workspace()
    assert ws is not None
    kpa = _kstack_project_file(ws)
    assert kpa is not None and kpa.suffix == ".kpa"

    env = BuildEnvService(arch_store=archs).detect(p.id)
    assert env.kstackWorkspace == str(ws)
    assert env.kstackProject == str(kpa)
