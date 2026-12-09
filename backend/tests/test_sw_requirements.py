"""Software requirements in Software Design (KARNEX, 2026-12-08: "Let's implement the Software Requirement")."""
from __future__ import annotations

import pytest

from app.services import progress
from app.services import spec_analysis as sa
from app.services import sw_requirements as swr

from tests.test_spec_analysis import proj  # noqa: F401 - the fixture


def _rows(v):
    return {r["id"]: r for f in v["features"] for r in f["requirements"]}


def _generated(base):
    sa.view("p1", "swdesign", base=base)
    sa.review("p1", "swdesign", ["PWR:PWR-REQ-003", "PWR:PWR-REQ-001"], "accepted", base=base)
    sa.generate("p1", "swdesign", ["PWR:PWR-REQ-003", "PWR:PWR-REQ-001"], base=base)
    sa.confirm_design("p1", "swdesign", ["PWR:PWR-REQ-003", "PWR:PWR-REQ-001"], base=base)   # sent to Software requirements


def test_empty_until_requirements_are_generated(proj):  # noqa: F811
    v = swr.view("p1", base=proj)
    assert v["summary"]["total"] == 0 and "press Generate" in v["empty"]


def test_generated_requirements_are_listed_by_feature_with_their_parent_and_allocation(proj):  # noqa: F811
    _generated(proj)
    v = swr.view("p1", base=proj)
    pwr = next(f for f in v["features"] if f["code"] == "PWR")
    assert [r["id"] for r in pwr["requirements"]] == ["SWR_PWR_001", "SWR_PWR_003"] and pwr["accepted"] == 2
    r = _rows(v)["SWR_PWR_003"]
    assert r["source"] == "generated" and r["parentId"] == "PWR-REQ-003" and r["status"] == "draft"
    assert r["swc"] == "Power_Mode_Management_SWC" and r["runnable"].startswith("Power_Mode_Management_Main_") and {p["port"] for p in r["ports"]} == {"BMS_ContactorSts", "VCU_MCU_EnaReq"}
    assert v["summary"] == {"total": 2, "draft": 2, "reviewed": 0, "approved": 0, "suspect": 0, "derived": 0, "orphan": 0}


def test_review_then_approve_by_another_person_and_edit_goes_back_to_draft(proj, monkeypatch):  # noqa: F811
    _generated(proj)
    with pytest.raises(swr.SwReqError, match="reviewed before"):
        swr.approve("p1", ["SWR_PWR_003"], name="Ravi", base=proj)
    swr.review("p1", ["SWR_PWR_003"], "Asha", "asha", base=proj)
    # sign-in on: no user, no approval
    monkeypatch.setenv("ECU_AUTH", "1")
    with pytest.raises(PermissionError, match="Sign in"):
        swr.approve("p1", ["SWR_PWR_003"], None, base=proj)
    # sign-in off: the approver types a name
    monkeypatch.setenv("ECU_AUTH", "0")
    v = swr.approve("p1", None, name="Ravi", base=proj)
    r = _rows(v)["SWR_PWR_003"]
    assert r["status"] == "approved" and r["approvedBy"] == "Ravi" and r["reviewedBy"] == "Asha"
    assert [x["id"] for x in swr.approved("p1", base=proj)] == ["SWR_PWR_003"]
    with pytest.raises(swr.SwReqError, match="reason"):
        swr.edit("p1", "SWR_PWR_003", {"text": "When BMS_ContactorSts = Closed for 20 ms, SWC_Pwr shall set VCU_MCU_EnaReq = Enable."}, "", by="Asha", base=proj)
    v = swr.edit("p1", "SWR_PWR_003", {"text": "When BMS_ContactorSts = Closed for 20 ms, SWC_Pwr shall set VCU_MCU_EnaReq = Enable."},
                 "Debounce agreed with the BMS supplier.", by="Asha", base=proj)
    r = _rows(v)["SWR_PWR_003"]
    assert r["status"] == "draft" and r["edited"] and r["text"].startswith("When BMS_ContactorSts = Closed for 20 ms")
    assert r["overridden"] == ["text"] and [x["what"] for x in r["versions"]] == ["Generated", "Edited"]
    assert v["history"][0]["what"].startswith("Edited (Requirement): Debounce agreed")


def _json(base):
    import json
    return json.loads((base / "p1" / "sw_requirements.json").read_text(encoding="utf-8"))


