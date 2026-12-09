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
    """The requirements read from the documents (the baseline's own hardware facts, feature HWF, left out)."""
    return {r["id"]: r for f in v["features"] if f["code"] != "HWF" for r in f["requirements"]}


def test_hardware_design_sees_only_the_hardware_related_requirements(proj):
    v = sa.view("p1", "hwdesign", base=proj)
    assert v["stageLabel"] == "Hardware Design"
    assert list(_reqs(v)) == ["PWR-REQ-001", "PWR-REQ-002"]          # a hardwired signal (KL15), a network requirement
    assert [f["code"] for f in v["features"]] == ["HWF", "PWR"]            # the project's ASIL B is a safety fact
    assert [r["id"] for r in v["features"][0]["requirements"]] == ["SAF-ASIL"]
    f = v["features"][1]
    assert f["code"] == "PWR" and f["otherRequirements"] == 2
    assert v["summary"]["total"] == 3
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


def test_specification_lists_every_requirement_decides_and_freezes_versions(proj, monkeypatch):
    svc = hw_spec.HwSpecService(proj)
    v = svc.view("p1")
    # nothing accepted on the analysis page yet: only the standards
    assert not [i for i in v["items"] if i["kind"] == "requirement"] and "No hardware requirement yet" in v["why"]
    assert {i["standard"] for i in v["items"]} >= {"ISO 26262-5", "ISO 16750-2", "ISO 7637-2", "CISPR 25", "ISO 10605", "AEC-Q100 / Q101 / Q200"}
    # accepted on the analysis page: their hardware requirements come in, accepted
    sa.review("p1", "hwdesign", ["HWF:SAF-ASIL", "PWR:PWR-REQ-001", "PWR:PWR-REQ-002"], "accepted", "Asha", base=proj)
    v = svc.view("p1")
    reqs = [i for i in v["items"] if i["kind"] == "requirement"]
    assert [i["id"] for i in reqs] == ["HW-REQ-HWF-001", "HW-REQ-PWR-001", "HW-REQ-PWR-002"] and reqs[1]["key"] == "PWR:PWR-REQ-001"
    assert all(i["state"] == "accepted" for i in reqs) and reqs[0]["category"] == "safety" and reqs[1]["category"] == "document"
    assert not v["canFreeze"] and "Decide every item" in v["why"] and v["openIds"][0].startswith("STD-")
    with pytest.raises(hw_spec.HwSpecError, match="why"):
        svc.decide("p1", ["STD-FS-01"], "excluded")
    svc.decide("p1", ["STD-FS-01", "STD-FS-02", "STD-FS-03"], "excluded", reason="QM project", by="Asha")
    svc.decide("p1", ["HW-REQ-PWR-002"], "edited", text="VCU_VehSts on PT-CAN every 20 ms, transceiver TJA1043.", by="Asha")
    # deciding in the list makes the system requirement's hardware requirement
    r2 = _reqs(sa.view("p1", "hwdesign", base=proj))["PWR-REQ-002"]
    assert r2["status"] == "accepted" and r2["links"]["hwr"]["id"] == "HW-REQ-PWR-002"
    svc.add("p1", "Thermal", "Board temperature below 105 °C at 85 °C ambient.", by="Asha")
    open_ = [i["id"] for i in svc.view("p1")["items"] if not i["state"]]
    v = svc.decide("p1", open_, "accepted", by="Asha")
    assert v["canFreeze"] and v["counts"]["excluded"] == 3 and v["openIds"] == []
    v = svc.freeze("p1", "Asha")
    assert v["frozen"] and v["version"] == "1.0" and v["frozenBy"] == "Asha"
    fr = svc.frozen("p1")
    assert fr["current"] and {r["id"] for r in fr["requirements"]} == {"HW-REQ-HWF-001", "HW-REQ-PWR-001", "HW-REQ-PWR-002", "HW-ADD-001"}
    assert next(r for r in fr["requirements"] if r["id"] == "HW-REQ-PWR-002")["text"].endswith("TJA1043.")
    with pytest.raises(hw_spec.HwSpecError, match="nothing changed"):
        svc.freeze("p1", "Asha")
    # an item changes (excluded now): a draft again, then 1.1; the system requirement is not for hardware
    v = svc.decide("p1", ["HW-REQ-PWR-001"], "excluded", reason="Covered by the board", by="Ravi")
    assert not v["frozen"] and any(c["id"] == "HW-REQ-PWR-001" and c["kind"] == "changed" for c in v["changes"])
    assert _reqs(sa.view("p1", "hwdesign", base=proj))["PWR-REQ-001"]["status"] == "na"
    assert not svc.frozen("p1")["current"]
    v = svc.freeze("p1", "Ravi")
    assert v["version"] == "1.1" and [x["version"] for x in v["versions"]] == ["1.1", "1.0"]
    with pytest.raises(hw_spec.HwSpecError, match="Only items you added"):
        svc.remove("p1", "STD-EL-01")


