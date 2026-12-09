"""API tests using FastAPI TestClient with an isolated per-test store."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api.projects import get_service
from app.main import app
from app.services.project_service import ProjectService
from app.store.file_store import FileStore


@pytest.fixture()
def client(tmp_path):
    store = FileStore(data_dir=tmp_path / "projects")
    app.dependency_overrides[get_service] = lambda: ProjectService(store=store)
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["phase"] == 1


def test_create_and_get(client):
    r = client.post("/api/projects", json={"name": "Body ECU"})
    assert r.status_code == 201
    body = r.json()
    assert body["status"] == "draft"
    assert body["ecuType"] is None
    assert body["tabAvailability"]["requirements"] is True
    assert body["tabAvailability"]["build"] is False

    pid = body["id"]
    r2 = client.get(f"/api/projects/{pid}")
    assert r2.status_code == 200
    assert r2.json()["name"] == "Body ECU"


def test_get_missing_returns_404(client):
    assert client.get("/api/projects/nope").status_code == 404


def test_list_returns_created(client):
    client.post("/api/projects", json={"name": "A"})
    client.post("/api/projects", json={"name": "B"})
    r = client.get("/api/projects")
    assert r.status_code == 200
    names = {p["name"] for p in r.json()}
    assert {"A", "B"} <= names


def test_rename(client):
    pid = client.post("/api/projects", json={"name": "Old"}).json()["id"]
    r = client.patch(f"/api/projects/{pid}/name", json={"name": "New"})
    assert r.status_code == 200
    assert r.json()["name"] == "New"


def test_advance_stage_unlocks_tab(client):
    pid = client.post("/api/projects", json={"name": "X"}).json()["id"]
    r = client.post(f"/api/projects/{pid}/advance/requirements")
    assert r.status_code == 200
    body = r.json()
    assert body["tabAvailability"]["clarifications"] is True
    assert body["status"] == "in_progress"


def test_save_id_mismatch_rejected(client):
    project = client.post("/api/projects", json={"name": "X"}).json()
    project["id"] = "tampered"
    r = client.put(f"/api/projects/{project['id']}", json=project)
    # path id 'tampered' matches body id 'tampered' -> save proceeds; instead
    # send mismatched path to prove the guard:
    r2 = client.put("/api/projects/other-id", json=project)
    assert r2.status_code == 400


def test_close_records_history(client):
    pid = client.post("/api/projects", json={"name": "X"}).json()["id"]
    r = client.post(f"/api/projects/{pid}/close")
    assert r.status_code == 200
    assert r.json()["history"][-1]["kind"] == "closed"


def test_create_rejects_empty_name(client):
    r = client.post("/api/projects", json={"name": ""})
    assert r.status_code == 422  # pydantic validation


def test_setup_wizard_is_kept_with_the_project_until_it_is_finished(client):
    pid = client.post("/api/projects", json={"name": "Pro VCU"}).json()["id"]
    assert client.get(f"/api/projects/{pid}/wizard-draft").json() == {"draft": None}
    assert client.put(f"/api/projects/{pid}/wizard-draft", json={"draft": {"step": 5, "name": "Pro VCU", "ecuNo": 12}}).status_code == 200
    assert client.get(f"/api/projects/{pid}/wizard-draft").json()["draft"] == {"step": 5, "name": "Pro VCU", "ecuNo": 12}
    assert client.put(f"/api/projects/{pid}/wizard-draft", json={"draft": "x"}).status_code == 400
    assert client.delete(f"/api/projects/{pid}/wizard-draft").status_code == 204
    assert client.get(f"/api/projects/{pid}/wizard-draft").json() == {"draft": None}
    assert client.get("/api/projects/nope/wizard-draft").status_code == 404


def test_the_set_up_files_are_kept_on_the_server_for_any_browser(client):
    """KARNEX, 2026-12-09 (BYD_VCU): the set-up's specification files were only in the browser that added them."""
    pid = client.post("/api/projects", json={"name": "BYD_VCU"}).json()["id"]
    base = f"/api/projects/{pid}/wizard-files"
    assert client.get(base).json() == {"manifest": None, "have": []}
    # a list naming a file not kept yet is refused
    row = {"id": "abc123", "name": "VCU_Spec.docx", "size": 4, "lastModified": 1765000000000, "type": "application/msword"}
    assert client.put(base, json={"manifest": {"reqDocs": [row]}}).status_code == 409
    assert client.put(f"{base}/blob/abc123", content=b"spec").status_code == 200
    assert client.put(f"{base}/blob/dbc0001", content=b"BU_: VCU").status_code == 200
    assert client.put(f"{base}/blob/old0001", content=b"old").status_code == 200
    dbc = {"id": "dbc0001", "name": "PT_CAN.dbc", "size": 8, "lastModified": 1, "type": "", "channel": "CAN0"}
    assert client.put(base, json={"manifest": {"reqDocs": [row], "dbc": [dbc]}}).json() == {"kept": True, "files": 2}
    got = client.get(base).json()
    assert got["manifest"]["reqDocs"] == [row]
    assert got["manifest"]["dbc"] == [dbc]
    assert got["have"] == ["abc123", "dbc0001"]                     # a file no list names is dropped
    assert client.get(f"{base}/blob/abc123").content == b"spec"
    assert client.get(f"{base}/blob/old0001").status_code == 404
    assert client.put(f"{base}/blob/..%2Fx", content=b"x").status_code in (400, 404)
    assert client.put(f"{base}/blob/AB", content=b"x").status_code == 400
    # finishing the set-up drops them with the kept set-up
    assert client.delete(f"/api/projects/{pid}/wizard-draft").status_code == 204
    assert client.get(base).json() == {"manifest": None, "have": []}
    assert client.get("/api/projects/nope/wizard-files").status_code == 404
