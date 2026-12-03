"""Release-1 gap-closure — import auto-creates a project (spec opening line)."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api.documents import get_doc_service
from app.api.projects import get_service
from app.main import app
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore


@pytest.fixture()
def client(tmp_path):
    data = tmp_path / "data"
    app.dependency_overrides[get_doc_service] = lambda: DocumentService(
        doc_store=DocumentStore(data_dir=data)
    )
    app.dependency_overrides[get_service] = lambda: ProjectService(store=FileStore(data_dir=data))
    # ProjectService() constructed inside the endpoint uses the default store;
    # point the default store at the tmp dir for isolation.
    import app.store.file_store as fs
    import app.store.document_store as ds
    fs.store.data_dir = data
    ds.store.data_dir = data
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_import_creates_project(client):
    files = {"files": ("brake_reqs.txt", b"The ECU shall control braking over CAN.", "text/plain")}
    r = client.post("/api/import", files=files)
    assert r.status_code == 200
    body = r.json()
    assert body["autoCreated"] is True
    assert body["project"]["name"] == "brake_reqs"
    assert body["project"]["status"] == "draft"
    assert len(body["documents"]) == 1
    assert body["documents"][0]["status"] == "extracted"
