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
    assert r["swc"] == "SWC_Pwr" and r["runnable"].startswith("Run_Pwr_") and {p["port"] for p in r["ports"]} == {"R_BMS_ContactorSts", "P_VCU_MCU_EnaReq"}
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
    v = swr.edit("p1", "SWR_PWR_003", "When BMS_ContactorSts = Closed for 20 ms, SWC_Pwr shall set VCU_MCU_EnaReq = Enable.", by="Asha", base=proj)
    r = _rows(v)["SWR_PWR_003"]
    assert r["status"] == "draft" and r["edited"] and r["text"].startswith("When BMS_ContactorSts = Closed for 20 ms")
    assert v["history"][0]["what"] == "Text edited: back to Draft"


def test_derived_requirement_needs_a_rationale_and_can_be_deleted_until_approved(proj, monkeypatch):  # noqa: F811
    _generated(proj)
    with pytest.raises(swr.SwReqError, match="rationale"):
        swr.add_derived("p1", "PWR", "The SWC shall check its inputs every cycle.", "", base=proj)
    v = swr.add_derived("p1", "PWR", "The SWC shall check its inputs every cycle.", "Plausibility of the inputs (ISO 26262-6).", base=proj)
    d = _rows(v)["SWR_PWR_D01"]
    assert d["source"] == "derived" and d["swc"] == "SWC_Pwr" and d["rationale"].startswith("Plausibility")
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
    r = c.get("/api/projects/p1/sw-requirements/export?format=docx")
    assert r.status_code == 200 and "Software_Requirements" in r.headers["content-disposition"]
