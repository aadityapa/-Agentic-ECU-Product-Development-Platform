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
    assert v["summary"] == {"total": 5, "reviewed": 0, "done": 0, "questions": 0, "linked": 0, "testable": 0, "covered": 0,
                            "pending": 0, "coverage": 0, "deferred": 0,
                            "review": {"pending": 5, "accepted": 0, "question": 0, "na": 0, "deferred": 0}}
    assert v["empty"] == ""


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
    # linked but not approved yet: both wait for their test cases' review and approval (no live-draft baseline here)
    assert v["summary"]["linked"] == 2 and v["summary"]["done"] == 0 and v["summary"]["pending"] == 2
    assert r["PWR-REQ-003"]["coverage"] == "draft" and r["PWR-REQ-001"]["coverage"] == "draft"


def test_software_design_allocates_to_swc_runnable_and_ports(proj):
    sa.review("p1", "swdesign", ["PWR:PWR-REQ-003"], "accepted", base=proj)
    v = sa.generate("p1", "swdesign", ["PWR:PWR-REQ-003"], base=proj)
    swr = _reqs(v)["PWR-REQ-003"]["links"]["swr"]
    assert swr["id"] == "SWR_PWR_003" and swr["swc"] == "Power_Mode_Management_SWC" and swr["runnable"] == "Power_Mode_Management_Main_10ms"
    ports = {p["port"]: p["route"] for p in swr["ports"]}
    assert ports["BMS_ContactorSts"].startswith("Com Rx · 0x2A0 BMS_Sts1")
    assert ports["VCU_MCU_EnaReq"].startswith("Com Tx · 0x0A0 VCU_TrqCmd")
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
    assert _reqs(sa.view("p1", "vv", base=proj))["PWR-REQ-001"]["status"] == "deferred"   # not in this baseline, a future release decides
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


def test_summary_counts_pending_review_and_accepted(proj):
    v = sa.view("p1", "swdesign", base=proj)
    assert v["summary"]["review"] == {"pending": 5, "accepted": 0, "question": 0, "na": 0, "deferred": 0}
    sa.review("p1", "swdesign", ["PWR:PWR-REQ-001", "PWR:PWR-REQ-002"], "accepted", base=proj)
    sa.ask("p1", "swdesign", "PWR:PWR-REQ-003", "Which delay?", base=proj)
    r = sa.view("p1", "swdesign", base=proj)["summary"]["review"]
    assert r["pending"] == 2 and r["accepted"] == 2 and r["question"] == 1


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


