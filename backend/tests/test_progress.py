"""Progress counts only what was really done in the project (engineer, 2026-12-08)."""
import json

from app.services import progress
from app.services.project_service import ProjectService
from app.store.file_store import FileStore


def _write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def test_a_new_project_has_done_nothing(tmp_path):
    svc = ProjectService(FileStore(tmp_path))
    p = svc.create("ABS")
    got = progress.gather(tmp_path / p.id)
    assert got["setup"]["mode"] == "none"
    assert got["documents"] == {"total": 0, "analysed": 0}
    assert got["issues"] == {"total": 0, "open": 0}
    assert got["architecture"] is False
    assert got["kstack"] == {"created": False, "pushed": False, "generated": False}
    assert got["ide"] == {"created": False}
    assert got["build"]["status"] == ""
    assert got["testenv"] == {"created": False}


def test_set_up_draft_counts_only_confirmed_steps(tmp_path):
    d = tmp_path / "p1"
    _write(d / "wizard_draft.json", {"name": "ABS", "step": 5, "domain": "Braking", "ecuNo": 11,
                                     "doneSteps": ["reqs", "fns"], "syncedDocs": ["a.docx", "b.xlsx"]})
    s = progress.gather(d)["setup"]
    assert s["mode"] == "new" and s["domain"] and s["ecu"]
    assert s["steps"] == ["reqs", "fns"]          # "step" (where the wizard stands) counts for nothing
    assert s["syncedDocs"] == 2


def test_saved_hardware_documents_analysis_and_tools(tmp_path):
    d = tmp_path / "p2"
    _write(d / "ecu_selection.json", {"variantId": "high", "hardware": {
        "domain": "Powertrain", "functions": ["A", "B"], "notConsidered": ["S3"],
        "signals": [{"name": "S1"}, {"name": "S2"}, {"name": "S3"}],
        "pins": [{"connector": "X1", "pin": "1", "kind": "di", "label": "S1"}, {"connector": "X1", "pin": "2", "kind": "di", "label": "IP-3"}]}})
    _write(d / "documents.json", [{"id": "d1", "status": "extracted"}, {"id": "d2", "status": "extracted"}, {"id": "d3"}])
    _write(d / "analysis.json", {"statements": [{"id": "s1", "docId": "d1", "flags": ["ambiguous"]}, {"id": "s2", "docId": "d2"}],
                                 "clarifications": [{"question": "q1", "userAnswer": "yes"}, {"question": "q2"}],
                                 "ecuIdentification": {"questions": ["which?"]}})
    _write(d / "issues.json", [{"resolution": {"action": "open"}}, {"resolution": {"action": "accept"}}])
    _write(d / "workspace.json", {"kpaPath": "x.kpa", "lastGenerate": {"ok": True}, "ideProjectPath": ""})
    _write(d / "kstack_sync.json", {"baseline": {"takenAt": "t"}})
    _write(d / "ide" / "builds" / "history.json", [{"id": "b2", "status": "failed", "errors": 3}, {"id": "b1", "status": "passed"}])
    _write(d / "testenv" / "state.json", {"createdAt": {"vehsim": "t"}})
    got = progress.gather(d)
    assert got["setup"] == {"mode": "edit", "steps": [], "domain": True, "ecu": True, "board": True,
                            "functions": 2, "signals": 2, "signalsPlaced": 1, "syncedDocs": 0, "issues": 0, "answered": 0,
                            "boardMode": ""}
    assert got["documents"] == {"total": 3, "analysed": 2}
    assert got["analysis"] == {"statements": 2, "flagged": 1, "clarifications": 2, "answered": 1, "ecuQuestions": 1}
    assert got["issues"] == {"total": 2, "open": 1}
    assert got["kstack"] == {"created": True, "pushed": True, "generated": True}
    assert got["ide"] == {"created": False}
    assert got["build"] == {"status": "failed", "errors": 3}        # the last build
    assert got["testenv"] == {"created": True}


def test_saved_hardware_wins_over_a_draft_left_behind(tmp_path):
    d = tmp_path / "p4"
    _write(d / "wizard_draft.json", {"domain": "Body", "ecuNo": 3, "doneSteps": [], "syncedDocs": "spec.docx|100\nmatrix.xlsx|200",
                                     "issues": [{"status": "open"}]})
    _write(d / "ecu_selection.json", {"variantId": "high", "hardware": {"domain": "Body", "issues": [
        {"title": "a", "status": "answered"}, {"title": "b", "status": "skipped"}, {"title": "c"}]}})
    s = progress.gather(d)["setup"]
    assert s["mode"] == "edit" and s["board"]
    assert s["syncedDocs"] == 2                      # analysed in the set-up, before the project was made
    assert (s["issues"], s["answered"]) == (3, 1)   # skipped is still open


def test_pins_labelled_with_board_names_count_the_pins_wired(tmp_path):
    d = tmp_path / "p5"
    _write(d / "ecu_selection.json", {"variantId": "high", "hardware": {
        "signals": [{"name": "HW_A"}, {"name": "HW_B"}, {"name": "HW_C"}],
        "pins": [{"connector": "X1", "pin": "1", "kind": "ai", "label": "AN_IN_1"}, {"connector": "X1", "pin": "2", "kind": "di", "label": "IP-1"}]}})
    assert progress.gather(d)["setup"]["signalsPlaced"] == 2


def test_list_and_snapshot_carry_the_progress(tmp_path):
    svc = ProjectService(FileStore(tmp_path))
    p = svc.create("ABS")
    _write(tmp_path / p.id / "wizard_draft.json", {"domain": "Braking", "ecuNo": 11, "doneSteps": ["reqs"]})
    [s] = svc.store.list_summaries()
    assert s.progress["setup"]["steps"] == ["reqs"]
    assert svc.snapshot(p.id).progress["setup"]["mode"] == "new"


def test_unreadable_files_count_as_nothing(tmp_path):
    d = tmp_path / "p3"
    d.mkdir()
    for f in ("wizard_draft.json", "documents.json", "analysis.json", "issues.json", "workspace.json"):
        (d / f).write_text("{not json", encoding="utf-8")
    got = progress.gather(d)
    assert got["documents"]["total"] == 0 and got["setup"]["mode"] == "none"
