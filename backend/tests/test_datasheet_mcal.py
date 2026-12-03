"""P2 — datasheet-driven MCAL profile + full-option ARXML."""
from __future__ import annotations

import pathlib
import tempfile

from app.services.datasheet_service import DatasheetService
from app.ai import arch_ai


def _svc():
    d = pathlib.Path(tempfile.mkdtemp())
    return DatasheetService(data_dir=d), d


def test_profile_from_catalog_has_all_options():
    svc, _ = _svc()
    prof = svc.profile("p1", "S32K344")
    names = {p.name for p in prof.peripherals}
    assert {"Mcu", "Can", "Adc", "Eth", "Hsm"} <= names  # flags + core present
    can = next(p for p in prof.peripherals if p.name == "Can")
    assert "CanFD" in can.options and "Mailboxes" in can.options  # all options kept


def test_datasheet_text_detects_peripherals():
    svc, _ = _svc()
    # simulate an uploaded datasheet mentioning I2C (not implied by flags)
    svc.aux.save("p2", "datasheet", "ds.txt", b"This MCU has I2C and FlexPWM and QSPI.")
    prof = svc.profile("p2", "S32K344")
    names = {p.name for p in prof.peripherals}
    assert "I2c" in names
    assert prof.source == "datasheet"


def test_mock_arch_builds_mcal_from_profile():
    svc, _ = _svc()
    prof = svc.profile("p3", "TC387QP")
    ctx = {"features": ["Core"], "datasheetProfile": prof.model_dump()}
    parts, _prov = arch_ai.generate_architecture("ADAS", "TC387QP", ["GCC"], ctx)
    mcal_names = {m.name for m in parts["mcal"]}
    # every profiled peripheral becomes an MCAL module with all its options
    assert mcal_names == {p.name for p in prof.peripherals}
    can = next(m for m in parts["mcal"] if m.name == "Can")
    assert len(can.config) >= 5  # options retained as ECUC params