def test_sync_to_a_newer_baseline_shows_the_delta_and_drops_coverage_until_tests_are_approved(proj):
    """KARNEX 2026-12-08: V&V syncs to the selected baseline, sees what changed since the baseline its work was on,
    accepts the changes (the changed requirement waits for its test specification) and the coverage follows."""
    from app.services import test_catalogue as cat
    sa.view("p1", "vv", base=proj)
    bs = BaselineService(proj)
    bs.add_milestone("p1", "B-sample")
    mid = next(m["id"] for m in bs.load("p1")["milestones"] if m["name"] == "B-sample")
    b1 = bs.create("p1", mid, "first", reviewer="Lead", waiver="test project")
    bs.approve("p1", b1["id"])
    bs.select_stage("p1", "vv", b1["id"], "")
    v = sa.view("p1", "vv", base=proj)
    assert v["sync"] == {"basisId": b1["id"], "basisLabel": v["baselineLabel"], "behind": False} and v["delta"] is None
    # PWR-REQ-003 accepted and its transition test approved: covered
    sa.review("p1", "vv", ["PWR:PWR-REQ-003"], "accepted", base=proj)
    v = sa.generate("p1", "vv", ["PWR:PWR-REQ-003"], base=proj)
    assert _reqs(v)["PWR-REQ-003"]["coverage"] == "draft" and v["summary"]["pending"] == 1 and v["summary"]["coverage"] == 0
    with pytest.raises(cat.CatalogueError, match="reviewed before it is approved"):
        cat.approve("p1", b1["id"], None, name="Ravi", base=proj)
    cat.review("p1", b1["id"], ["TS_PWR_001"], "steps checked", "Asha", base=proj)
    assert _reqs(sa.view("p1", "vv", base=proj))["PWR-REQ-003"]["coverage"] == "in_review"
    cat.approve("p1", b1["id"], ["TS_PWR_001"], name="Ravi", base=proj)
    v = sa.view("p1", "vv", base=proj)
    assert _reqs(v)["PWR-REQ-003"]["coverage"] == "covered"
    assert (v["summary"]["testable"], v["summary"]["covered"], v["summary"]["coverage"]) == (1, 1, 100)
    # the next baseline changes PWR-REQ-003's text
    _project(proj / "p1", _docx("In PRE_READY, when BMS_ContactorSts = Closed for 50 ms, the VCU shall set VCU_MCU_EnaReq = Enable."),
             doc_id="d2", version=2)
    sa.view("p1", "swdesign", base=proj)
    b2 = bs.create("p1", mid, "second", reviewer="Lead", waiver="test project")
    bs.approve("p1", b2["id"])
    bs.select_stage("p1", "vv", b2["id"], "newer requirements")
    v = sa.view("p1", "vv", base=proj)
    assert v["sync"]["behind"] and v["sync"]["basisId"] == b1["id"]
    v = sa.sync("p1", "vv", "Asha", base=proj)
    assert not v["sync"]["behind"] and v["sync"]["basisId"] == b2["id"]
    d = v["delta"]
    assert d["fromId"] == b1["id"] and d["toId"] == b2["id"] and d["open"] == 1 and d["unchanged"] == 4
    it = d["items"][0]
    assert (it["id"], it["kind"], it["tests"]) == ("PWR-REQ-003", "changed", ["TS_PWR_001"])
    assert any(x["t"] == "add" and "50 ms" in x["s"] for x in it["diff"]) and any(x["t"] == "del" for x in it["diff"])
    # the unchanged transition test kept its approval in the new baseline
    row = next(t for t in cat.view("p1", b2["id"], proj)["tests"] if t["id"] == "TS_PWR_001")
    assert row["status"] == "approved" and row["carriedFrom"] == bs.label("p1", b1["id"])
    # accepted change: pending test specification, coverage drops
    v = sa.accept_changes("p1", "vv", None, "Asha", base=proj)
    r = _reqs(v)["PWR-REQ-003"]
    assert r["status"] == "accepted" and r["coverage"] == "no_tests" and v["summary"]["pending"] == 1 and v["summary"]["coverage"] == 0
    assert v["delta"]["open"] == 0 and v["delta"]["items"][0]["status"] == "accepted"
    # tests generated again for it: the carried approved test covers it
    v = sa.generate("p1", "vv", ["PWR:PWR-REQ-003"], base=proj)
    assert _reqs(v)["PWR-REQ-003"]["coverage"] == "covered" and v["summary"]["coverage"] == 100
    with pytest.raises(sa.SpecError, match="already on"):
        sa.sync("p1", "vv", base=proj)


def test_written_tests_go_to_the_catalogue_and_removed_requirements_retire_their_tests(proj):
    from app.services import test_catalogue as cat
    sa.view("p1", "vv", base=proj)
    bs = BaselineService(proj)
    bs.add_milestone("p1", "B-sample")
    mid = next(m["id"] for m in bs.load("p1")["milestones"] if m["name"] == "B-sample")
    b1 = bs.create("p1", mid, "first", reviewer="Lead", waiver="test project")
    bs.approve("p1", b1["id"])
    bs.select_stage("p1", "vv", b1["id"], "")
    sa.review("p1", "vv", ["IMM:IMM-REQ-001"], "accepted", base=proj)
    sa.generate("p1", "vv", ["IMM:IMM-REQ-001"], base=proj)
    rows = {t["id"]: t for t in cat.view("p1", b1["id"], proj)["tests"]}
    w = next(t for t in rows.values() if t["written"])
    assert w["id"].startswith("TS_IMM_R") and w["status"] == "draft" and w["requirement"].startswith("IMM-REQ-001")
    cat.review("p1", b1["id"], [w["id"]], "", "Asha", base=proj)
    cat.approve("p1", b1["id"], [w["id"]], name="Ravi", base=proj)
    # the immobilizer document is dropped from the next baseline: its requirement is removed
    docs = json.loads((proj / "p1" / "documents.json").read_text())
    (proj / "p1" / "documents.json").write_text(json.dumps([d for d in docs if d["id"] != "d9"]), encoding="utf-8")
    sa.view("p1", "swdesign", base=proj)
    b2 = bs.create("p1", mid, "second", reviewer="Lead", waiver="test project")
    bs.approve("p1", b2["id"])
    bs.select_stage("p1", "vv", b2["id"], "next")
    v = sa.sync("p1", "vv", "Asha", base=proj)
    gone = [i for i in v["delta"]["items"] if i["kind"] == "removed"]
    if gone:                          # the features come from the frozen applications: removed only when they changed
        v = sa.accept_changes("p1", "vv", [gone[0]["key"]], "Asha", base=proj)
        st = cat.view("p1", b2["id"], proj)
        assert all(t["status"] == "retired" for t in st["tests"] if t["id"] in gone[0]["tests"])