def test_a_requirement_with_an_open_question_stays_out_of_the_architecture(proj):
    sa.ask("p1", "hwdesign", "PWR:PWR-REQ-001", "Which wake level?", "Asha", base=proj)
    svc = hw_spec.HwSpecService(proj)
    assert "HW-REQ-PWR-001" not in [i["id"] for i in svc.view("p1")["items"]]
    with pytest.raises(hw_spec.HwSpecError, match="Unknown item"):
        svc.decide("p1", ["HW-REQ-PWR-001"], "accepted")


def test_the_baselines_own_hardware_is_listed_without_documents(tmp_path):
    from app.models.ecu_select import CanChannel, HardwareSetup, LinChannel, RequirementSignal
    sel = type("Sel", (), {"variantName": "KARNEX Open ECU TC4D7-High", "mcu": "TC4D7"})()
    hw = HardwareSetup(signals=[RequirementSignal(id="s1", name="HW_KL15_In", kind="di", pin="X1.02",
                                                  spec={"type": "Digital, active high", "sampling": "20 ms", "description": "Ignition"})],
                       canChannels=[CanChannel(name="PT-CAN")], linChannels=[LinChannel(name="LIN1")], crystalHz=20e6)
    app = type("App", (), {"asil": "ASIL B"})()
    f = sa._hw_facts({"hw": hw, "sel": sel, "apps": [app]})
    ids = [r["id"] for r in f["requirements"]]
    assert ids == ["SIG-HW_KL15_In", "NET-PT_CAN", "NET-LIN1", "BRD-01", "SAF-ASIL"]
    by = {r["id"]: r for r in f["requirements"]}
    assert by["SIG-HW_KL15_In"]["text"] == ("HW_KL15_In is a digital input; Digital, active high; sampling / debounce 20 ms; "
                                             "on pin X1.02; Ignition.")
    assert by["NET-PT_CAN"]["category"] == "network" and "120 Ω termination" in by["NET-PT_CAN"]["text"]
    assert "20 MHz" in by["BRD-01"]["text"] and by["SAF-ASIL"]["asil"] == "ASIL B"
    assert f["signals"][0]["pin"] == "X1.02" and f["signals"][0]["via"] == "hw"


