"""Hardware Design phase: the design generated from the System Engineering outputs."""
from __future__ import annotations

import pytest

from app.models.ecu_select import (CanChannel, EcuSelection, HardwareSetup, IoRequirement, LinChannel,
                                   RequirementSignal, VariantMatch)
from app.services.hw_design import STAGES, HwDesignService, NoSystemData, board_fixed, trace_width_mm


def _sig(i, name, kind, type_, desc=""):
    return RequirementSignal(id=f"s{i}", name=name, kind=kind, spec={"type": type_, "description": desc})


def _sel(variant="high") -> EcuSelection:
    sigs = [
        _sig(1, "HW_KL15_In", "di", "Digital, active high, wake-capable", "Ignition. Diagnosis: plausibility"),
        _sig(2, "HW_APS1_Volt", "ai", "Analog ratiometric 0-5 V, 12-bit", "Throttle track 1. Diagnosis: OOR <0.25 V"),
        _sig(3, "HW_APS2_Volt", "ai", "Analog ratiometric 0-5 V, 12-bit", "Throttle track 2"),
        _sig(4, "HW_KL30_Volt", "ai", "Analog (divider 1:8, 12-bit ADC)", "Battery voltage"),
        _sig(5, "HW_CoolantTemp", "ai", "Analog NTC 10k, 12-bit", "Coolant temperature"),
        _sig(6, "HW_MainRelay", "lsOut", "Low-side driver 1 A", "Main (power-hold) relay"),
        _sig(7, "HW_LoBeam", "pwmOut", "Smart high-side 7 A, PWM 200 Hz", "Low beam"),
        _sig(8, "HW_Horn", "hsOut", "Smart high-side 7 A", "Horn"),
        _sig(9, "HW_FanPwm", "pwmOut", "PWM low-side 25 kHz", "Fan"),
    ]
    return EcuSelection(
        projectId="p1", ecuNo=1, ecuName="VCU – Vehicle Control Unit", category="Powertrain",
        requirement=IoRequirement(di=1, ai=4, hsOut=1, lsOut=1, pwmOut=2, can=2, lin=1),
        variantId=variant, variantName="Karnex Open ECU — High variant" if variant else "",
        mcu="Infineon AURIX TC4D7XP" if variant else "",
        matches=[VariantMatch(variantId="high", variantName="Karnex Open ECU — High variant", tier="High",
                              mcu="TC4D7XP", status="full", score=100)],
        hardware=HardwareSetup(signals=sigs,
                               canChannels=[CanChannel(name="Body CAN"), CanChannel(name="Diag CAN", terminated=False)],
                               linChannels=[LinChannel(name="LIN1")]))


@pytest.fixture()
def svc(tmp_path):
    return HwDesignService(data_dir=tmp_path)


def test_board_mode_reuses_the_fixed_board(svc):
    d = svc.generate("p1", _sel())
    assert d.boardMode == "board"
    assert d.mcu == "Infineon AURIX TC4D7XP"
    assert d.mcuStudy.candidates[0].chosen and "TC4D7XP" in d.mcuStudy.chosen
    assert {b.resource for b in d.budgets} >= {"Analog inputs", "CAN"}
    an = next(b for b in d.budgets if b.resource == "Analog inputs")
    assert (an.used, an.available) == (4, 8)


def test_new_mode_picks_mcu_and_sizes_io(svc):
    d = svc.generate("p1", _sel(variant=""))
    assert d.boardMode == "new"
    assert d.mcu and d.mcu == d.mcuStudy.chosen
    an = next(b for b in d.budgets if b.resource == "Analog inputs")
    assert an.available == 5 and an.note.startswith("planned")
    assert any("covers every signal" in x for x in d.decisions)


def test_board_fixed_flag():
    s = _sel()
    assert board_fixed(s)
    assert not board_fixed(_sel(variant=""))


def test_aspice_architecture_sections_are_traced(svc):
    d = svc.generate("p1", _sel())
    ids = [r.id for r in d.requirements]
    assert len(ids) == len(set(ids)) and ids[0] == "HWR-001"
    # every signal has a requirement, every requirement an element and a verification criterion
    sources = {r.source for r in d.requirements}
    assert all(s.name in sources for s in _sel().hardware.signals)
    assert all(r.element and r.verification for r in d.requirements)
    el_ids = {e.id for e in d.elements}
    assert all(r.element in el_ids for r in d.requirements)
    assert any(m.mode == "Power-hold" for m in d.modes)          # the main relay gives a power-hold mode
    assert any("HW_KL15_In" in m.entry for m in d.modes)          # the wake input wakes it from sleep
    assert any(sm.topic == "HW_APS1_Volt / HW_APS2_Volt" for sm in d.safety)
    assert not d.asilStated and any("ASIL" in a for a in d.assumptions)


def test_circuits_from_signal_specs(svc):
    d = svc.generate("p1", _sel())
    c = {x.signal: x for x in d.circuits}
    assert c["HW_KL30_Volt"].block == "Voltage divider 1:8" and c["HW_KL30_Volt"].values.startswith("70 kΩ")
    assert c["HW_CoolantTemp"].block.startswith("NTC 10")
    assert c["HW_LoBeam"].block == "Smart high-side 7 A, PWM 200 Hz" and "GTM" in c["HW_LoBeam"].mcuResource
    assert c["HW_FanPwm"].block.startswith("Low-side") and "25 kHz" in c["HW_FanPwm"].block
    assert c["HW_KL15_In"].mcuResource.startswith("SBC wake")
    assert "120 Ω" in c["Body CAN"].values and "No termination" in c["Diag CAN"].values


