"""System specification analysis in Software Design and V&V (KARNEX, 2026-12-08)."""
from __future__ import annotations

import io
import json

import pytest

from app.services import progress
from app.services import spec_analysis as sa
from app.services.baseline_service import BaselineService
from app.services.feature_spec import requirement_rows

DOC = "VCU2W_FS_01_PWR_Power_Mode.docx"
IMM = "VCU2W_FS_02_IMM_Immobilizer.docx"


def _imm_docx() -> bytes:
    import docx
    d = docx.Document()
    d.add_paragraph("Immobilizer")
    d.add_heading("4 Interfaces", 1)
    d.add_heading("4.1 CAN Inputs", 2)
    t = d.add_table(rows=2, cols=3)
    for j, v in enumerate(["Signal", "Source", "Description"]):
        t.cell(0, j).text = v
    for j, v in enumerate(["SKM_AuthResp", "SKM / Body-CAN / 0x421 SKM_Auth", "Response | Cycle / timeout: 100 ms / 300 ms"]):
        t.cell(1, j).text = v
    d.add_heading("4.2 Internal Outputs", 2)
    t = d.add_table(rows=2, cols=3)
    for j, v in enumerate(["Signal", "Destination", "Description"]):
        t.cell(0, j).text = v
    for j, v in enumerate(["IMM_Unlocked", "VCU internal", "Released"]):
        t.cell(1, j).text = v
    d.add_paragraph("IMM-REQ-001: A valid SKM_AuthResp shall set IMM_Unlocked.")
    b = io.BytesIO()
    d.save(b)
    return b.getvalue()


def _docx(req_text3: str = "In PRE_READY, when BMS_ContactorSts = Closed, the VCU shall set VCU_MCU_EnaReq = Enable and enter READY.") -> bytes:
    import docx
    d = docx.Document()
    d.add_paragraph("Power Mode Management")
    d.add_heading("1 Purpose", 1)
    d.add_paragraph("The feature manages the vehicle power modes from sleep to ready to drive and back.")
    d.add_heading("4 Interfaces", 1)

    def table(rows):
        t = d.add_table(rows=len(rows), cols=len(rows[0]))
        for i, r in enumerate(rows):
            for j, v in enumerate(r):
                t.cell(i, j).text = v

    d.add_heading("4.1 CAN Inputs", 2)
    table([["Signal", "Source", "Description"],
           ["BMS_ContactorSts", "BMS / PT-CAN / 0x2A0 BMS_Sts1", "Main contactor status [0=Open, 1=Precharging, 2=Closed] | Cycle / timeout: 20 ms / 100 ms | Init: 0"],
           ["HW_KL15_In", "Hardwired pin X1.02 (input)", "Ignition. Digital, active high | Cycle / timeout: 10 ms, debounce 20 ms | Init: 0"]])
    d.add_heading("4.2 CAN Outputs", 2)
    table([["Signal", "Destination", "Description"],
           ["VCU_VehState", "PT-CAN / 0x0D0 VCU_VehSts -> MCU", "Vehicle state [0=SLEEP, 1=STANDBY, 2=PRE_READY, 3=READY] | Cycle: 20 ms (Cyclic) | Init: 0"],
           ["VCU_MCU_EnaReq", "PT-CAN / 0x0A0 VCU_TrqCmd -> MCU", "Enable request [0=Disable, 1=Enable] | Cycle: 10 ms (Cyclic) | Init: 0"]])
    d.add_heading("5 State machine", 1)
    table([["State", "Description"], ["STANDBY", "Low voltage on"], ["PRE_READY", "HV closing"], ["READY", "Ready to drive"]])
    table([["ID", "From", "To", "Condition", "Action"],
           ["T03", "PRE_READY", "READY", "BMS_ContactorSts=Closed", "VCU_MCU_EnaReq=Enable"]])
    d.add_heading("6 Requirements", 1)
    table([["Req ID", "Requirement", "ASIL", "Verification"],
           ["PWR-REQ-001", "On HW_KL15_In = 1 the VCU shall leave SLEEP and enter STANDBY.", "QM", "Test"],
           ["PWR-REQ-002", "The VCU shall send VCU_VehSts every 20 ms with VCU_VehState initialised to 0.", "QM", "Test"],
           ["PWR-REQ-003", req_text3, "ASIL B", "Test"],
           ["PWR-REQ-004", "On PWR_tHVCloseTimeout the VCU shall quickly open the contactors.", "ASIL B", "Test"]])
    b = io.BytesIO()
    d.save(b)
    return b.getvalue()