def test_must_change_answer_defers_the_requirement_out_of_this_baseline(proj):
    """KARNEX 2026-12-08: a requirement System Engineering must change is not supported in this baseline and is decided
    in a future release; it leaves coverage and comes back for review when a later baseline changes its text."""
    sa.review("p1", "vv", ["PWR:PWR-REQ-003"], "accepted", base=proj)
    sa.ask("p1", "vv", "PWR:PWR-REQ-004", "Which timeout?", "Asha", base=proj)
    sa.answer("p1", "Q-001", "The timeout changes to 500 ms in the next release.", "changed", "Ravi", base=proj)
    v = sa.view("p1", "vv", base=proj)
    r = _reqs(v)["PWR-REQ-004"]
    assert r["status"] == "deferred" and r["coverage"] == "deferred" and r["question"]["answer"].startswith("The timeout")
    assert v["summary"]["deferred"] == 1 and v["summary"]["testable"] == 1 and v["summary"]["questions"] == 0
    with pytest.raises(sa.SpecError, match="deferred"):
        sa.review("p1", "vv", ["PWR:PWR-REQ-004"], "accepted", base=proj)
    with pytest.raises(sa.SpecError, match="Accept PWR-REQ-004 first"):
        sa.generate("p1", "vv", ["PWR:PWR-REQ-004"], base=proj)


def test_system_requirement_reference_is_read():
    import docx
    d = docx.Document()
    t = d.add_table(rows=3, cols=4)
    for j, x in enumerate(["Req ID", "Requirement", "System Req", "ASIL"]):
        t.cell(0, j).text = x
    for j, x in enumerate(["PWR-REQ-001", "The VCU shall wake on KL15.", "SYS-REQ-012", "QM"]):
        t.cell(1, j).text = x
    for j, x in enumerate(["PWR-REQ-002", "The VCU shall sleep after 5 s (SYS-REQ-040).", "", "QM"]):
        t.cell(2, j).text = x
    b = io.BytesIO()
    d.save(b)
    rows, _ = requirement_rows("x.docx", b.getvalue())
    assert [(r["id"], r["sysRef"]) for r in rows] == [("PWR-REQ-001", "SYS-REQ-012"), ("PWR-REQ-002", "SYS-REQ-040")]


def test_an_empty_list_says_why(tmp_path):
    """A baseline taken while the project was still being set up holds no documents: the area says so."""
    d = tmp_path / "p2"
    _w(d / "project.json", {"id": "p2", "name": "ABS", "workflow": []})
    bs = BaselineService(tmp_path)
    bs.add_milestone("p2", "A-sample")
    mid = bs.load("p2")["milestones"][0]["id"]
    _w(d / "wizard_draft.json", {"step": 4, "scan": {"applications": [{"name": "ABS control"}]}})
    b = bs.create("p2", mid, "first", reviewer="Lead", waiver="set-up only")
    bs.approve("p2", b["id"])
    bs.select_stage("p2", "swdesign", b["id"], "")
    v = sa.view("p2", "swdesign", base=tmp_path)
    assert v["features"] == [] and "still being set up" in v["empty"] and "Create project" in v["empty"]