def test_schematic_pcb_layout_bom(svc):
    d = svc.generate("p1", _sel())
    assert [s.name for s in d.sheets][:2] == ["Power supply", "MCU core"]
    assert len(d.nets) == len(d.circuits)
    assert any(r.item == "Trace width 7 A" for r in d.pcb)
    assert "2 oz" in next(r.value for r in d.pcb if r.item == "Stack-up")
    assert any(z.zone == "Networks" for z in d.layout)
    bom = {b.function: b for b in d.bom}
    assert bom["MCU"].part == "Infineon AURIX TC4D7XP"
    assert bom["CAN FD transceiver"].qty == 2
    assert bom["Smart high-side switch 7 A"].qty == 2


def test_trace_width_grows_with_current():
    assert trace_width_mm(1) < trace_width_mm(3) < trace_width_mm(7)
    assert trace_width_mm(0.1) == 0.15


def test_approve_and_regenerate_versions(svc):
    svc.generate("p1", _sel())
    d = svc.approve("p1", "arch", by="KARNEX")
    assert d.stages["arch"].status == "approved" and d.stages["arch"].version == "1.0"
    d = svc.generate("p1", _sel())
    assert d.stages["arch"].status == "draft" and d.stages["arch"].version == "1.1"
    d = svc.approve("p1", "arch")
    assert d.stages["arch"].version == "2.0"
    assert set(d.stages) == set(STAGES)


def test_needs_signals(svc):
    s = _sel()
    s.hardware.signals = []
    with pytest.raises(NoSystemData):
        svc.generate("p1", s)
    with pytest.raises(NoSystemData):
        svc.approve("p2", "arch")


def test_builtin_review_without_ai(svc, monkeypatch):
    monkeypatch.setattr("app.core.config.settings.openai_api_key", "")
    svc.generate("p1", _sel())
    d = svc.review("p1")
    assert d.reviewProvider == "built-in"
    assert any("ASIL" in f.finding for f in d.review)


def test_api_generate_review_approve(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.core.config import settings
    from app.main import app
    from app.store import file_store

    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(settings, "openai_api_key", "")
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path / "data")
    (tmp_path / "data").mkdir()
    monkeypatch.setenv("ECU_AUTH", "0")
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "VCU"}).json()["id"]
    st = c.get(f"/api/projects/{pid}/hw-design").json()
    assert st["design"] is None and st["ready"] is False and "H/W Signals" in st["reason"]
    assert c.post(f"/api/projects/{pid}/hw-design/generate", json={}).status_code == 409
    sel = _sel()
    sel.projectId = pid
    (tmp_path / "data" / pid / "ecu_selection.json").write_text(sel.model_dump_json(), encoding="utf-8")
    st = c.get(f"/api/projects/{pid}/hw-design").json()
    assert st["ready"] and st["boardFixed"]
    d = c.post(f"/api/projects/{pid}/hw-design/generate", json={"mode": "new"}).json()
    assert d["boardMode"] == "new" and d["requirements"]
    assert c.post(f"/api/projects/{pid}/hw-design/review").json()["reviewProvider"] == "built-in"
    d = c.post(f"/api/projects/{pid}/hw-design/approve/bom", json={"by": "KARNEX"}).json()
    assert d["stages"]["bom"]["status"] == "approved"
    assert c.post(f"/api/projects/{pid}/hw-design/approve/nope", json={}).status_code == 400
    assert c.get("/api/projects/nope/hw-design").status_code == 404


def test_api_reports_the_stage_baseline(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import hw_design as api
    from app.core.config import settings
    from app.main import app
    from app.store import file_store

    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(settings, "openai_api_key", "")
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path / "data")
    (tmp_path / "data").mkdir()
    monkeypatch.setenv("ECU_AUTH", "0")
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "VCU"}).json()["id"]
    monkeypatch.setattr(api, "_system", lambda _pid: (_sel(), None, "b1", "SYS-BL v1.1"))
    d = c.post(f"/api/projects/{pid}/hw-design/generate", json={}).json()
    assert d["baselineId"] == "b1" and d["baselineLabel"] == "SYS-BL v1.1"
    monkeypatch.setattr(api, "_system", lambda _pid: (_sel(), None, "b2", "SYS-BL v1.2"))
    st = c.get(f"/api/projects/{pid}/hw-design").json()
    assert (st["stageBaselineId"], st["stageBaselineLabel"]) == ("b2", "SYS-BL v1.2")
    assert st["design"]["baselineId"] == "b1"          # the screen compares the two and offers to regenerate


def test_asil_from_project_information(svc, tmp_path):
    (tmp_path / "p1").mkdir()
    (tmp_path / "p1" / "info.json").write_text('{"compliance": {"asil": "C"}}', encoding="utf-8")
    d = svc.generate("p1", _sel())
    assert d.asilTarget == "C" and d.asilStated
    assert next(e for e in d.elements if e.id == "HWE-03").asil == "C"
    assert not any("ASIL" in a for a in d.assumptions)
