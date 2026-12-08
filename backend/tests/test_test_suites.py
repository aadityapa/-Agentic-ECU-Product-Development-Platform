"""Software validation: approved test cases per baseline and test suites on a released software (KARNEX, 2026-12-08)."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app.generate import test_spec as ts
from app.services import progress
from app.services import test_catalogue as cat
from app.services.test_suites import SuiteConflict, SuiteError, TestSuiteService

PWR = {
    "name": "Power Mode", "document": "VCU2W_FS_01_PWR_Power_Mode.docx", "asil": "ASIL B",
    "inputs": [
        {"name": "BMS_ContactorSts", "via": "can", "info": "Main contactor status [0=Open, 1=Precharging, 2=Closed] | Source: BMS / PT-CAN / 0x2A0 BMS_Sts1 | Cycle / timeout: 20 ms / 100 ms | Init: 0"},
        {"name": "HW_KL15_In", "via": "hw", "info": "Ignition | Source: Hardwired pin X1.02 (input) | Data type: Digital, active high | Cycle / timeout: 10 ms, debounce 20 ms | Init: 0"},
    ],
    "outputs": [
        {"name": "VCU_VehState", "via": "can", "info": "Vehicle state [0=SLEEP, 1=STANDBY, 2=PRE_READY, 3=READY] | Destination: PT-CAN / 0x0D0 VCU_VehSts -> MCU | Cycle: 20 ms (Cyclic) | Init: 0"},
        {"name": "VCU_MCU_EnaReq", "via": "can", "info": "Enable request [0=Disable, 1=Enable] | Destination: PT-CAN / 0x0A0 VCU_TrqCmd -> MCU | Cycle: 10 ms (Cyclic) | Init: 0"},
    ],
    "states": [{"name": n, "description": ""} for n in ("SLEEP", "STANDBY", "PRE_READY", "READY")],
    "transitions": [
        {"id": "T01", "source": "SLEEP", "target": "STANDBY", "condition": "HW_KL15_In=1", "action": ""},
        {"id": "T03", "source": "PRE_READY", "target": "READY", "condition": "BMS_ContactorSts=Closed", "action": "VCU_MCU_EnaReq=Enable"},
    ],
}


def _spec(*_a, **_k):
    return ts.specification([PWR], [], [])


def _w(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def _setup(d):
    """An approved baseline BL-001 (V&V works on it), one in review BL-002, a release built on BL-001 and one without."""
    _w(d / "project.json", {"id": d.name, "name": "VCU", "workflow": []})
    _w(d / "baselines.json", {
        "milestones": [{"id": "M1", "name": "B-sample", "order": 1}],
        "baselines": [{"id": "BL-001", "label": "SYS-BL v1.0", "version": "1.0", "status": "approved", "milestoneId": "M1"},
                      {"id": "BL-002", "label": "SYS-BL v1.1", "version": "1.1", "status": "review", "milestoneId": "M1"}],
        "stages": {"vv": {"baselineId": "BL-001"}}, "crs": []})
    _w(d / "releases" / "releases.json", {"nextVersion": "1.3.0", "releases": [
        {"id": "REL-001", "version": "1.2.0", "createdAt": "2026-12-08T08:00:00+00:00",
         "baseline": {"baselineId": "BL-001", "label": "SYS-BL v1.0", "milestone": "B-sample"},
         "files": [{"name": "VCU_1.2.0_SYS-BL-v1.0.hex", "kind": "hex", "sha256": "ab" * 32},
                   {"name": "VCU_1.2.0_SYS-BL-v1.0.map", "kind": "map", "sha256": "cd" * 32}]},
        {"id": "REL-002", "version": "0.9.0", "createdAt": "2026-12-01T08:00:00+00:00",
         "baseline": {"baselineId": "", "label": "No baseline"}, "files": []}]})


@pytest.fixture()
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(cat, "spec_for", _spec)
    monkeypatch.setenv("ECU_AUTH", "0")
    _setup(tmp_path / "p1")
    return tmp_path


def _approve_all(data):
    cat.review("p1", "BL-001", None, "", "Asha", base=data)
    return cat.approve("p1", "BL-001", None, name="Ravi", base=data)


def test_catalogue_review_then_approval_per_baseline(data):
    v = cat.view("p1", base=data)
    assert v["baselineId"] == "BL-001" and v["baselineLabel"] == "SYS-BL v1.0"
    ids = [t["id"] for t in v["tests"]]
    assert ids and all(i.startswith("TS_PWR_") for i in ids) and {t["status"] for t in v["tests"]} == {"draft"}
    # approval only after review
    with pytest.raises(cat.CatalogueError, match="draft: only a test case that is reviewed"):
        cat.approve("p1", "BL-001", [ids[0]], name="Ravi", base=data)
    v = cat.review("p1", "BL-001", [ids[0]], "steps checked", "Asha", base=data)
    assert v["tests"][0]["status"] == "reviewed" and v["tests"][0]["reviewedBy"] == "Asha" and v["tests"][0]["reviewComment"] == "steps checked"
    with pytest.raises(cat.CatalogueError, match="Type your name"):
        cat.approve("p1", "BL-001", [ids[0]], base=data)
    v = cat.approve("p1", "BL-001", [ids[0]], name="Ravi", base=data)
    first = v["tests"][0]
    assert first["status"] == "approved" and first["approvedBy"] == "Ravi" and first["steps"] and first["hash"]
    assert v["summary"]["approved"] == 1 and v["summary"]["draft"] == len(ids) - 1
    v = _approve_all(data)                                             # Review all, then Approve all reviewed
    assert v["summary"]["approved"] == len(ids)
    # the specification's content changes: the approved copy no longer matches
    st = cat.load("p1", data)
    st["baselines"]["BL-001"]["tests"][ids[0]]["hash"] = "0" * 16
    cat._save("p1", st, data)                                         # noqa: SLF001
    v = cat.view("p1", base=data)
    assert v["tests"][0]["status"] == "changed" and len(cat.approved("p1", "BL-001", data)) == len(ids) - 1
    # only approved baselines; unknown tests refused; send back needs a reason
    with pytest.raises(cat.CatalogueError, match="not approved"):
        cat.view("p1", "BL-002", data)
    with pytest.raises(cat.CatalogueError, match="TS_NONE"):
        cat.review("p1", "BL-001", ["TS_NONE"], base=data)
    with pytest.raises(cat.CatalogueError, match="Say why"):
        cat.send_back("p1", "BL-001", [ids[1]], "", base=data)
    v = cat.send_back("p1", "BL-001", [ids[1]], "Expected value wrong", "Ravi", base=data)
    assert v["tests"][1]["status"] == "draft" and v["tests"][1]["returnComment"] == "Expected value wrong"
    # retired tests never go into a suite
    cat.retire("p1", "BL-001", [ids[2]], "Requirement removed", base=data)
    assert cat.view("p1", base=data)["tests"][2]["status"] == "retired"
    assert ids[2] not in {t["id"] for t in cat.approved("p1", "BL-001", data)}


def test_the_reviewer_does_not_approve_with_sign_in_on(data, monkeypatch):
    from app.core.config import settings
    from app.services import auth_service as auth
    monkeypatch.setattr(settings, "data_dir", data)
    monkeypatch.setenv("ECU_AUTH", "1")
    for u in ("asha", "ravi"):
        auth.add_user(u, "Sign-off-2026!", name=u.title(), role="engineer", email=f"{u}@example.com")
    asha, ravi = auth.verify("asha", "Sign-off-2026!"), auth.verify("ravi", "Sign-off-2026!")
    tid = cat.view("p1", base=data)["tests"][0]["id"]
    cat.review("p1", "BL-001", [tid], "", "Asha", "asha", base=data)
    with pytest.raises(PermissionError, match="reviewed by you"):
        cat.approve("p1", "BL-001", [tid], asha, "Sign-off-2026!", base=data)
    with pytest.raises(PermissionError, match="not approved"):
        cat.approve("p1", "BL-001", [tid], ravi, "wrong", base=data)
    v = cat.approve("p1", "BL-001", [tid], ravi, "Sign-off-2026!", base=data)
    assert v["tests"][0]["status"] == "approved" and v["tests"][0]["approvedMethod"] == "password"


def test_suite_needs_approved_tests_and_a_matching_release(data):
    svc = TestSuiteService(data)
    opts = svc.options("p1")
    assert [b["id"] for b in opts["baselines"]] == ["BL-001"]
    assert {r["id"]: r["baselineId"] for r in opts["releases"]} == {"REL-001": "BL-001", "REL-002": ""}
    with pytest.raises(SuiteError, match="No test case is approved for SYS-BL v1.0"):
        svc.create("p1", "BL-001", "REL-001")
    _approve_all(data)
    with pytest.raises(SuiteError, match="built without a baseline"):
        svc.create("p1", "", "REL-002")
    with pytest.raises(SuiteError, match="not approved"):
        svc.create("p1", "BL-002", "")
    with pytest.raises(SuiteError, match="Choose the released software"):
        svc.create("p1", "BL-001", "")
    _w(data / "p1" / "baselines.json", {**json.loads((data / "p1" / "baselines.json").read_text()),
                                         "baselines": [{"id": "BL-001", "label": "SYS-BL v1.0", "version": "1.0", "status": "approved", "milestoneId": "M1"},
                                                       {"id": "BL-003", "label": "SYS-BL v2.0", "version": "2.0", "status": "approved", "milestoneId": "M1"}]})
    with pytest.raises(SuiteError, match="built from SYS-BL v1.0"):
        svc.create("p1", "BL-003", "REL-001")


def test_suite_created_both_ways_takes_every_approved_test(data):
    n = len(_approve_all(data)["tests"])
    svc = TestSuiteService(data)
    a = svc.create("p1", "BL-001", "REL-001", "", "Asha")              # baseline first, then the release
    b = svc.create("p1", "", "REL-001", "Regression", "Asha")          # release first: the baseline follows from it
    assert a["id"] == "SUITE-001" and b["id"] == "SUITE-002"
    for s in (a, b):
        assert s["baselineId"] == "BL-001" and s["releaseId"] == "REL-001" and s["version"] == "1.2.0"
        assert s["binary"]["name"].endswith(".hex") and s["status"] == "draft" and len(s["cases"]) == n
        assert {c["verdict"] for c in s["cases"]} == {"not_run"}
    assert a["name"] == "Validation of 1.2.0 on SYS-BL v1.0" and b["name"] == "Regression"
    assert [s["id"] for s in svc.view("p1")["suites"]] == ["SUITE-002", "SUITE-001"]
    assert svc.delete("p1", "SUITE-002")["suites"][0]["id"] == "SUITE-001"


def test_approval_freezes_and_verdicts_evidence_attachments(data):
    _approve_all(data)
    svc = TestSuiteService(data)
    s = svc.create("p1", "BL-001", "REL-001")
    tid = s["cases"][0]["id"]
    with pytest.raises(SuiteConflict, match="not approved for execution"):
        svc.record("p1", s["id"], tid, "pass")
    with pytest.raises(SuiteError, match="Type your name"):
        svc.approve("p1", s["id"])
    s = svc.approve("p1", s["id"], name="Ravi", comment="Bench 2")
    assert s["status"] == "approved" and s["approval"]["by"] == "Ravi" and s["approval"]["method"].startswith("name typed")
    with pytest.raises(SuiteConflict, match="already approved"):
        svc.approve("p1", s["id"], name="Ravi")
    with pytest.raises(SuiteConflict, match="is kept"):
        svc.delete("p1", s["id"])
    # an approved suite keeps its copies even if the catalogue changes
    cat.send_back("p1", "BL-001", [tid], "redo", base=data)
    assert svc.get("p1", s["id"])["cases"][0]["id"] == tid
    s = svc.record("p1", s["id"], tid, "fail", "VCU_MCU_EnaReq stayed 0 for 500 ms; trace run_07.blf", "Ravi")
    c = s["cases"][0]
    assert c["verdict"] == "fail" and c["evidence"].startswith("VCU_MCU_EnaReq") and c["history"][-1]["to"] == "fail"
    assert s["status"] == "in_execution" and s["summary"]["executed"] == 1 and s["summary"]["fail"] == 1
    with pytest.raises(SuiteError, match="pass, fail, blocked or not_run"):
        svc.record("p1", s["id"], tid, "maybe")
    s = svc.attach("p1", s["id"], tid, "scope.png", b"\x89PNG data", "Ravi")
    s = svc.attach("p1", s["id"], tid, "scope.png", b"second", "Ravi")
    names = [a["name"] for a in s["cases"][0]["attachments"]]
    assert names == ["scope.png", "scope_2.png"]
    assert svc.attachment_path("p1", s["id"], tid, "scope.png").read_bytes() == b"\x89PNG data"
    with pytest.raises(SuiteError, match="cannot be used"):
        svc.attach("p1", s["id"], tid, ".hidden", b"x")
    s = svc.attach("p1", s["id"], tid, "../evil.txt", b"x")             # the folder is dropped
    assert s["cases"][0]["attachments"][-1]["name"] == "evil.txt"
    assert (data / "p1" / "test_suites" / s["id"] / tid / "evil.txt").is_file()
    s = svc.remove_attachment("p1", s["id"], tid, "scope_2.png", "Ravi")
    assert [a["name"] for a in s["cases"][0]["attachments"]] == ["scope.png", "evil.txt"]
    # every case with a verdict: completed by itself; progress follows
    for c in s["cases"][1:]:
        s = svc.record("p1", s["id"], c["id"], "pass", None, "Ravi")
    assert s["status"] == "completed" and s["summary"]["executed"] == s["summary"]["total"]
    p = progress.gather(data / "p1")["testSuites"]
    assert p["executed"] == p["total"] == len(s["cases"]) and p["status"] == "completed"
    s = svc.record("p1", s["id"], tid, "not_run", None, "Ravi")
    assert s["status"] == "in_execution"
    s = svc.complete("p1", s["id"], "Ravi")
    assert s["status"] == "completed" and s["summary"]["not_run"] == 1
    assert svc.reopen("p1", s["id"])["status"] == "in_execution"


def test_approval_asks_the_password_when_sign_in_is_on(data, monkeypatch):
    from app.core.config import settings
    from app.services import auth_service as auth
    monkeypatch.setattr(settings, "data_dir", data)
    monkeypatch.setenv("ECU_AUTH", "1")
    auth.add_user("ravi", "Sign-off-2026!", name="Ravi", role="engineer", email="ravi@example.com")
    user = auth.verify("ravi", "Sign-off-2026!")
    st = cat.load("p1", data)                                          # reviewed and approved earlier by others
    for t in cat.view("p1", base=data)["tests"]:
        cat._cat(st, "BL-001")["tests"][t["id"]] = {**t, "status": "approved"}   # noqa: SLF001
    cat._save("p1", st, data)                                          # noqa: SLF001
    svc = TestSuiteService(data)
    s = svc.create("p1", "BL-001", "REL-001")
    with pytest.raises(PermissionError, match="not approved"):
        svc.approve("p1", s["id"], user, "wrong")
    s = svc.approve("p1", s["id"], user, "Sign-off-2026!")
    assert s["approval"]["by"] == "Ravi" and s["approval"]["method"] == "password"


def test_api_round_trip(tmp_path, monkeypatch):
    from app.core.config import settings
    from app.main import app
    from app.store import file_store
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path)
    monkeypatch.setenv("ECU_AUTH", "0")
    monkeypatch.setattr(cat, "spec_for", _spec)
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "VCU"}).json()["id"]
    proj = json.loads((tmp_path / pid / "project.json").read_text())
    _setup(tmp_path / pid)
    (tmp_path / pid / "project.json").write_text(json.dumps(proj), encoding="utf-8")
    v = c.get(f"/api/projects/{pid}/test-catalogue").json()
    assert v["baselineId"] == "BL-001" and v["summary"]["draft"] > 0
    r = c.post(f"/api/projects/{pid}/test-suites", json={"releaseId": "REL-001"})
    assert r.status_code == 400 and "approve the test cases" in r.json()["detail"]
    assert c.post(f"/api/projects/{pid}/test-catalogue/approve", json={"baselineId": "BL-001", "name": "Ravi"}).status_code == 400
    assert c.post(f"/api/projects/{pid}/test-catalogue/review", json={"baselineId": "BL-001"}).json()["summary"]["reviewed"] > 0
    assert c.post(f"/api/projects/{pid}/test-catalogue/approve", json={"baselineId": "BL-001", "name": "Ravi"}).json()["summary"]["draft"] == 0
    s = c.post(f"/api/projects/{pid}/test-suites", json={"releaseId": "REL-001"}).json()
    tid = s["cases"][0]["id"]
    assert c.put(f"/api/projects/{pid}/test-suites/{s['id']}/cases/{tid}", json={"verdict": "pass"}).status_code == 409
    assert c.post(f"/api/projects/{pid}/test-suites/{s['id']}/approve", json={"name": "Ravi"}).json()["status"] == "approved"
    s = c.put(f"/api/projects/{pid}/test-suites/{s['id']}/cases/{tid}", json={"verdict": "blocked", "evidence": "No HIL"}).json()
    assert s["summary"]["blocked"] == 1
    s = c.post(f"/api/projects/{pid}/test-suites/{s['id']}/cases/{tid}/attachments",
               files=[("files", ("log.txt", b"trace", "text/plain"))]).json()
    assert s["cases"][0]["attachments"][0]["name"] == "log.txt"
    r = c.get(f"/api/projects/{pid}/test-suites/{s['id']}/cases/{tid}/attachments/log.txt")
    assert r.status_code == 200 and r.content == b"trace"
    assert c.get(f"/api/projects/{pid}/test-suites/{s['id']}/cases/{tid}/attachments/other.txt").status_code == 400
    lst = c.get(f"/api/projects/{pid}/test-suites").json()
    assert lst["suites"][0]["summary"]["executed"] == 1 and lst["releases"][0]["id"] == "REL-001"


def test_edited_test_steps_are_kept_reviewed_again_and_used_in_sheets_and_scripts(data):
    """KARNEX 2026-12-08: test steps editable in Test specification, saved and remembered across a resync."""
    tid = cat.view("p1", base=data)["tests"][0]["id"]
    _approve_all(data)
    v = cat.edit("p1", "BL-001", tid, {"steps": ["Press START for 2 s", "Release START"], "expected": ["VCU_VehState == READY within 300 ms"]}, "Asha", base=data)
    r = v["tests"][0]
    assert r["edited"] and r["editedBy"] == "Asha" and r["steps"] == ["Press START for 2 s", "Release START"]
    assert r["status"] == "changed" and not r["generatedChanged"] and r["generated"]["steps"] != r["steps"]   # review again
    assert r["editHistory"][0]["by"] == "generated"
    with pytest.raises(cat.CatalogueError, match="at least one action"):
        cat.edit("p1", "BL-001", tid, {"steps": []}, base=data)
    # the edit is remembered: a fresh read still has it; review and approve the edited version
    cat.review("p1", "BL-001", [tid], "", "Asha", base=data)
    cat.approve("p1", "BL-001", [tid], name="Ravi", base=data)
    copy = next(t for t in cat.approved("p1", "BL-001", data) if t["id"] == tid)
    assert copy["steps"] == ["Press START for 2 s", "Release START"]
    # sheets and scripts use the edit
    spec = ts.specification([PWR], [], [], None, cat.edits_for("p1", "BL-001", data))
    t = next(x for f in spec["features"] for x in f["tests"] if x["id"] == tid)
    py = spec["features"][0]["scripts"]["py"]["text"]
    assert t["edited"]["steps"][0] == "Press START for 2 s" and t["manual"]
    assert "bench.operator('Action: Press START for 2 s')" in py
    assert 'testStep("Tester", "Press START for 2 s");' in spec["features"][0]["scripts"]["capl"]["text"]
    import io as _io
    from openpyxl import load_workbook
    wb = load_workbook(_io.BytesIO(ts.xlsx(spec)))
    rows = [[c.value for c in r] for r in wb.active.iter_rows(min_row=5)]
    row = next(x for x in rows if x[0] == tid)
    assert "1. Press START for 2 s" in row[6] and row[9] == "needs a tester (edited)"
    # back to generated, and the edit history keeps the edited version
    v = cat.revert("p1", "BL-001", tid, data)
    assert not v["tests"][0]["edited"] and v["tests"][0]["status"] == "changed"
    assert cat.load("p1", data)["baselines"]["BL-001"]["history"][tid][0]["edited"]


def test_an_edit_moves_with_its_test_to_the_next_baseline_and_flags_a_generated_change(data, monkeypatch):
    tid = cat.view("p1", base=data)["tests"][0]["id"]
    cat.edit("p1", "BL-001", tid, {"title": "Wake up by ignition (bench procedure)"}, "Asha", base=data)
    _approve_all(data)
    st = json.loads((data / "p1" / "baselines.json").read_text())
    st["baselines"].append({"id": "BL-003", "label": "SYS-BL v1.2", "version": "1.2", "status": "approved", "milestoneId": "M1"})
    (data / "p1" / "baselines.json").write_text(json.dumps(st), encoding="utf-8")
    # same generated test in the next baseline: the edit and its approval come along
    assert cat.carry_over("p1", "BL-001", "BL-003", "SYS-BL v1.2", "SYS-BL v1.0", {}, data) >= 1
    r = next(t for t in cat.view("p1", "BL-003", data)["tests"] if t["id"] == tid)
    assert r["edited"] and r["title"] == "Wake up by ignition (bench procedure)" and r["status"] == "approved"
    assert r["editCarriedFrom"] == "SYS-BL v1.0" and not r["generatedChanged"]
    # the generated test changes in another baseline: the edit stays, flagged, until kept or dropped
    changed = {**PWR, "transitions": [{**PWR["transitions"][0], "condition": "HW_KL15_In=1 for 50 ms"}, PWR["transitions"][1]]}
    st["baselines"].append({"id": "BL-004", "label": "SYS-BL v1.3", "version": "1.3", "status": "approved", "milestoneId": "M1"})
    (data / "p1" / "baselines.json").write_text(json.dumps(st), encoding="utf-8")
    monkeypatch.setattr(cat, "spec_for", lambda pid, bid, base=None: ts.specification([changed if bid == "BL-004" else PWR], [], []))
    cat.carry_over("p1", "BL-003", "BL-004", "SYS-BL v1.3", "SYS-BL v1.2", {}, data)
    r = next(t for t in cat.view("p1", "BL-004", data)["tests"] if t["id"] == tid)
    assert r["edited"] and r["generatedChanged"] and r["title"] == "Wake up by ignition (bench procedure)"
    r = next(t for t in cat.keep_edit("p1", "BL-004", tid, "Asha", data)["tests"] if t["id"] == tid)
    assert not r["generatedChanged"] and r["edited"]


def test_api_edits_a_test(tmp_path, monkeypatch):
    from app.core.config import settings
    from app.main import app
    from app.store import file_store
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path)
    monkeypatch.setenv("ECU_AUTH", "0")
    monkeypatch.setattr(cat, "spec_for", _spec)
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "VCU"}).json()["id"]
    proj = json.loads((tmp_path / pid / "project.json").read_text())
    _setup(tmp_path / pid)
    (tmp_path / pid / "project.json").write_text(json.dumps(proj), encoding="utf-8")
    tid = c.get(f"/api/projects/{pid}/test-catalogue").json()["tests"][0]["id"]
    r = c.put(f"/api/projects/{pid}/test-catalogue/tests/{tid}", json={"baselineId": "BL-001", "steps": ["Do it"], "pass": ["It works"]})
    assert r.status_code == 200, r.text
    row = r.json()["tests"][0]
    assert row["edited"] and row["steps"] == ["Do it"] and row["pass"] == ["It works"]
    r = c.delete(f"/api/projects/{pid}/test-catalogue/tests/{tid}/edit?baseline=BL-001")
    assert r.status_code == 200 and not r.json()["tests"][0]["edited"]