def test_the_register_shows_changes_on_each_requirement_and_keeps_removed_ones(proj):
    """KARNEX 2026-12-08: "System Specification Analysis should be created and mainted, it shouldn't be deleted and show
    the replica of the system specification Hence ID must be same or reference." The analysis is the register of the
    baseline's requirements with their own IDs: a change is shown on its requirement, accepting it is reviewing it, and a
    requirement a newer baseline removes stays listed as removed."""
    sa.view("p1", "vv", base=proj)
    bs = BaselineService(proj)
    bs.add_milestone("p1", "B-sample")
    mid = next(m["id"] for m in bs.load("p1")["milestones"] if m["name"] == "B-sample")
    b1 = bs.create("p1", mid, "first", reviewer="Lead", waiver="test project")
    bs.approve("p1", b1["id"])
    bs.select_stage("p1", "vv", b1["id"], "")
    sa.view("p1", "vv", base=proj)
    _project(proj / "p1", _docx("In PRE_READY, when BMS_ContactorSts = Closed for 50 ms, the VCU shall set VCU_MCU_EnaReq = Enable."),
             doc_id="d2", version=2)
    sa.view("p1", "swdesign", base=proj)
    b2 = bs.create("p1", mid, "second", reviewer="Lead", waiver="test project")
    bs.approve("p1", b2["id"])
    bs.select_stage("p1", "vv", b2["id"], "next")
    v = sa.sync("p1", "vv", "Asha", base=proj)
    r = _reqs(v)
    assert r["PWR-REQ-003"]["change"]["kind"] == "changed" and r["PWR-REQ-003"]["change"]["status"] == "open"
    assert r["PWR-REQ-001"]["change"] is None and v["retired"] == [] and not v["delta"]["first"]
    # reviewing it (Accept for test) is accepting the change
    v = sa.review("p1", "vv", ["PWR:PWR-REQ-003"], "accepted", "Asha", base=proj)
    assert _reqs(v)["PWR-REQ-003"]["change"]["status"] == "accepted" and v["delta"]["open"] == 0
    # a removed requirement stays in the register (here as a sync recorded before the register kept them)
    f = proj / "p1" / "spec_analysis.json"
    st = json.loads(f.read_text(encoding="utf-8"))
    st["stages"]["vv"]["delta"]["items"].append({"key": "PWR:PWR-REQ-009", "id": "PWR-REQ-009", "feature": "Power Mode Management",
                                                 "featureCode": "PWR", "kind": "removed", "oldText": "Old text.", "newText": "",
                                                 "diff": [], "tests": [], "status": "open", "by": "", "at": ""})
    f.write_text(json.dumps(st), encoding="utf-8")
    v = sa.view("p1", "vv", base=proj)
    gone = v["retired"][0]
    assert (gone["id"], gone["text"], gone["removedIn"], gone["accepted"]) == ("PWR-REQ-009", "Old text.", v["baselineLabel"], False)
    v = sa.accept_changes("p1", "vv", ["PWR:PWR-REQ-009"], "Asha", base=proj)
    assert v["retired"][0]["accepted"]


def test_an_earlier_baseline_without_requirements_is_a_first_analysis_not_changes(proj):
    sa.view("p1", "vv", base=proj)
    f = proj / "p1" / "spec_analysis.json"
    st = json.loads(f.read_text(encoding="utf-8"))
    st["stages"]["vv"]["delta"] = {"fromId": "b0", "fromLabel": "SYS-BL v1.0", "toId": "b1", "toLabel": "SYS-BL v2.0", "at": "", "by": "",
                                   "unchanged": 0, "carried": 0, "items": [
                                       {"key": "PWR:PWR-REQ-001", "id": "PWR-REQ-001", "feature": "x", "featureCode": "PWR", "kind": "added",
                                        "oldText": "", "newText": "t", "diff": [], "tests": [], "status": "open", "by": "", "at": ""}]}
    f.write_text(json.dumps(st), encoding="utf-8")
    v = sa.view("p1", "vv", base=proj)
    assert v["delta"]["first"] and v["delta"]["items"] == [] and v["delta"]["open"] == 0
    assert _reqs(v)["PWR-REQ-001"]["change"] is None