def _w(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def _project(d, doc: bytes, doc_id="d1", version=1, name=DOC):
    _w(d / "project.json", {"id": d.name, "name": "VCU", "workflow": []})
    docs = json.loads((d / "documents.json").read_text()) if (d / "documents.json").is_file() else []
    docs.append({"id": doc_id, "filename": name, "sha256": doc_id, "version": version})
    _w(d / "documents.json", docs)
    (d / "blobs").mkdir(parents=True, exist_ok=True)
    (d / "blobs" / f"{doc_id}__{name}").write_bytes(doc)


@pytest.fixture()
def proj(tmp_path):
    _project(tmp_path / "p1", _docx())
    _project(tmp_path / "p1", _imm_docx(), doc_id="d9", name=IMM)
    return tmp_path


def _reqs(v):
    return {r["id"]: r for f in v["features"] for r in f["requirements"]}


def test_requirement_rows_reads_the_requirement_table():
    rows, text = requirement_rows(DOC, _docx())
    assert [r["id"] for r in rows] == ["PWR-REQ-001", "PWR-REQ-002", "PWR-REQ-003", "PWR-REQ-004"]
    assert rows[2]["asil"] == "ASIL B" and rows[0]["verification"] == "Test" and rows[0]["where"] == "6 Requirements"
    assert "BMS_ContactorSts" in text


def test_view_lists_features_with_signals_and_requirements(proj):
    v = sa.view("p1", "vv", base=proj)
    assert v["baselineId"] == "" and [f["code"] for f in v["features"]] == ["PWR", "IMM"]
    f = v["features"][0]
    assert f["code"] == "PWR" and f["short"] == "FS_01" and not f["derived"]
    assert {s["name"]: s["out"] for s in f["signals"]} == {"BMS_ContactorSts": False, "HW_KL15_In": False,
                                                           "VCU_VehState": True, "VCU_MCU_EnaReq": True}
    r = _reqs(v)
    assert r["PWR-REQ-003"]["signals"] == ["BMS_ContactorSts", "VCU_MCU_EnaReq"]
    assert r["PWR-REQ-003"]["key"] == "PWR:PWR-REQ-003" and r["PWR-REQ-003"]["status"] == ""
    assert r["PWR-REQ-002"]["type"] == "Network" and r["PWR-REQ-001"]["type"] == "Functional"
    notes = " ".join(r["PWR-REQ-004"]["notes"])
    assert "PWR_tHVCloseTimeout has no value" in notes and '"quickly"' in notes
    assert r["IMM-REQ-001"]["signals"] == ["SKM_AuthResp", "IMM_Unlocked"] and r["IMM-REQ-001"]["where"]
    assert v["summary"] == {"total": 5, "reviewed": 0, "done": 0, "questions": 0, "linked": 0}


def test_generate_needs_an_accepted_requirement(proj):
    with pytest.raises(sa.SpecError, match="Accept PWR-REQ-003 first"):
        sa.generate("p1", "vv", ["PWR:PWR-REQ-003"], base=proj)


def test_vv_links_the_transition_test_and_writes_one_when_none_matches(proj):
    sa.review("p1", "vv", ["PWR:PWR-REQ-003", "PWR:PWR-REQ-001"], "accepted", "Asha", base=proj)
    v = sa.generate("p1", "vv", ["PWR:PWR-REQ-003", "PWR:PWR-REQ-001"], base=proj)
    r = _reqs(v)
    t3 = r["PWR-REQ-003"]["links"]["tests"]
    assert [t["id"] for t in t3] == ["TS_PWR_001"] and t3[0]["fromSpec"]
    assert any("VCU_MCU_EnaReq" in e for e in t3[0]["expected"])
    t1 = r["PWR-REQ-001"]["links"]["tests"]
    assert t1[0]["id"] == "TS_PWR_R001" and t1[0]["manual"] and not t1[0]["fromSpec"]
    assert v["summary"]["done"] == 2 and v["summary"]["linked"] == 2


def test_software_design_allocates_to_swc_runnable_and_ports(proj):
    sa.review("p1", "swdesign", ["PWR:PWR-REQ-003"], "accepted", base=proj)
    v = sa.generate("p1", "swdesign", ["PWR:PWR-REQ-003"], base=proj)
    swr = _reqs(v)["PWR-REQ-003"]["links"]["swr"]
    assert swr["id"] == "SWR_PWR_003" and swr["swc"] == "SWC_Pwr" and swr["runnable"] == "Run_Pwr_10ms"
    ports = {p["port"]: p["route"] for p in swr["ports"]}
    assert ports["R_BMS_ContactorSts"].startswith("Com Rx · 0x2A0 BMS_Sts1")
    assert ports["P_VCU_MCU_EnaReq"].startswith("Com Tx · 0x0A0 VCU_TrqCmd")
    # each stage keeps its own review
    assert _reqs(sa.view("p1", "vv", base=proj))["PWR-REQ-003"]["status"] == ""


def test_question_answered_no_change_closes_in_this_baseline(proj):
    v = sa.ask("p1", "vv", "PWR:PWR-REQ-004", "What is PWR_tHVCloseTimeout?", "Asha", base=proj)
    r = _reqs(v)["PWR-REQ-004"]
    assert r["status"] == "question" and r["question"]["id"] == "Q-001" and v["summary"]["questions"] == 1
    with pytest.raises(sa.SpecError, match="open question"):
        sa.review("p1", "vv", ["PWR:PWR-REQ-004"], "accepted", base=proj)
    # System Engineering's baseline gate waits for the answer
    gate = next(g for g in progress.syseng_gates(proj / "p1") if g["area"] == "questions")
    assert not gate["ok"] and gate["text"] == "1 question open"
    sa.answer("p1", "Q-001", "300 ms, in the calibration table.", "no_change", "Ravi", base=proj)
    v = sa.view("p1", "vv", base=proj)
    r = _reqs(v)["PWR-REQ-004"]
    assert r["status"] == "answered" and r["question"]["answer"].startswith("300 ms") and v["summary"]["questions"] == 0
    assert next(g for g in progress.syseng_gates(proj / "p1") if g["area"] == "questions")["ok"]
    sa.review("p1", "vv", ["PWR:PWR-REQ-004"], "accepted", base=proj)
    assert _reqs(sa.view("p1", "vv", base=proj))["PWR-REQ-004"]["status"] == "accepted"


def test_withdraw_reopens_the_review(proj):
    sa.ask("p1", "swdesign", "PWR:PWR-REQ-002", "Why 20 ms?", base=proj)
    v = sa.withdraw("p1", "Q-001", base=proj)
    assert _reqs(v)["PWR-REQ-002"]["status"] == "" and v["questions"][0]["status"] == "withdrawn"


def test_changed_requirement_in_a_new_baseline_resets_review_and_makes_links_suspect(proj):
    """A question answered "changed": the requirement changes in the draft and comes with the next baseline."""
    sa.view("p1", "vv", base=proj)                 # the features are read (applications.json) before the baseline
    bs = BaselineService(proj)
    ms = bs.add_milestone("p1", "B-sample")
    mid = next(m["id"] for m in bs.load("p1")["milestones"] if m["name"] == "B-sample") if isinstance(ms, dict) else ms
    b1 = bs.create("p1", mid, "first", reviewer="Lead", waiver="test project")
    bs.approve("p1", b1["id"])
    bs.select_stage("p1", "vv", b1["id"], "")
    v = sa.view("p1", "vv", base=proj)
    assert v["baselineId"] == b1["id"] and v["baselineLabel"]
    sa.review("p1", "vv", ["PWR:PWR-REQ-003"], "accepted", base=proj)
    sa.generate("p1", "vv", ["PWR:PWR-REQ-003"], base=proj)
    sa.ask("p1", "vv", "PWR:PWR-REQ-001", "Which wake sources?", base=proj)
    sa.answer("p1", "Q-001", "CAN wake-up too: the requirement changes.", "changed", base=proj)
    assert _reqs(sa.view("p1", "vv", base=proj))["PWR-REQ-001"]["status"] == "question"   # waits for the next baseline
    # System Engineering edits the document; the next baseline carries the new text
    _project(proj / "p1", _docx("In PRE_READY, when BMS_ContactorSts = Closed for 50 ms, the VCU shall set VCU_MCU_EnaReq = Enable."),
             doc_id="d2", version=2)
    sa.view("p1", "swdesign", base=proj)
    b2 = bs.create("p1", mid, "second", reviewer="Lead", waiver="test project")
    bs.approve("p1", b2["id"])
    bs.select_stage("p1", "vv", b2["id"], "Q-001 answered")
    r = _reqs(sa.view("p1", "vv", base=proj))
    assert r["PWR-REQ-003"]["changed"] and r["PWR-REQ-003"]["status"] == "" and r["PWR-REQ-003"]["suspect"]
    assert r["PWR-REQ-002"]["status"] == ""


def test_progress_carries_the_summary(proj):
    sa.view("p1", "vv", base=proj)
    assert progress.gather(proj / "p1")["specAnalysis"]["vv"]["total"] == 5


def test_api_answers(proj, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import spec_analysis as api
    from app.main import app

    monkeypatch.setattr(api, "_exists", lambda pid: None)
    monkeypatch.setattr(sa, "_dir", lambda pid, base=None: proj / pid)
    c = TestClient(app)
    assert c.get("/api/projects/p1/spec-analysis/xx").status_code == 400
    got = c.get("/api/projects/p1/spec-analysis/questions").json()
    assert got == {"questions": [], "open": 0}
