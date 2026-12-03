"""The generated project must actually compile:
- valid C identifiers (no hyphens/spaces) even for features like "Anti-lock braking";
- PIM accessed via pointer dereference (matches the generated RTE signatures);
- Std_Types.h + Rte.c + BSW/MCAL buildable stubs are generated and wired into the
  Keil project, so the whole thing builds before AND after K-Stack replaces the stubs.
"""
from __future__ import annotations

import re

import pytest

from app.ai.arch_ai import _cid, _mock_arch
from app.models.ecu_arch import (
    BswModule, ConfigParam, EcuArchitecture, McalModule,
    PimVariable, PortInterface, Runnable, Swc,
)
from app.services.arch_gen_service import ArchGenService
from app.services.project_service import ProjectService
from app.store.ecu_arch_store import EcuArchStore
from app.store.file_store import FileStore

_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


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


def test_cid_makes_valid_identifiers():
    assert _IDENT.match(_cid("Anti-lock braking"))
    assert _IDENT.match(_cid("123 speed"))       # never starts with a digit
    assert _cid("") == "Swc"


def test_mock_swc_code_is_valid_c():
    parts = _mock_arch("ABS", "S32K144",
                       {"features": ["Anti-lock braking", "Vehicle speed estimation"]})
    for swc in parts["swcs"]:
        assert _IDENT.match(swc.name)
        for p in swc.ports:
            assert _IDENT.match(p.name)
        for r in swc.runnables:
            assert _IDENT.match(r.name)
            assert "-" not in (r.code or "")          # no invalid identifiers
        main = next(r for r in swc.runnables if r.event == "TimingEvent")
        assert "*Rte_Pim_" in main.code               # PIM used via pointer deref


def _full_arch(pid: str) -> EcuArchitecture:
    swc = Swc(
        id="swc.0", name="AntiLockBrakingSwc", feature="Anti-lock braking",
        runnables=[Runnable(
            name="AntiLockBraking_Main", event="TimingEvent", periodMs=10.0,
            code=("    uint16 v = 0U;\n"
                  "    (void)Rte_Read_AntiLockBraking_In_Signal(&v);\n"
                  "    *Rte_Pim_AntiLockBraking_state() = v;\n"
                  "    (void)Rte_Write_AntiLockBraking_Out_Status(v);"))],
        ports=[
            PortInterface(name="AntiLockBraking_In", direction="required", elements=["Signal"]),
            PortInterface(name="AntiLockBraking_Out", direction="provided", elements=["Status"]),
        ],
        pim=[PimVariable(name="AntiLockBraking_state", type="uint16", init="0")],
    )
    return EcuArchitecture(
        projectId=pid, ecuType="ABS", ide="Keil MDK", toolchain=["ARM Compiler 6"],
        swcs=[swc],
        bsw=[BswModule(id="bsw.0", name="Com", config=[ConfigParam(name="Signals", value=4)])],
        mcal=[McalModule(id="mcal.0", name="Can", config=[ConfigParam(name="Baudrate", value="500kbps")])],
    )


def test_compile_support_and_stubs_generated(wired):
    from pathlib import Path
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_full_arch(p.id))
    arch = svc.generate_artifacts(p.id)

    names = {Path(a.path).name for a in arch.artifacts}
    assert "Std_Types.h" in names          # base types
    assert "Rte.c" in names                # RTE accessor implementations
    assert "Com.c" in names and "Com.h" in names     # BSW stub
    assert "Can.c" in names and "Can.h" in names     # MCAL stub
    assert "main.c" in names

    by_name = {Path(a.path).name: Path(a.path) for a in arch.artifacts}
    # Rte.c implements the exact accessors the SWC calls (so it links)
    rte = by_name["Rte.c"].read_text(encoding="utf-8")
    assert "Rte_Read_AntiLockBraking_In_Signal(uint16 *value)" in rte
    assert "Rte_Write_AntiLockBraking_Out_Status(uint16 value)" in rte
    assert "Rte_Pim_AntiLockBraking_state(void)" in rte

    # the Keil project lists the app source, the RTE impl, and the BSW/MCAL stubs
    uvproj = next(by_name[k] for k in by_name if k.endswith(".uvprojx"))
    text = uvproj.read_text(encoding="utf-8")
    for f in ("AntiLockBrakingSwc.c", "main.c", "Rte.c", "Com.c", "Can.c"):
        assert f in text, f"{f} missing from Keil project"


def test_bsw_stub_is_buildable(wired):
    from pathlib import Path
    projects, archs, svc, _data = wired
    p = projects.create("X")
    archs.save(_full_arch(p.id))
    arch = svc.generate_artifacts(p.id)
    com_c = next(Path(a.path) for a in arch.artifacts if a.path.endswith("bsw\\Com.c") or a.path.endswith("bsw/Com.c"))
    body = com_c.read_text(encoding="utf-8")
    assert "void Com_Init(void)" in body     # compilable init stub
    assert '#include "Com.h"' in body