def test_a_baseline_is_read_once_then_kept(proj, monkeypatch):
    """KARNEX 2026-12-09: "Reading the requirements" on every visit. A baseline does not change: its requirements are
    read from its documents once, then kept (in memory and in a file), and the view is the same."""
    sa.view("p1", "swdesign", base=proj)
    bs = BaselineService(proj)
    bs.add_milestone("p1", "B-sample")
    mid = next(m["id"] for m in bs.load("p1")["milestones"] if m["name"] == "B-sample")
    b1 = bs.create("p1", mid, "first", reviewer="Lead", waiver="test project")
    bs.approve("p1", b1["id"])
    bs.select_stage("p1", "swdesign", b1["id"], "")
    first = sa.view("p1", "swdesign", base=proj)
    assert first["features"] and (proj / "p1" / "spec_analysis_cache").is_dir()
    calls = []
    real = sa._stage_inputs
    monkeypatch.setattr(sa, "_stage_inputs", lambda *a, **k: calls.append(a) or real(*a, **k))
    sa._MEM.clear()                                   # a restart: the file is read
    again = sa.view("p1", "swdesign", base=proj)
    assert calls == [] and again["features"] == first["features"] and again["baselineLabel"] == first["baselineLabel"]
    # reviews still show at once: they are not part of what is kept
    sa.review("p1", "swdesign", ["PWR:PWR-REQ-003"], "accepted", base=proj)
    assert _reqs(sa.view("p1", "swdesign", base=proj))["PWR-REQ-003"]["status"] == "accepted" and calls == []


def test_software_design_is_generated_then_confirmed_into_software_requirements(proj):
    """KARNEX 2026-12-09: "After Accepting, Accept status must me retained. but software requirement should be design by
    clicking on the button Generate Software Design … once user confirm then it should pushed to the Software
    Requirement section. Linking should there b/w the software requirement and System Specification Analysis"."""
    from app.services import sw_requirements as swr
    rows = lambda: [x for f in swr.view("p1", base=proj)["features"] for x in f["requirements"]]  # noqa: E731
    v = sa.review("p1", "swdesign", ["PWR:PWR-REQ-003"], "accepted", base=proj)
    r = _reqs(v)["PWR-REQ-003"]
    assert r["status"] == "accepted" and r["links"] is None          # accepting only accepts
    with pytest.raises(sa.SpecError, match="Generate the software design"):
        sa.confirm_design("p1", "swdesign", ["PWR:PWR-REQ-003"], base=proj)
    v = sa.generate("p1", "swdesign", ["PWR:PWR-REQ-003"], base=proj)
    r = _reqs(v)["PWR-REQ-003"]
    assert r["status"] == "accepted" and r["links"]["swr"]["id"] == "SWR_PWR_003" and r["links"]["confirmed"] is False
    assert rows() == [] and v["summary"]["linked"] == 0              # a draft: not in Software requirements yet
    v = sa.confirm_design("p1", "swdesign", ["PWR:PWR-REQ-003"], "Asha", base=proj)
    r = _reqs(v)["PWR-REQ-003"]
    assert r["links"]["confirmed"] is True and r["links"]["confirmedBy"] == "Asha" and v["summary"]["linked"] == 1
    row = next(x for x in rows() if x["id"] == "SWR_PWR_003")
    assert row["parentKey"] == "PWR:PWR-REQ-003" and row["parentId"] == "PWR-REQ-003"   # linked to the system requirement
    # generated again: it stays in Software requirements
    v = sa.generate("p1", "swdesign", ["PWR:PWR-REQ-003"], base=proj)
    assert _reqs(v)["PWR-REQ-003"]["links"]["confirmed"] is True and any(x["id"] == "SWR_PWR_003" for x in rows())
    # a design generated before confirming existed counts as sent
    assert sa._sent({"swr": {"id": "x"}}) and not sa._sent({"swr": {"id": "x"}, "confirmed": False}) and not sa._sent(None)