def test_every_field_can_be_edited_checked_kept_over_generate_and_reset(proj):  # noqa: F811
    _generated(proj)
    gen = _rows(swr.view("p1", base=proj))["SWR_PWR_003"]
    ports = gen["ports"] + [{"port": "VCU_Diag", "direction": "require", "signal": "VCU_Diag", "route": "from another SWC (RTE)"}]
    for bad, match in (({"asil": "ASIL E"}, "ASIL"), ({"swc": "1Bad"}, "C identifier"), ({"periodMs": 0}, "1 to 10000"),
                       ({"ports": ports + ports[-1:]}, "twice"), ({"colour": "red"}, "Unknown field"), ({}, "Nothing changed")):
        with pytest.raises(swr.SwReqError, match=match):
            swr.edit("p1", "SWR_PWR_003", bad, "why", base=proj)
    v = swr.edit("p1", "SWR_PWR_003", {"type": "Timing", "asil": "ASIL C", "verification": "Analysis", "criterion": "Within 10 ms",
                                       "priority": "High", "swc": "PowerMode_SWC", "runnable": "Run_Pwr_10ms", "periodMs": 10,
                                       "ports": ports, "dem": ["Dem event for DTC P0A1F00"]}, "Architecture review", by="Asha", base=proj)
    r = _rows(v)["SWR_PWR_003"]
    assert (r["type"], r["asil"], r["verification"], r["priority"], r["swc"], r["periodMs"], r["code"]) == \
        ("Timing", "ASIL C", "Analysis", "High", "PowerMode_SWC", 10, "PowerMode_SWC.c")
    assert "VCU_Diag" in {p["port"] for p in r["ports"]} and r["dem"] == ["Dem event for DTC P0A1F00"]
    assert r["generated"]["swc"] == "Power_Mode_Management_SWC" and "swc" in r["overridden"] and r["parentId"] == "PWR-REQ-003"
    # Generate again: the edit stays
    sa.generate("p1", "swdesign", ["PWR:PWR-REQ-003"], base=proj)
    r = _rows(swr.view("p1", base=proj))["SWR_PWR_003"]
    assert r["swc"] == "PowerMode_SWC" and not r["conflict"] and not r["suspect"]
    v = swr.reset("p1", "SWR_PWR_003", "Back to the generated design", base=proj)
    r = _rows(v)["SWR_PWR_003"]
    assert r["swc"] == "Power_Mode_Management_SWC" and not r["edited"] and r["versions"][-1]["what"] == "Reset to the generated version"
    with pytest.raises(swr.SwReqError, match="not edited"):
        swr.reset("p1", "SWR_PWR_003", base=proj)


def test_generate_changing_an_edited_requirement_makes_it_suspect_with_a_three_way_compare(proj):  # noqa: F811
    import json
    _generated(proj)
    swr.edit("p1", "SWR_PWR_003", {"periodMs": 20, "priority": "High"}, "Slower is enough", base=proj)
    st = _json(proj)
    st["items"]["SWR_PWR_003"]["base"]["runnable"] = "Run_Pwr_OLD"     # as if Generate gave another runnable when it was edited
    (proj / "p1" / "sw_requirements.json").write_text(json.dumps(st), encoding="utf-8")
    r = _rows(swr.view("p1", base=proj))["SWR_PWR_003"]
    assert r["suspect"] and r["status"] == "draft" and [c["field"] for c in r["conflict"]] == ["runnable"]
    assert r["conflict"][0]["base"] == "Run_Pwr_OLD" and r["conflict"][0]["new"] == r["generated"]["runnable"]
    with pytest.raises(swr.SwReqError, match="mine"):
        swr.resolve("p1", "SWR_PWR_003", "both", base=proj)
    v = swr.resolve("p1", "SWR_PWR_003", "merge", {"runnable": "Run_Pwr_Merged"}, by="Asha", base=proj)
    r = _rows(v)["SWR_PWR_003"]
    assert not r["suspect"] and r["runnable"] == "Run_Pwr_Merged" and r["periodMs"] == 20 and r["versions"][-1]["what"].startswith("Merged")
    st = _json(proj)
    st["items"]["SWR_PWR_003"]["base"]["runnable"] = "Run_Pwr_OLD"
    (proj / "p1" / "sw_requirements.json").write_text(json.dumps(st), encoding="utf-8")
    r = _rows(swr.resolve("p1", "SWR_PWR_003", "new", base=proj))["SWR_PWR_003"]
    assert not r["edited"] and not r["suspect"] and r["periodMs"] == r["generated"]["periodMs"]
    with pytest.raises(swr.SwReqError, match="nothing to compare"):
        swr.resolve("p1", "SWR_PWR_003", "mine", base=proj)


