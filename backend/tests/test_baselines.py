"""Milestones and System Engineering baselines (KARNEX, 2026-12-08)."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app.services import progress
from app.services.baseline_service import BaselineConflict, BaselineError, BaselineService, StageSelections


def _w(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def _sel(signals=("HW_KL15_In", "HW_Horn"), pin_of_horn="X1.5"):
    sigs = [{"id": f"s{i}", "name": n, "kind": "di" if i == 0 else "hsOut", "spec": {"type": "Digital"}}
            for i, n in enumerate(signals)]
    pins = [{"connector": "X1", "pin": str(i + 1), "kind": s["kind"], "label": s["name"]} for i, s in enumerate(sigs)]
    if pin_of_horn and len(pins) > 1:
        pins[1]["pin"] = pin_of_horn.split(".")[1]
    return {"projectId": "p1", "ecuNo": 1, "ecuName": "VCU – Vehicle Control Unit", "category": "Powertrain",
            "requirement": {"di": 1}, "variantId": "high", "variantName": "Karnex Open ECU — High variant",
            "mcu": "Infineon AURIX TC4D7XP",
            "hardware": {"signals": sigs, "pins": pins, "functions": ["Horn control"],
                         "canChannels": [{"name": "Body CAN"}], "linChannels": []}}


def _complete(d):
    """A project whose System Engineering areas are all at 100 %."""
    _w(d / "project.json", {"id": d.name, "name": "VCU", "workflow": [{"id": "architecture", "state": "done"}]})
    _w(d / "ecu_selection.json", _sel())
    _w(d / "documents.json", [{"id": "d1", "filename": "VCU_FS.docx", "sha256": "aa", "version": 1}])
    _w(d / "analysis.json", {"statements": [{"docId": "d1", "text": "x"}]})
    _w(d / "requirements.json", [{"id": "SYS-001", "title": "Horn", "statement": "The horn shall sound."}])
    _w(d / "architecture.json", {"layers": []})
    _w(d / "info.json", {"compliance": {"asil": "B"}})


@pytest.fixture()
def svc(tmp_path):
    _complete(tmp_path / "p1")
    s = BaselineService(tmp_path)
    for n in ("A-sample", "B-sample", "C-sample", "SOP"):
        s.add_milestone("p1", n)
    return s


def _ms(svc, name):
    return next(m["id"] for m in svc.load("p1")["milestones"] if m["name"] == name)


def _approved(svc, ms, reason="r"):
    b = svc.create("p1", _ms(svc, ms), reason, reviewer="Lead")
    return svc.approve("p1", b["id"])


def test_gates_pass_for_a_complete_project(svc, tmp_path):
    gates = progress.syseng_gates(tmp_path / "p1")
    assert [g["area"] for g in gates] == ["board", "specs", "analysis", "sync", "sysconfig", "sysarch", "questions"]
    assert all(g["ok"] for g in gates), gates


def test_board_gate_is_the_project_setup_board_question(tmp_path):
    """The Hardware board & HSIS area is gone (aa8fa83): the gate asks for the board question answered in Project
    setup: "decide" (Hardware Design picks the board) passes, "fixed" needs a board."""
    d = tmp_path / "p1"
    _complete(d)

    def board_gate():
        return next(g for g in progress.syseng_gates(d) if g["area"] == "board")
    sel = _sel()
    sel.update(boardMode="decide", variantId="", variantName="", mcu="")
    _w(d / "ecu_selection.json", sel)
    assert board_gate()["ok"] and board_gate()["text"] == "Board left to Hardware Design"
    sel["boardMode"] = "fixed"
    _w(d / "ecu_selection.json", sel)
    assert not board_gate()["ok"]
    _w(d / "ecu_selection.json", _sel())          # older project: no answer, a board chosen = fixed
    assert board_gate()["ok"] and board_gate()["label"] == "Board (Project setup)"


def test_gate_refused_without_waiver_and_recorded_with_one(tmp_path):
    d = tmp_path / "p2"
    _w(d / "project.json", {"id": "p2", "name": "x", "workflow": []})
    s = BaselineService(tmp_path)
    s.add_milestone("p2", "A-sample")
    ms = s.load("p2")["milestones"][0]["id"]
    with pytest.raises(BaselineConflict, match="not complete"):
        s.create("p2", ms, "first")
    b = s.create("p2", ms, "first", waiver="Customer asked for an early A-sample freeze")
    assert b["waiver"].startswith("Customer") and b["status"] == "review"
    assert any(not g["ok"] for g in b["gates"])


def test_versions_increase_and_one_in_review_at_a_time(svc):
    b1 = svc.create("p1", _ms(svc, "A-sample"), "first")
    assert b1["version"] == "1.0" and b1["label"] == "SYS-BL v1.0"
    with pytest.raises(BaselineConflict, match="in review"):
        svc.create("p1", _ms(svc, "A-sample"), "second")
    svc.approve("p1", b1["id"])
    b2 = svc.create("p1", _ms(svc, "A-sample"), "second")
    assert b2["version"] == "1.1"
    svc.approve("p1", b2["id"])
    b3 = svc.create("p1", _ms(svc, "B-sample"), "third", kind="major")
    assert b3["version"] == "2.0"
    svc.approve("p1", b3["id"])
    with pytest.raises(BaselineConflict, match="higher"):
        svc.create("p1", _ms(svc, "B-sample"), "x", version="1.9")
    with pytest.raises(BaselineConflict, match="never changes"):
        svc.approve("p1", b1["id"])


def test_milestones_only_move_forward(svc):
    _approved(svc, "B-sample")
    with pytest.raises(BaselineConflict, match="closed"):
        svc.create("p1", _ms(svc, "A-sample"), "back to A")
    view = {m["name"]: m for m in svc.view("p1")["milestones"]}
    assert view["A-sample"]["status"] == "closed" and not view["A-sample"]["open"]
    assert view["B-sample"]["status"] == "active" and view["B-sample"]["open"]
    assert view["SOP"]["open"]
    b = svc.create("p1", _ms(svc, "SOP"), "jump to SOP")
    assert b["milestoneId"] == _ms(svc, "SOP")
    # a milestone with baselines cannot be deleted or moved; nothing goes before it
    with pytest.raises(BaselineConflict):
        svc.delete_milestone("p1", _ms(svc, "B-sample"))
    with pytest.raises(BaselineConflict):
        svc.update_milestone("p1", _ms(svc, "C-sample"), order=0)
    with pytest.raises(BaselineConflict):
        svc.add_milestone("p1", "Pre-A", after="")
    svc.update_milestone("p1", _ms(svc, "C-sample"), name="C-sample (DV)", date="2027-03-01")
    with pytest.raises(BaselineError):
        svc.update_milestone("p1", _ms(svc, "SOP"), date="01/03/2027")


def test_stage_selection_only_approved_never_back_and_cr_recorded(svc):
    b1 = _approved(svc, "A-sample")
    b2 = svc.create("p1", _ms(svc, "A-sample"), "second")
    with pytest.raises(BaselineConflict, match="not approved"):
        svc.select_stage("p1", "hwdesign", b2["id"], "x")
    svc.approve("p1", b2["id"])
    cr1 = svc.select_stage("p1", "hwdesign", b1["id"], "")
    assert cr1["id"] == "CR-001" and cr1["from"] == ""
    assert svc.stage_baseline("p1", "hwdesign") == b1["id"]
    assert svc.view("p1")["stages"]["hwdesign"]["newer"] == b2["id"]
    with pytest.raises(BaselineError, match="Say why"):
        svc.select_stage("p1", "hwdesign", b2["id"], "")
    cr2 = svc.select_stage("p1", "hwdesign", b2["id"], "Horn pin moved")
    assert (cr2["id"], cr2["from"], cr2["to"], cr2["reason"]) == ("CR-002", b1["id"], b2["id"], "Horn pin moved")
    with pytest.raises(BaselineConflict, match="cannot go back"):
        svc.select_stage("p1", "hwdesign", b1["id"], "undo")
    assert svc.stage_baseline("p1", "swdesign") is None
    assert [c["id"] for c in svc.view("p1")["crs"]] == ["CR-002", "CR-001"]


def test_selection_for_is_frozen_after_the_live_draft_changes(svc, tmp_path):
    b = _approved(svc, "A-sample")
    _w(tmp_path / "p1" / "ecu_selection.json", _sel(signals=("HW_KL15_In", "HW_Horn", "HW_Wiper"), pin_of_horn="X1.9"))
    _w(tmp_path / "p1" / "info.json", {"compliance": {"asil": "D"}})
    sel, asil = svc.selection_for("p1", b["id"])
    assert [s.name for s in sel.hardware.signals] == ["HW_KL15_In", "HW_Horn"] and asil == "B"
    # the stage reader gives the frozen one once the stage selected the baseline; the live one before
    from app.services.ecu_select_service import EcuSelectService
    live = EcuSelectService(data_dir=tmp_path)
    reader = StageSelections(live, "swdesign", svc)
    assert len(reader.get("p1").hardware.signals) == 3
    svc.select_stage("p1", "swdesign", b["id"], "")
    assert len(reader.get("p1").hardware.signals) == 2


def test_compare_and_draft_changes_with_impact(svc, tmp_path):
    b1 = _approved(svc, "A-sample")
    assert svc.view("p1")["draftChangedSinceLatest"]["any"] is False
    assert svc.progress("p1") == {"count": 1, "latest": "SYS-BL v1.0", "status": "approved", "draftChanged": False}
    _w(tmp_path / "p1" / "ecu_selection.json", _sel(signals=("HW_KL15_In", "HW_Horn", "HW_Wiper"), pin_of_horn="X1.9"))
    _w(tmp_path / "p1" / "requirements.json", [{"id": "SYS-002", "title": "Wiper", "statement": "Wipe."}])
    ch = svc.view("p1")["draftChangedSinceLatest"]
    assert ch["any"] and ch["added"] >= 2 and ch["changed"] >= 1 and ch["removed"] == 1
    d = svc.compare("p1", b1["id"], "draft")
    rows = {(r["key"], r["change"]) for r in d["items"]}
    assert ("sig:HW_Wiper", "added") in rows and ("sig:HW_Horn", "changed") in rows
    assert ("req:SYS-001", "removed") in rows and ("req:SYS-002", "added") in rows
    assert d["impact"]["hwdesign"]["count"] >= 4 and d["impact"]["vv"]["count"] >= 4
    horn = next(r for r in d["items"] if r["key"] == "sig:HW_Horn")
    assert "X1.5" in horn["before"] and "X1.9" in horn["after"]
    b2 = svc.create("p1", _ms(svc, "B-sample"), "wiper added")
    assert svc.progress("p1")["status"] == "review"
    assert svc.compare("p1", b1["id"], b2["id"])["added"] >= 2


def test_baseline_progress_counts(tmp_path, svc):
    assert progress.gather(tmp_path / "p1")["baseline"] == {"count": 0}
    _approved(svc, "A-sample")
    assert progress.gather(tmp_path / "p1")["baseline"]["status"] == "approved"


def test_hw_design_reads_the_stage_baseline(svc, tmp_path, monkeypatch):
    from app.api import hw_design as api
    from app.core.config import settings
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    b = _approved(svc, "A-sample")
    svc.select_stage("p1", "hwdesign", b["id"], "")
    _w(tmp_path / "p1" / "ecu_selection.json", _sel(signals=("HW_KL15_In", "HW_Horn", "HW_Wiper")))
    sel, asil, bid, label = api._system("p1")
    assert bid == b["id"] and label == "SYS-BL v1.0" and asil == ("B", True)
    assert [s.name for s in sel.hardware.signals] == ["HW_KL15_In", "HW_Horn"]
    from app.services.hw_design import HwDesignService
    d = HwDesignService(tmp_path).generate("p1", sel, "", asil, bid, label)
    assert d.baselineId == b["id"] and d.basedOn.startswith("SYS-BL v1.0") and d.asilTarget == "B"


# ----------------------------------------------------------------------------- API
@pytest.fixture()
def site(tmp_path, monkeypatch):
    from app.core.config import settings
    from app.store import file_store
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path / "data")
    (tmp_path / "data").mkdir()
    monkeypatch.setenv("ECU_AUTH", "0")
    return tmp_path / "data"


def test_api_round_trip(site):
    from app.main import app
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "VCU"}).json()["id"]
    st = c.get(f"/api/projects/{pid}/baselines").json()
    assert st["milestones"] == [] and st["baselines"] == [] and st["draftChangedSinceLatest"] is None
    assert st["gatesOk"] is False and st["nextVersion"]["minor"] == "1.0"
    st = c.post(f"/api/projects/{pid}/baselines/milestones/defaults").json()
    assert [m["name"] for m in st["milestones"]] == ["A-sample", "B-sample", "C-sample", "SOP"]
    a, b_ = st["milestones"][0]["id"], st["milestones"][1]["id"]
    r = c.post(f"/api/projects/{pid}/baselines", json={"milestoneId": b_, "reason": "first"})
    assert r.status_code == 409 and "not complete" in r.json()["detail"]
    r = c.post(f"/api/projects/{pid}/baselines", json={"milestoneId": b_, "reason": "first", "waiver": "early freeze"})
    assert r.status_code == 200, r.text
    bid = r.json()["baseline"]["id"]
    assert c.post(f"/api/projects/{pid}/baselines/{bid}/approve", json={"name": "Asha"}).status_code == 200
    r = c.post(f"/api/projects/{pid}/baselines", json={"milestoneId": a, "reason": "back"})
    assert r.status_code == 409 and "forward" in r.json()["detail"]
    r = c.put(f"/api/projects/{pid}/baselines/stages/vv", json={"baselineId": bid, "reason": ""})
    assert r.status_code == 200 and r.json()["cr"]["id"] == "CR-001"
    assert r.json()["state"]["stages"]["vv"]["baselineLabel"] == "SYS-BL v1.0"
    assert c.put(f"/api/projects/{pid}/baselines/stages/other", json={"baselineId": bid}).status_code == 400
    cmp_ = c.get(f"/api/projects/{pid}/baselines/compare", params={"from": bid, "to": "draft"})
    assert cmp_.status_code == 200 and cmp_.json()["toLabel"] == "Live draft"
    assert c.get(f"/api/projects/{pid}/baselines/compare").status_code == 400
    assert c.delete(f"/api/projects/{pid}/baselines/milestones/{b_}").status_code == 409
    assert c.get("/api/projects/nope/baselines").status_code == 404
    # the test specification works on V&V's baseline: no features or signals were frozen, so none come
    assert c.get(f"/api/projects/{pid}/test-spec").status_code == 200


# ----------------------------------------------------------------------------- frozen files, downstream readers
_DBC = 'VERSION ""\n\nBU_: VCU BCM\n\nBO_ 256 BCM_Status: 8 BCM\n SG_ BCM_Horn : 0|8@1+ (1,0) [0|255] "" VCU\n'


def _with_files(d, dbc_text=_DBC, doc=b"VCU feature spec v1"):
    """documents.json's original in blobs/ and one DBC in the K-Stack set-up's list."""
    (d / "blobs").mkdir(parents=True, exist_ok=True)
    (d / "blobs" / "d1__VCU_FS.docx").write_bytes(doc)
    net = d / "net" / "Body.dbc"
    net.parent.mkdir(parents=True, exist_ok=True)
    net.write_text(dbc_text, encoding="utf-8")
    _w(d / "workspace.json", {"dbcFiles": [{"name": "Body.dbc", "kind": "dbc", "path": str(net), "channel": "CAN0", "node": "VCU"}]})
    return net


def test_documents_and_network_files_are_frozen_once_per_content(svc, tmp_path):
    d = tmp_path / "p1"
    net = _with_files(d)
    b1 = _approved(svc, "A-sample")
    rows = {r["name"]: r for r in svc.frozen_files("p1", b1["id"])}
    assert set(rows) == {"VCU_FS.docx", "Body.dbc"}
    assert rows["VCU_FS.docx"]["kind"] == "document" and rows["Body.dbc"]["kind"] == "network"
    assert all(r["available"] for r in rows.values())
    path, name = svc.frozen_path("p1", b1["id"], rows["Body.dbc"]["sha256"])
    assert name == "Body.dbc" and path.read_text(encoding="utf-8") == _DBC
    # the live file changes: the frozen copy does not; an unchanged document is kept once (same content, same copy)
    net.write_text(_DBC.replace("BCM_Horn", "BCM_Horn2"), encoding="utf-8")
    b2 = _approved(svc, "A-sample")
    rows2 = {r["name"]: r for r in svc.frozen_files("p1", b2["id"])}
    assert rows2["VCU_FS.docx"]["sha256"] == rows["VCU_FS.docx"]["sha256"]
    assert rows2["Body.dbc"]["sha256"] != rows["Body.dbc"]["sha256"]
    assert path.read_text(encoding="utf-8") == _DBC
    assert len(list((d / "baselines" / "_files").iterdir())) == 3
    with pytest.raises(BaselineError):
        svc.frozen_path("p1", b1["id"], rows2["Body.dbc"]["sha256"])      # a file of another baseline
    with pytest.raises(BaselineError):
        svc.frozen_path("p1", b1["id"], "../../secret")


def test_the_bench_reads_v_and_vs_frozen_network_files(svc, tmp_path):
    from types import SimpleNamespace

    from app.services.ecu_select_service import EcuSelectService
    from app.services.test_env_service import TestEnvService
    d = tmp_path / "p1"
    net = _with_files(d)
    b = _approved(svc, "A-sample")
    net.write_text(_DBC.replace("BCM_Status", "BCM_Live"), encoding="utf-8")
    live = EcuSelectService(data_dir=tmp_path)
    ws = SimpleNamespace(dbcFiles=[SimpleNamespace(name="Body.dbc", kind="dbc", path=str(net), kstackPath="",
                                                   channel="CAN0", node="VCU")])
    workspaces = SimpleNamespace(get=lambda pid: ws, selections=live, data_dir=tmp_path, projects=None)
    bench = TestEnvService(workspaces=workspaces, data_dir=tmp_path, client=None, tests_provider=lambda *a: {})

    def names():
        return [m["name"] for db in bench.databases("p1") for m in db["parsed"]["messages"]]
    assert names() == ["BCM_Live"]                       # no baseline for V&V yet: the live draft
    svc.select_stage("p1", "vv", b["id"], "")
    assert names() == ["BCM_Status"]                     # V&V's baseline: the frozen file
    _w(d / "ecu_selection.json", _sel(signals=("HW_KL15_In", "HW_Horn", "HW_Wiper")))
    assert [s.name for s in bench.selections.get("p1").hardware.signals] == ["HW_KL15_In", "HW_Horn"]


def test_ide_required_modules_read_software_designs_baseline(svc, tmp_path):
    from app.services import bsw_modules
    from app.services.ide_workspace_service import IdeWorkspaceService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore
    b = _approved(svc, "A-sample")
    live = _sel(signals=("HW_KL15_In", "HW_Horn", "HW_Pedal"))
    live["hardware"]["signals"][2]["kind"] = "ai"
    _w(tmp_path / "p1" / "ecu_selection.json", live)
    ide = IdeWorkspaceService(WorkspaceService(ProjectService(FileStore(tmp_path)), tmp_path), tmp_path)
    assert "Adc" in bsw_modules.derived(ide.workspaces.selections.get("p1"), [])
    svc.select_stage("p1", "swdesign", b["id"], "")
    assert "Adc" not in bsw_modules.derived(ide.workspaces.selections.get("p1"), [])


def test_chat_and_agent_get_the_baseline_context(svc, tmp_path, monkeypatch):
    from app.core.config import settings
    from app.services import agent_service, chat_service
    from app.services.baseline_service import baseline_context, stage_of
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    assert baseline_context("p1") == ""                  # no baseline: nothing added
    b = _approved(svc, "A-sample")
    svc.select_stage("p1", "hwdesign", b["id"], "")
    _w(tmp_path / "p1" / "ecu_selection.json", _sel(signals=("HW_KL15_In", "HW_Horn", "HW_Wiper")))
    assert stage_of("pcb") == "hwdesign" and stage_of(None, "check the K-Stack Port pins") == "swdesign"
    assert stage_of(None, "hello") is None
    general = chat_service.project_facts("p1")
    assert "Hardware Design works on SYS-BL v1.0" in general and "Software Design has no baseline" in general
    in_pcb = chat_service.project_facts("p1", "pcb", "")
    assert "This question is about Hardware Design, which works on SYS-BL v1.0" in in_pcb
    assert "Frozen H/W signals: HW_KL15_In (di), HW_Horn (hsOut)." in in_pcb
    ctx = agent_service._context("p1", {"globalInstructions": ""}, {"instructions": "", "memoryEnabled": False},
                                 "Review the schematic of the horn driver")
    assert "studio_data:baselines/BL-001/" in ctx
    with pytest.raises(agent_service.AgentError, match="read-only"):
        agent_service._Run._frozen("studio_data", "baselines/BL-001/ecu_selection.json")
    agent_service._Run._frozen("studio_data", "ecu_selection.json")       # the live draft stays editable


def test_api_lists_and_serves_frozen_files(site):
    from app.main import app
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "VCU"}).json()["id"]
    _with_files(site / pid)
    _w(site / pid / "documents.json", [{"id": "d1", "filename": "VCU_FS.docx", "sha256": "aa", "version": 1}])
    st = c.post(f"/api/projects/{pid}/baselines/milestones/defaults").json()
    bid = c.post(f"/api/projects/{pid}/baselines", json={"milestoneId": st["milestones"][0]["id"], "reason": "r",
                                                          "waiver": "w"}).json()["baseline"]["id"]
    rows = c.get(f"/api/projects/{pid}/baselines/{bid}/files").json()
    doc = next(r for r in rows if r["name"] == "VCU_FS.docx")
    r = c.get(f"/api/projects/{pid}/baselines/{bid}/files/{doc['sha256']}")
    assert r.status_code == 200 and r.content == b"VCU feature spec v1"
    assert "attachment" in r.headers["content-disposition"] and "VCU_FS.docx" in r.headers["content-disposition"]
    inline = c.get(f"/api/projects/{pid}/baselines/{bid}/files/{doc['sha256']}", params={"inline": 1})
    assert "inline" in inline.headers["content-disposition"]
    assert c.get(f"/api/projects/{pid}/baselines/{bid}/files/{'0' * 64}").status_code == 400
    assert c.get(f"/api/projects/{pid}/baselines/BL-999/files").status_code == 400


# ----------------------------------------------------------------------------- electronic sign-off, exports
PW = "Sign-off-2026!"


@pytest.fixture()
def signed_in(svc, tmp_path, monkeypatch):
    """Sign-in on, with an owner, a reviewer, another engineer and an administrator."""
    from app.core.config import settings
    from app.services import auth_service as auth
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setenv("ECU_AUTH", "1")
    people = {}
    for uname, role in (("owner", "engineer"), ("rita", "engineer"), ("other", "engineer"), ("boss", "admin")):
        auth.add_user(uname, PW, name=uname.title(), role=role, email=f"{uname}@example.com")
        people[uname] = auth.verify(uname, PW)
    auth.set_owner("p1", "owner")
    return people


def _bl(svc, who="owner", reviewer="Rita", ms="A-sample"):
    return svc.create("p1", _ms(svc, ms), "freeze", reviewer=reviewer, by=who.title(), by_id=who)


def test_signing_needs_the_password_again(svc, signed_in):
    b = _bl(svc)
    with pytest.raises(PermissionError, match="not made"):
        svc.sign("p1", b["id"], "approved", signed_in["owner"], "wrong")
    assert svc.load("p1")["baselines"][0]["status"] == "review"
    rec = svc.sign("p1", b["id"], "approved", signed_in["owner"], PW, "ok")
    assert rec["method"] == "password" and rec["signerId"] == "owner" and rec["role"] == "engineer"
    assert rec["hash"] == svc.signature_hash(b["id"], rec["fingerprint"], "owner", "approved", rec["at"])
    with pytest.raises(BaselineConflict, match="never changes"):
        svc.sign("p1", b["id"], "reviewed", signed_in["rita"], PW)


def test_who_may_sign_approved(svc, signed_in):
    b = _bl(svc)
    with pytest.raises(PermissionError, match="named reviewer"):
        svc.sign("p1", b["id"], "approved", signed_in["other"], PW)
    rev = svc.sign("p1", b["id"], "reviewed", signed_in["other"], PW, "looked at the pins")   # anyone may review
    assert rev["meaning"] == "reviewed" and svc.load("p1")["baselines"][0]["status"] == "review"
    svc.sign("p1", b["id"], "approved", signed_in["rita"], PW)                                # the named reviewer
    b2 = _bl(svc)
    svc.sign("p1", b2["id"], "approved", signed_in["boss"], PW)                               # the administrator
    assert [len(x["signatures"]) for x in svc.load("p1")["baselines"]] == [2, 1]


def test_separation_of_duties_setting(svc, signed_in):
    b = _bl(svc, who="owner")
    svc.set_settings("p1", approver_differs=True)
    with pytest.raises(PermissionError, match="other than the baseline's creator"):
        svc.sign("p1", b["id"], "approved", signed_in["owner"], PW)
    svc.sign("p1", b["id"], "approved", signed_in["boss"], PW)
    assert svc.view("p1")["settings"] == {"approverDiffers": True}


def test_rejected_is_kept_never_used_and_its_version_not_reused(svc, signed_in):
    b = _bl(svc)
    with pytest.raises(BaselineError, match="reason"):
        svc.sign("p1", b["id"], "rejected", signed_in["rita"], PW)
    svc.sign("p1", b["id"], "rejected", signed_in["rita"], PW, "Pin of HW_Horn is wrong")
    got = svc.load("p1")["baselines"][0]
    assert got["status"] == "rejected" and got["rejectReason"] == "Pin of HW_Horn is wrong"
    with pytest.raises(BaselineConflict, match="not approved"):
        svc.select_stage("p1", "hwdesign", b["id"], "")
    b2 = _bl(svc)                                   # a rejected one is not "in review": the next can be taken
    assert b2["version"] == "1.1"
    assert svc.view("p1")["draftChangedSinceLatest"]["since"] == b2["id"]


def test_verify_finds_changed_content_and_altered_records(svc, signed_in, tmp_path):
    b = _bl(svc)
    assert svc.verify("p1", b["id"])["status"] == "unsigned"
    svc.sign("p1", b["id"], "approved", signed_in["rita"], PW)
    assert svc.verify("p1", b["id"])["text"] == "Signature valid"
    snap = tmp_path / "p1" / "baselines" / b["id"] / "ecu_selection.json"
    good = snap.read_text(encoding="utf-8")
    snap.write_text(good.replace("HW_Horn", "HW_Hooter"), encoding="utf-8")
    v = svc.verify("p1", b["id"])
    assert v["status"] == "changed" and v["text"] == "Content changed after signing" and not v["signatures"][0]["contentOk"]
    snap.write_text(good, encoding="utf-8")
    state = json.loads((tmp_path / "p1" / "baselines.json").read_text(encoding="utf-8"))
    state["baselines"][0]["signatures"][0]["signerName"] = "Somebody else"
    (tmp_path / "p1" / "baselines.json").write_text(json.dumps(state), encoding="utf-8")
    v = svc.verify("p1", b["id"])
    assert v["status"] == "invalid" and not v["signatures"][0]["sealOk"]


def test_exports_hold_the_baseline_and_its_sign_off(svc, signed_in, tmp_path):
    import io

    from docx import Document

    from app.services import baseline_report
    _with_files(tmp_path / "p1")
    b = _bl(svc)
    svc.sign("p1", b["id"], "approved", signed_in["rita"], PW, "Released for the A-sample")
    data, media, name = baseline_report.export_baseline(svc, "p1", b["id"], "docx")
    assert name == "SYS-BL_v1.0.docx" and media.endswith("wordprocessingml.document")
    doc = Document(io.BytesIO(data))
    text = "\n".join(p.text for p in doc.paragraphs) + "\n" + "\n".join(
        c.text for t in doc.tables for r in t.rows for c in r.cells)
    for want in ("BL-001", "SYS-BL v1.0", "Electronic sign-off", "Signature valid", "Rita", "Approved", "SYS-001",
                 "HW_Horn", "X1.5", "Body.dbc", "VCU_FS.docx", "Horn control", "Karnex Open ECU"):
        assert want in text, want
    pdf, media, name = baseline_report.export_baseline(svc, "p1", b["id"], "pdf")
    assert pdf.startswith(b"%PDF-1.4") and media == "application/pdf" and name == "SYS-BL_v1.0.pdf"
    pypdf = pytest.importorskip("pypdf")
    reader = pypdf.PdfReader(io.BytesIO(pdf))
    ptext = "\n".join(pg.extract_text() for pg in reader.pages)
    assert "SYS-BL v1.0" in ptext and "Signature valid" in ptext and "HW_Horn" in ptext
    m, _, mname = baseline_report.export_milestones(svc, "p1", "docx")
    mtext = "\n".join(c.text for t in Document(io.BytesIO(m)).tables for r in t.rows for c in r.cells)
    assert mname == "Milestones.docx" and "A-sample" in mtext and "SYS-BL v1.0" in mtext and "Signature valid" in mtext


def test_api_sign_verify_settings_and_exports(site):
    from app.main import app
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "VCU"}).json()["id"]
    st = c.post(f"/api/projects/{pid}/baselines/milestones/defaults").json()
    assert st["settings"] == {"approverDiffers": False}
    bid = c.post(f"/api/projects/{pid}/baselines", json={"milestoneId": st["milestones"][0]["id"], "reason": "r",
                                                          "waiver": "w"}).json()["baseline"]["id"]
    # sign-in is off in this test site: the signer types a name instead of a password
    r = c.post(f"/api/projects/{pid}/baselines/{bid}/sign", json={"meaning": "approved"})
    assert r.status_code == 400 and "Type your name" in r.json()["detail"]
    assert c.post(f"/api/projects/{pid}/baselines/{bid}/sign", json={"meaning": "maybe", "name": "A"}).status_code == 400
    r = c.post(f"/api/projects/{pid}/baselines/{bid}/sign", json={"meaning": "approved", "name": "Asha", "comment": "ok"})
    assert r.status_code == 200 and r.json()["signature"]["method"] == "name typed (sign-in off)" and "seal" not in r.json()["signature"]
    assert r.json()["state"]["baselines"][0]["status"] == "approved"
    v = c.get(f"/api/projects/{pid}/baselines/{bid}/signatures/verify").json()
    assert v["status"] == "valid" and v["signatures"][0]["valid"]
    assert c.put(f"/api/projects/{pid}/baselines/settings", json={"approverDiffers": True}).json()["settings"]["approverDiffers"]
    r = c.get(f"/api/projects/{pid}/baselines/{bid}/export", params={"format": "docx"})
    assert r.status_code == 200 and 'filename="SYS-BL_v1.0.docx"' in r.headers["content-disposition"]
    r = c.get(f"/api/projects/{pid}/baselines/{bid}/export", params={"format": "pdf"})
    assert r.status_code == 200 and r.content.startswith(b"%PDF") and r.headers["content-type"] == "application/pdf"
    assert c.get(f"/api/projects/{pid}/baselines/{bid}/export", params={"format": "xls"}).status_code == 400
    r = c.get(f"/api/projects/{pid}/baselines/milestones/export", params={"format": "pdf"})
    assert r.status_code == 200 and r.content.startswith(b"%PDF")
    assert c.get(f"/api/projects/{pid}/baselines/BL-404/export").status_code == 400
