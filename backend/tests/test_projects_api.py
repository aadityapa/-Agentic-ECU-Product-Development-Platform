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
