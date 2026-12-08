"""System Engineering stages kept on the server (api/syseng_stages.py) and read by the progress and the Baseline gate."""
from fastapi.testclient import TestClient

from app.services import progress


def _client(tmp_path, monkeypatch):
    from app.core.config import settings
    from app.main import app
    from app.store import file_store
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path / "data")
    (tmp_path / "data").mkdir()
    return TestClient(app)


def test_round_trip_and_unknown_project(tmp_path, monkeypatch):
    c = _client(tmp_path, monkeypatch)
    pid = c.post("/api/projects", json={"name": "BCM"}).json()["id"]
    assert c.get(f"/api/projects/{pid}/syseng-stages").json() is None
    body = {"keys": {"analysed": "a|1|2", "synced": "a|1|2", "bogus": "x"},
            "stages": {"specs": {"state": "done", "done": 1, "total": 1, "text": "1 file analysed"},
                       "sync": {"state": "active", "done": 9, "total": 3, "text": "Synced · 2 issues open"},
                       "nope": {"state": "done", "done": 1, "total": 1, "text": ""}},
            "issues": [{"id": "i1", "status": "skipped"}]}
    rec = c.put(f"/api/projects/{pid}/syseng-stages", json=body).json()
    assert rec["keys"] == {"analysed": "a|1|2", "synced": "a|1|2"}
    assert set(rec["stages"]) == {"specs", "sync"} and rec["stages"]["sync"]["done"] == 3
    assert c.get(f"/api/projects/{pid}/syseng-stages").json()["issues"] == [{"id": "i1", "status": "skipped"}]
    assert c.get("/api/projects/nope/syseng-stages").status_code == 404


def test_stages_are_the_measure_and_the_gate(tmp_path, monkeypatch):
    c = _client(tmp_path, monkeypatch)
    pid = c.post("/api/projects", json={"name": "BCM"}).json()["id"]
    d = tmp_path / "data" / pid
    before = {g["area"]: g for g in progress.syseng_gates(d)}
    assert before["sync"]["label"] == "Sync" and before["sysconfig"]["label"] == "HW Signals"
    stages = {k: {"state": "done", "done": 2, "total": 2, "text": "done"} for k in ("specs", "analysis", "sync", "sysconfig", "sysarch")}
    # a change upstream: the stages after Collect back at 0 %
    stages["analysis"] = {"state": "pending", "done": 0, "total": 3, "text": "Specifications changed · analyse again"}
    c.put(f"/api/projects/{pid}/syseng-stages", json={"keys": {}, "stages": stages})
    m = progress.measures(progress.gather(d))
    assert m["specs"] == (2, 2, "done") and m["analysis"] == (0, 3, "Specifications changed · analyse again")
    gates = {g["area"]: g for g in progress.syseng_gates(d)}
    assert gates["specs"]["ok"] and not gates["analysis"]["ok"] and gates["analysis"]["percent"] == 0