def test_architecture_points_need_a_decision(tmp_path):
    from app.services.hw_design import HwDesignService
    d = HwDesignService(tmp_path).generate("p1", _sel())
    svc = hw_arch.HwArchService(tmp_path)
    v = svc.view("p1", d)
    secs = {p["section"] for p in v["points"]}
    assert secs >= {"Elements", "Interfaces", "Power modes", "MCU trade study", "Design decisions", "Budgets", "Safety"}
    assert v["undecided"] == len(v["points"]) and not any(p["decision"] for p in v["points"])
    assert v["sections"]["Elements"]["total"] == v["sections"]["Elements"]["decided"] + len(v["sections"]["Elements"]["open"])
    alt = next(p for p in v["points"] if p["kind"] == "option")
    with pytest.raises(hw_arch.HwArchError, match="accept it or exclude it"):
        svc.decide("p1", d, ["HWE-01"], "include")
    with pytest.raises(hw_arch.HwArchError, match="why"):
        svc.decide("p1", d, ["HWE-01"], "exclude")
    svc.decide("p1", d, [alt["id"]], "include", by="Asha")
    items = [p["id"] for p in v["points"] if p["kind"] == "item"]
    v = svc.decide("p1", d, items, "accept", by="Asha")
    others = [p["id"] for p in v["points"] if not p["decision"]]
    v = svc.decide("p1", d, others, "exclude", reason="Not this board", by="Asha")
    assert v["undecided"] == 0 and v["open"] == []
    # Accept all: every open point, alternatives too (accepted as evaluated, not chosen)
    svc.decide("p1", d, [p["id"] for p in v["points"]], "", by="Asha")
    v = svc.decide("p1", d, svc.view("p1", d)["open"], "accept", by="Asha")
    assert v["undecided"] == 0 and next(p for p in v["points"] if p["id"] == alt["id"])["decision"]["decision"] == "accept"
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
    assert st["archOpen"] is False and "Accept the hardware-related requirements" in st["archWhy"] and st["spec"] is None
    c.post(f"/api/projects/{p.id}/hw-design/generate", json={})
    r = c.post(f"/api/projects/{p.id}/hw-design/approve/arch", json={})
    assert r.status_code == 409 and "Decide every point" in r.json()["detail"]
    pts = c.get(f"/api/projects/{p.id}/hw-design").json()["archPoints"]["points"]
    assert c.post(f"/api/projects/{p.id}/hw-design/decide", json={"ids": [x["id"] for x in pts], "decision": "accept"}).status_code == 200
    # the standards of section 1 are still open
    sv = c.get(f"/api/projects/{p.id}/hw-design").json()["specOpen"]
    assert sv["undecided"] == len(hw_spec.STANDARDS) and sv["requirements"] == 0
    assert c.post(f"/api/projects/{p.id}/hw-design/approve/arch", json={}).json()["stages"]["arch"]["status"] == "approved"
    for fmt, magic in (("pdf", b"%PDF"), ("docx", b"PK")):
        r = c.get(f"/api/projects/{p.id}/hw-design/export?format={fmt}")
        assert r.status_code == 200 and r.content[:4].startswith(magic) and "Hardware_Architecture" in r.headers["content-disposition"]
    # an approved architecture stays open (projects from before the specification flow)
    assert c.get(f"/api/projects/{p.id}/hw-design").json()["archOpen"] is True


def test_a_baseline_without_documents_still_lists_its_hardware_and_freezes(tmp_path, monkeypatch):
    """BYD_VCU's SYS-BL v1.0 was taken during the set-up: no requirement document, but its frozen selection holds the
    H/W signals and channels. They are the list; accepting them and the standards lets the specification freeze."""
    from app.models.ecu_select import CanChannel, HardwareSetup, RequirementSignal
    (tmp_path / "p1").mkdir()
    hw = HardwareSetup(signals=[RequirementSignal(id="s1", name="HW_KL15_In", kind="di", spec={"type": "Digital"}),
                                RequirementSignal(id="s2", name="HW_Horn", kind="hsOut", spec={"type": "Smart high-side 7 A"})],
                       canChannels=[CanChannel(name="PT-CAN")])
    sel = type("Sel", (), {"variantName": "", "mcu": "TC4D7"})()
    monkeypatch.setattr(sa, "_stage_inputs", lambda pid, stage, base=None: {
        "baselineId": "", "baselineLabel": "SYS-BL v1.0", "apps": [], "hw": hw, "files": [], "sel": sel})
    svc = hw_spec.HwSpecService(tmp_path)
    v = svc.view("p1")
    assert not [i for i in v["items"] if i["kind"] == "requirement"]
    keys = [r["key"] for f in sa.view("p1", "hwdesign", base=tmp_path)["features"] for r in f["requirements"]]
    sa.review("p1", "hwdesign", keys, "accepted", "Asha", base=tmp_path)
    v = svc.view("p1")
    reqs = [i for i in v["items"] if i["kind"] == "requirement"]
    assert [i["category"] for i in reqs] == ["signal", "signal", "network", "board"]
    assert "Decide every item first: " in v["why"]
    v = svc.decide("p1", v["openIds"], "accepted", by="Asha")
    assert v["canFreeze"] and v["why"] == ""
    assert svc.freeze("p1", "Asha")["version"] == "1.0"
    a = sa.view("p1", "hwdesign", base=tmp_path)
    assert a["empty"].startswith("No requirement document could be read")
    assert {r["status"] for f in a["features"] for r in f["requirements"]} == {"accepted"}