def test_ask_system_engineering_instead_of_editing(proj):  # noqa: F811
    _generated(proj)
    v = swr.ask_system_engineering("p1", "SWR_PWR_003", "Is 10 ms debounce enough for the contactor?", by="Asha", base=proj)
    r = _rows(v)["SWR_PWR_003"]
    assert r["parentQuestion"].startswith("Q-") and r["orphan"]
    assert any(q["reqId"] == "PWR-REQ-003" and q["status"] == "open" for q in sa.view("p1", "swdesign", base=proj)["questions"])
    swr.add_derived("p1", "PWR", "The SWC shall check its inputs.", "Plausibility.", base=proj)
    with pytest.raises(swr.SwReqError, match="derived"):
        swr.ask_system_engineering("p1", "SWR_PWR_D01", "x", base=proj)


def test_derived_requirement_needs_a_rationale_and_can_be_deleted_until_approved(proj, monkeypatch):  # noqa: F811
    _generated(proj)
    with pytest.raises(swr.SwReqError, match="rationale"):
        swr.add_derived("p1", "PWR", "The SWC shall check its inputs every cycle.", "", base=proj)
    v = swr.add_derived("p1", "PWR", "The SWC shall check its inputs every cycle.", "Plausibility of the inputs (ISO 26262-6).", base=proj)
    d = _rows(v)["SWR_PWR_D01"]
    assert d["source"] == "derived" and d["swc"] == "Power_Mode_Management_SWC" and d["rationale"].startswith("Plausibility")
    assert v["summary"]["derived"] == 1
    monkeypatch.setenv("ECU_AUTH", "0")
    swr.review("p1", ["SWR_PWR_D01"], "Asha", base=proj)
    swr.approve("p1", ["SWR_PWR_D01"], name="Ravi", base=proj)
    with pytest.raises(swr.SwReqError, match="reopen"):
        swr.delete_derived("p1", "SWR_PWR_D01", base=proj)
    swr.reopen("p1", ["SWR_PWR_D01"], base=proj)
    v = swr.delete_derived("p1", "SWR_PWR_D01", base=proj)
    assert "SWR_PWR_D01" not in _rows(v)
    with pytest.raises(swr.SwReqError, match="System specification analysis"):
        swr.delete_derived("p1", "SWR_PWR_003", base=proj)


def test_a_withdrawn_parent_blocks_the_review_and_progress_carries_the_summary(proj):  # noqa: F811
    _generated(proj)
    sa.review("p1", "swdesign", ["PWR:PWR-REQ-001"], "", base=proj)          # acceptance withdrawn
    r = _rows(swr.view("p1", base=proj))["SWR_PWR_001"]
    assert r["orphan"]
    with pytest.raises(swr.SwReqError, match="no longer accepted"):
        swr.review("p1", ["SWR_PWR_001"], "Asha", base=proj)
    assert progress.gather(proj / "p1")["swRequirements"]["total"] == 2


@pytest.mark.parametrize("fmt", ["pdf", "docx"])
def test_export(proj, fmt):  # noqa: F811
    _generated(proj)
    data, media, name = swr.export("p1", fmt, base=proj)
    assert data[:4] in (b"%PDF", b"PK\x03\x04") and name.endswith(f".{fmt}") and media


def test_api_answers(proj, monkeypatch):  # noqa: F811
    from fastapi.testclient import TestClient

    from app.api import sw_requirements as api
    from app.main import app

    _generated(proj)
    monkeypatch.setattr(api, "_exists", lambda pid: None)
    from app.core.config import settings
    monkeypatch.setattr(settings, "data_dir", str(proj))
    c = TestClient(app)
    assert c.get("/api/projects/p1/sw-requirements").json()["summary"]["total"] == 2
    assert c.post("/api/projects/p1/sw-requirements/derived", json={"feature": "XX", "text": "x", "rationale": "y"}).status_code == 400
    r = c.put("/api/projects/p1/sw-requirements/SWR_PWR_003", json={"changes": {"priority": "Low"}, "reason": "Not urgent"})
    assert r.status_code == 200 and c.post("/api/projects/p1/sw-requirements/SWR_PWR_003/reset", json={}).status_code == 200
    assert c.put("/api/projects/p1/sw-requirements/SWR_PWR_003", json={"text": "x y z"}).status_code == 400     # no reason
    assert c.post("/api/projects/p1/sw-requirements/SWR_PWR_003/resolve", json={"choice": "mine"}).status_code == 400
    r = c.get("/api/projects/p1/sw-requirements/export?format=docx")
    assert r.status_code == 200 and "Software_Requirements" in r.headers["content-disposition"]
