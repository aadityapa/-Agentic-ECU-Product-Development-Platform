"""API tests for the setup + snapshot endpoints."""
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


def _create(client) -> str:
    return client.post("/api/projects", json={"name": "X"}).json()["id"]


def test_put_setup_and_get_back(client):
    pid = _create(client)
    r = client.put(
        f"/api/projects/{pid}/setup",
        json={
            "customer": "Acme",
            "vehiclePlatform": "EV-1",
            "ecuType": "IPC",
            "developmentStandard": "autosar_classic",
            "confidentiality": "confidential",
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["setup"]["customer"] == "Acme"
    assert body["setup"]["developmentStandard"] == "autosar_classic"
    assert body["ecuType"] == "IPC"


def test_setup_all_optional_except_name(client):
    pid = _create(client)
    r = client.put(f"/api/projects/{pid}/setup", json={})
    assert r.status_code == 200  # empty setup is valid


def test_snapshot_endpoint(client):
    pid = _create(client)
    r = client.get(f"/api/projects/{pid}/snapshot")
    assert r.status_code == 200
    snap = r.json()
    assert snap["analysisStatus"] == "not_started"
    assert snap["importedFiles"] == 0
    assert "latestActivity" in snap


def test_setup_missing_project_404(client):
    assert client.put("/api/projects/nope/setup", json={}).status_code == 404


def test_snapshot_missing_project_404(client):
    assert client.get("/api/projects/nope/snapshot").status_code == 404
