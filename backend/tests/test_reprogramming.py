"""The reprogramming procedure from the customer's specification, its approval, the baseline and K-Flash
(KARNEX, 2026-12-08)."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app.services.baseline_service import BaselineService
from app.services.reprogramming import (KFLASH_FIELDS, ReprogrammingError, ReprogrammingService, build_steps,
                                        check_step, kflash_payload, read_spec)

SPEC = [
    "7 Reprogramming",
    "7.1 General: the ECU shall support reprogramming through its flash bootloader (UDS ISO 14229 on CAN).",
    "7.2 The tester sends physical requests on CAN ID 0x7E0; the ECU sends its response on 0x7E8. Functional requests use 0x7DF.",
    "7.3 The tester shall enter the extended session (0x10 0x03), disable DTC setting (0x85 0x02) and stop normal communication with CommunicationControl 0x28 0x03 0x01.",
    "7.4 The tester shall enter the programming session (10 02) and unlock security access level 0x11 (seed request 27 11).",
    "7.5 The fingerprint (DID F15A) shall be written before the memory is erased.",
    "7.6 Erasing the memory uses routine 31 01 FF 00. The download uses RequestDownload 0x34, TransferData 0x36 and RequestTransferExit 0x37.",
    "7.7 Check memory: routine 31 01 02 02 with the CRC32 of each block. Check programming dependencies with 31 01 FF 01.",
    "7.8 Timing: P2 server max = 50 ms, P2* = 5000 ms. The ECU is reset with ECU reset 11 01.",
]


def _w(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def _doc(d, lines, name="BCM_SystemSpec.docx", doc_id="d1"):
    docs = json.loads((d / "documents.json").read_text()) if (d / "documents.json").is_file() else []
    docs.append({"id": doc_id, "filename": name, "sha256": doc_id, "version": 1})
    _w(d / "documents.json", docs)
    _w(d / "units" / f"{doc_id}.json", [{"id": f"u{i}", "docId": doc_id, "kind": "paragraph",
                                         "sourceRef": {"paragraph": i + 1}, "content": t} for i, t in enumerate(lines)])


@pytest.fixture(autouse=True)
def _no_ai(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "mock")


@pytest.fixture()
def svc(tmp_path):
    (tmp_path / "p1").mkdir()
    return ReprogrammingService(tmp_path)


# ----------------------------------------------------------------------------- reading the specification
def test_reads_the_procedure_from_the_specification(svc, tmp_path):
    _doc(tmp_path / "p1", ["1 Scope", "The BCM controls the lights."] + SPEC)
    spec = read_spec(tmp_path, "p1")
    assert spec["found"] and spec["inContext"] == ["BCM_SystemSpec.docx"]
    assert spec["params"]["txId"] == "7E0" and spec["params"]["rxId"] == "7E8" and spec["params"]["functionalId"] == "7DF"
    assert spec["params"]["securityLevel"] == "11" and spec["params"]["p2Ms"] == 50 and spec["params"]["p2StarMs"] == 5000
    assert spec["params"]["checksum"] == "CRC32"

    v = svc.scan("p1", "Asha")
    assert v["status"] == "draft" and v["source"] == "spec" and v["version"] == 1 and v["scan"]["found"]
    names = [s["name"] for s in v["steps"]]
    assert names == ["Extended Session", "Communication Control", "Control DTC Setting Off", "Programming Session",
                     "Security Access", "Write Fingerprint", "Erase Memory", "Request Download", "Transfer Data",
                     "Request Transfer Exit", "Check Memory", "Check Programming Dependencies", "ECU Reset"]
    sec = next(s for s in v["steps"] if s["name"] == "Security Access")
    assert sec["actionCommand"] == "27 11" and sec["expectedResult"] == "67 12"
    assert sec["source"]["kind"] == "spec" and sec["source"]["where"].startswith("BCM_SystemSpec.docx §7.4")
    assert "unlock security access" in sec["source"]["text"]
    # the open points: no missing IDs, timings or level; the fingerprint data to confirm
    texts = " ".join(p["text"] for p in v["openPoints"])
    assert "CAN IDs" not in texts and "P2" not in texts and "fingerprint" in texts.lower()
    assert v["problems"] == [] and all(check_step(s) is None for s in v["steps"])


def test_a_specification_without_a_procedure_asks_the_question(svc, tmp_path):
    _doc(tmp_path / "p1", ["1 Scope", "The BCM shall switch the low beam.", "Diagnostics: DID F190 VIN, read with 22 F1 90."])
    v = svc.scan("p1")
    assert v["status"] == "none" and v["scan"]["found"] is False and v["steps"] == [] and v["required"] is None
    v = svc.set_required("p1", False, "Asha", "EOL only, no field update")
    assert v["status"] == "not_required" and v["statusLabel"] == "No reprogramming"
    v = svc.set_required("p1", True, "Asha")
    assert v["status"] == "draft" and v["source"] == "template" and len(v["steps"]) == 13 and v["version"] == 1
    assert [s["actionCommand"] for s in v["steps"]][:6] == ["10 01", "10 03", "28 03 01", "85 02", "10 02", "27 11"]
    assert all(s["source"]["kind"] == "template" for s in v["steps"])
    assert any("CAN IDs" in p["text"] for p in v["openPoints"])


def test_edits_are_checked_and_rebuild_the_steps(svc):
    svc.set_required("p1", True)
    with pytest.raises(ReprogrammingError, match="odd byte"):
        svc.update("p1", params={"securityLevel": "02"})
    with pytest.raises(ReprogrammingError, match="CAN ID"):
        svc.update("p1", params={"txId": "XYZ"})
    v = svc.update("p1", params={"securityLevel": "0x01", "txId": "0x7e0", "rxId": "7E8", "checksum": "CRC16"}, rebuild=True)
    sec = next(s for s in v["steps"] if s["concept"] == "security")
    assert sec["actionCommand"] == "27 01" and sec["expectedResult"] == "67 02"
    assert next(s for s in v["steps"] if s["concept"] == "check_memory")["actionCommand"] == "31 01 02 02 ${crc16}"
    steps = v["steps"]
    steps[0] = {**steps[0], "actionCommand": "10 0G"}
    with pytest.raises(ReprogrammingError, match="hex"):
        svc.update("p1", steps=steps)
    steps[0] = {**steps[0], "actionCommand": "1001"}
    v = svc.update("p1", steps=steps)
    assert v["steps"][0]["actionCommand"] == "10 01" and v["steps"][0]["source"]["kind"] == "template"
    steps = v["steps"] + [{"name": "Wait", "actionType": "DELAY", "actionCommand": "500"}]
    v = svc.update("p1", steps=steps)
    assert v["steps"][-1]["source"]["kind"] == "engineer"


def test_customer_approval_and_a_new_revision(svc):
    svc.set_required("p1", True)
    with pytest.raises(ReprogrammingError, match="Send"):
        svc.record("p1", "approved", "A. Rao", "MAIL-2291")
    v = svc.send("p1", "Asha", "A. Rao (OEM)")
    assert v["status"] == "sent" and v["approval"]["to"] == "A. Rao (OEM)"
    with pytest.raises(ReprogrammingError, match="reference"):
        svc.record("p1", "approved", "A. Rao", "")
    v = svc.record("p1", "change_requested", "A. Rao", comment="Use level 01")
    assert v["status"] == "change_requested"
    svc.update("p1", params={"securityLevel": "01"}, rebuild=True)
    svc.send("p1")
    v = svc.record("p1", "approved", "A. Rao", "MAIL-2291", by="Asha")
    assert v["status"] == "approved" and v["approved"] and v["version"] == 1
    assert all(p["status"] == "accepted" for p in v["openPoints"])
    with pytest.raises(ReprogrammingError, match="approved"):
        svc.set_required("p1", False)
    v = svc.update("p1", params={"p2StarMs": 6000})
    assert v["status"] == "draft" and v["version"] == 2 and v["approval"] is None
    assert v["label"] == "Reprogramming procedure v2"


def test_kflash_payload():
    state = {"params": {"txId": "7E0", "rxId": "7E8", "p2Ms": 40, "p2StarMs": 4000, "paddingByte": "CC"},
             "steps": build_steps({})}
    k = kflash_payload(state, "SYS-BL v1.0 · Reprogramming procedure v1")
    assert k["sequence"]["name"].startswith("SYS-BL v1.0") and len(k["sequence"]["steps"]) == 13
    assert all(set(s) == set(KFLASH_FIELDS) for s in k["sequence"]["steps"])
    assert k["diagnostic"] == {"interface": "Bits11Normal", "p2Ms": 40, "p2StarMs": 4000, "s3ClientMs": 5000,
                               "txId": "7E0", "rxId": "7E8", "paddingEnabled": True, "paddingByte": "CC"}
    assert k["sequence"]["steps"][6]["actionCommand"] == "31 01 FF 00 44 ${addr} ${size}"


# ----------------------------------------------------------------------------- baseline and K-Flash
def _baseline_ready(d):
    _w(d / "project.json", {"id": d.name, "name": "BCM"})


def test_the_baseline_freezes_the_procedure_and_kflash_reads_it(svc, tmp_path):
    d = tmp_path / "p1"
    _baseline_ready(d)
    _doc(d, SPEC)
    svc.scan("p1")
    bs = BaselineService(tmp_path)
    bs.add_milestone("p1", "B-sample")
    ms = bs.load("p1")["milestones"][0]["id"]
    assert "not customer-approved" in bs.view("p1")["reprogramming"]["warning"]
    b1 = bs.create("p1", ms, "first", waiver="early")
    assert b1["reprogramming"]["status"] == "draft" and "not customer-approved" in b1["reprogramming"]["warning"]
    assert "reprog" in b1["items"] and (bs.snapshot_dir("p1", b1["id"]) / "reprogramming.json").is_file()
    bs.approve("p1", b1["id"])
    # approved by the customer afterwards: the live draft changed, the baseline did not
    svc.send("p1")
    svc.record("p1", "approved", "A. Rao", "MAIL-2291")
    changed = bs.draft_changed("p1")
    assert changed["any"] and changed["changed"] == 1
    diff = bs.compare("p1", b1["id"])
    row = next(r for r in diff["items"] if r["kind"] == "reprog")
    assert row["change"] == "changed" and "customer approved" in row["after"] and set(row["stages"]) == {"swdesign", "vv"}
    b2 = bs.create("p1", ms, "approved procedure", waiver="early")
    assert b2["reprogramming"]["approved"] and b2["reprogramming"]["warning"] == ""
    bs.approve("p1", b2["id"])
    bs.select_stage("p1", "swdesign", b1["id"], "")

    ff = svc.for_flash("p1", "swdesign")
    assert [o["ref"] for o in ff["options"]] == [b2["id"], b1["id"], "draft"]
    assert ff["default"] == b1["id"] and ff["stageBaselineId"] == b1["id"]     # the stage's baseline first
    o1, o2, live = ff["options"]
    assert o1["approved"] and o1["kflash"]["sequence"]["name"] == "SYS-BL v1.1 · Reprogramming procedure v1"
    assert not o2["approved"] and o2["procedureStatus"] == "draft"
    assert live["traced"] is False and "not baselined" in live["kflash"]["sequence"]["name"]
    assert o1["kflash"]["diagnostic"]["txId"] == "7E0"
    assert svc.for_flash("p1", "vv")["default"] == b2["id"]                   # no V&V baseline: the newest approved


def test_api_round_trip(tmp_path, monkeypatch):
    from app.core.config import settings
    from app.main import app
    from app.store import file_store
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path / "data")
    (tmp_path / "data").mkdir()
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "BCM"}).json()["id"]
    assert c.get(f"/api/projects/{pid}/reprogramming").json()["status"] == "none"
    assert c.post(f"/api/projects/{pid}/reprogramming/scan").json()["scan"]["found"] is False
    assert c.post(f"/api/projects/{pid}/reprogramming/send").status_code == 400
    v = c.post(f"/api/projects/{pid}/reprogramming/required", json={"required": True}).json()
    assert v["status"] == "draft" and len(v["steps"]) == 13
    r = c.put(f"/api/projects/{pid}/reprogramming", json={"params": {"txId": "7E0", "rxId": "7E8"}})
    assert r.status_code == 200 and r.json()["params"]["txId"] == "7E0"
    assert c.put(f"/api/projects/{pid}/reprogramming", json={"params": {"securityLevel": "12"}}).status_code == 400
    p = c.post(f"/api/projects/{pid}/reprogramming/open-points/new", json={"text": "Block layout?"}).json()["openPoints"][-1]
    v = c.post(f"/api/projects/{pid}/reprogramming/open-points/{p['id']}", json={"status": "answered", "answer": "2 blocks"}).json()
    assert v["openPoints"][-1]["status"] == "answered"
    for fmt, magic in (("docx", b"PK"), ("pdf", b"%PDF")):
        r = c.get(f"/api/projects/{pid}/reprogramming/export", params={"format": fmt})
        assert r.status_code == 200 and r.content.startswith(magic) and "Reprogramming_procedure_v1" in r.headers["content-disposition"]
    assert c.post(f"/api/projects/{pid}/reprogramming/send", json={"to": "OEM"}).json()["status"] == "sent"
    r = c.post(f"/api/projects/{pid}/reprogramming/approval", json={"decision": "approved", "approver": "A. Rao", "reference": "MAIL-1"})
    assert r.status_code == 200 and r.json()["approved"]
    ff = c.get(f"/api/projects/{pid}/reprogramming/for-flash", params={"stage": "vv"}).json()
    assert ff["default"] is None and ff["options"][-1]["ref"] == "draft" and ff["options"][-1]["usable"]
    assert c.get("/api/projects/nope/reprogramming").status_code == 404
