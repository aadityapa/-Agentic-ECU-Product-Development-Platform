"""Hardware Design: System specification analysis (hardware-related requirements, HW-REQ allocated to the architecture),
the hardware specification (requirements + automotive hardware standards, decide, freeze 1.0 / 1.1) and the
architecture's points to decide before approval (KARNEX, 2026-12-08)."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.services import hw_arch, hw_spec
from app.services import spec_analysis as sa
from tests.test_hw_design import _sel
from tests.test_spec_analysis import _docx, _imm_docx, _project, IMM


@pytest.fixture()
def proj(tmp_path):
    _project(tmp_path / "p1", _docx())
    _project(tmp_path / "p1", _imm_docx(), doc_id="d9", name=IMM)
    return tmp_path


def _reqs(v):
    return {r["id"]: r for f in v["features"] for r in f["requirements"]}


def test_hardware_design_sees_only_the_hardware_related_requirements(proj):
    v = sa.view("p1", "hwdesign", base=proj)
    assert v["stageLabel"] == "Hardware Design"
    assert list(_reqs(v)) == ["PWR-REQ-001", "PWR-REQ-002"]          # a hardwired signal (KL15), a network requirement
    f = v["features"][0]
    assert f["code"] == "PWR" and f["otherRequirements"] == 2 and len(v["features"]) == 1
    assert v["summary"]["total"] == 2
    # the other stages still see every requirement
    assert len(_reqs(sa.view("p1", "swdesign", base=proj))) == 5
    assert sa.hw_related({"type": "Functional", "text": "The supply current in sleep shall be below 100 uA.", "signals": []}, f=type("F", (), {"sigs": {}})())


def test_hw_requirement_is_allocated_to_the_architecture(proj):
    from app.services.hw_design import HwDesignService
    sa.review("p1", "hwdesign", ["PWR:PWR-REQ-001", "PWR:PWR-REQ-002"], "accepted", "Asha", base=proj)
    v = sa.generate("p1", "hwdesign", ["PWR:PWR-REQ-001"], base=proj)
    hwr = _reqs(v)["PWR-REQ-001"]["links"]["hwr"]
    assert hwr["id"] == "HW-REQ-PWR-001" and hwr["sysRef"] == "PWR-REQ-001"
    assert hwr["allocation"][0]["signal"] == "HW_KL15_In" and hwr["note"].startswith("No hardware architecture yet")
    # with a design: the element, interface and circuit of the signal
    sel = _sel()
    sel.hardware.signals[0].name = "HW_KL15_In"
    HwDesignService(proj).generate("p1", sel)
    v = sa.generate("p1", "hwdesign", ["PWR:PWR-REQ-001", "PWR:PWR-REQ-002"], base=proj)
    a = _reqs(v)["PWR-REQ-001"]["links"]["hwr"]["allocation"][0]
    assert (a["element"], a["interface"], a["elementName"]) == ("HWE-04", "IF-HW_KL15_In", "Digital inputs ×1")
    assert a["circuit"] == "Wake-capable switch input"
    net = _reqs(v)["PWR-REQ-002"]["links"]["hwr"]["allocation"]
    assert net[0]["element"] == "HWE-10" and "transceiver" in net[0]["what"]
    with pytest.raises(sa.SpecError, match="a hardware requirement"):
        sa.review("p1", "hwdesign", ["PWR:PWR-REQ-002"], "", base=proj)
        sa.generate("p1", "hwdesign", ["PWR:PWR-REQ-002"], base=proj)


def test_specification_decide_and_freeze_versions(proj, monkeypatch):
    svc = hw_spec.HwSpecService(proj)
    v = svc.view("p1")
    assert v["counts"]["requirements"] == 0 and not v["canFreeze"] and "No hardware requirement yet" in v["why"]
    assert {i["standard"] for i in v["items"]} >= {"ISO 26262-5", "ISO 16750-2", "ISO 7637-2", "CISPR 25", "ISO 10605", "AEC-Q100 / Q101 / Q200"}
    sa.review("p1", "hwdesign", ["PWR:PWR-REQ-001", "PWR:PWR-REQ-002"], "accepted", base=proj)
    sa.generate("p1", "hwdesign", ["PWR:PWR-REQ-001", "PWR:PWR-REQ-002"], base=proj)
    v = svc.view("p1")
    assert [i["id"] for i in v["items"] if i["kind"] == "requirement"] == ["HW-REQ-PWR-001", "HW-REQ-PWR-002"]
    with pytest.raises(hw_spec.HwSpecError, match="Decide every item"):
        svc.freeze("p1", "Asha")
    with pytest.raises(hw_spec.HwSpecError, match="why"):
        svc.decide("p1", ["STD-FS-01"], "excluded")
    svc.decide("p1", ["STD-FS-01", "STD-FS-02", "STD-FS-03"], "excluded", reason="QM project", by="Asha")
    svc.decide("p1", ["HW-REQ-PWR-002"], "edited", text="VCU_VehSts on PT-CAN every 20 ms, transceiver TJA1043.", by="Asha")
    svc.add("p1", "Thermal", "Board temperature below 105 °C at 85 °C ambient.", by="Asha")
    open_ = [i["id"] for i in svc.view("p1")["items"] if not i["state"]]
    v = svc.decide("p1", open_, "accepted", by="Asha")
    assert v["canFreeze"] and v["counts"]["excluded"] == 3
    v = svc.freeze("p1", "Asha")
    assert v["frozen"] and v["version"] == "1.0" and v["frozenBy"] == "Asha"
    fr = svc.frozen("p1")
    assert fr["current"] and {r["id"] for r in fr["requirements"]} == {"HW-REQ-PWR-001", "HW-REQ-PWR-002", "HW-ADD-001"}
    assert next(r for r in fr["requirements"] if r["id"] == "HW-REQ-PWR-002")["text"].endswith("TJA1043.")
    with pytest.raises(hw_spec.HwSpecError, match="nothing changed"):
        svc.freeze("p1", "Asha")
    # a requirement changes (accepted again after an edit of the analysis): a draft again, then 1.1
    sa.review("p1", "hwdesign", ["PWR:PWR-REQ-001"], "", base=proj)
    v = svc.view("p1")
    assert not v["frozen"] and any(c["id"] == "HW-REQ-PWR-001" and c["kind"] == "removed" for c in v["changes"])
    assert not svc.frozen("p1")["current"]
    v = svc.freeze("p1", "Ravi")
    assert v["version"] == "1.1" and [x["version"] for x in v["versions"]] == ["1.1", "1.0"]
    with pytest.raises(hw_spec.HwSpecError, match="Only items you added"):
        svc.remove("p1", "STD-EL-01")


def test_architecture_points_need_a_decision(tmp_path):
    from app.services.hw_design import HwDesignService
    d = HwDesignService(tmp_path).generate("p1", _sel())
    svc = hw_arch.HwArchService(tmp_path)
    v = svc.view("p1", d)
    secs = {p["section"] for p in v["points"]}
    assert secs >= {"Elements", "Interfaces", "Power modes", "MCU trade study", "Design decisions", "Budgets", "Safety"}
    assert v["undecided"] == len(v["points"]) and not any(p["decision"] for p in v["points"])
    alt = next(p for p in v["points"] if p["kind"] == "option")
    with pytest.raises(hw_arch.HwArchError, match="include it or exclude it"):
        svc.decide("p1", d, [alt["id"]], "accept")
    with pytest.raises(hw_arch.HwArchError, match="why"):
        svc.decide("p1", d, ["HWE-01"], "exclude")
    svc.decide("p1", d, [alt["id"]], "include", by="Asha")
    items = [p["id"] for p in v["points"] if p["kind"] == "item"]
    v = svc.decide("p1", d, items, "accept", by="Asha")
    others = [p["id"] for p in v["points"] if not p["decision"]]
    v = svc.decide("p1", d, others, "exclude", reason="Not this board", by="Asha")
    assert v["undecided"] == 0
    # a regenerated design keeps the decisions of points that did not change
    d2 = HwDesignService(tmp_path).generate("p1", _sel())
    assert svc.view("p1", d2)["undecided"] == 0


def test_api_locks_the_architecture_until_the_specification_is_frozen(tmp_path, monkeypatch):
    from app.api import hw_design as api
    from app.main import app
    from app.services.hw_design import HwDesignService
    from app.services.project_service import ProjectService
    from app.store.file_store import FileStore

    projects = ProjectService(store=FileStore(data_dir=tmp_path))
    p = projects.create("VCU")
    monkeypatch.setattr(api, "store", FileStore(data_dir=tmp_path))
    monkeypatch.setattr(api, "_svc", lambda: HwDesignService(tmp_path))
    monkeypatch.setattr(api, "HwSpecService", lambda: hw_spec.HwSpecService(tmp_path))
    monkeypatch.setattr(api, "HwArchService", lambda: hw_arch.HwArchService(tmp_path))
    monkeypatch.setattr(api, "_system", lambda pid: (_sel(), None, "", ""))
    c = TestClient(app)
    st = c.get(f"/api/projects/{p.id}/hw-design").json()
    assert st["archOpen"] is False and "Freeze the hardware specification" in st["archWhy"] and st["spec"] is None
    c.post(f"/api/projects/{p.id}/hw-design/generate", json={})
    r = c.post(f"/api/projects/{p.id}/hw-design/approve/arch", json={})
    assert r.status_code == 409 and "Decide every point" in r.json()["detail"]
    pts = c.get(f"/api/projects/{p.id}/hw-design").json()["archPoints"]["points"]
    for kind, dec in (("item", "accept"), ("option", "include")):
        ids = [x["id"] for x in pts if x["kind"] == kind]
        assert c.post(f"/api/projects/{p.id}/hw-design/decide", json={"ids": ids, "decision": dec}).status_code == 200
    assert c.post(f"/api/projects/{p.id}/hw-design/approve/arch", json={}).json()["stages"]["arch"]["status"] == "approved"
    # an approved architecture stays open (projects from before the specification flow)
    assert c.get(f"/api/projects/{p.id}/hw-design").json()["archOpen"] is True
