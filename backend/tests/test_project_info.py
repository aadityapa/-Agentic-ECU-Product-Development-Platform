"""Project information (Project setup) and the project's own documents."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app
from app.services import auth_service as auth


@pytest.fixture()
def site(tmp_path, monkeypatch):
    from app.store import file_store
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path / "data")
    (tmp_path / "data").mkdir()
    monkeypatch.setenv("ECU_AUTH", "0")
    return tmp_path / "data"


def _project(c: TestClient, name: str = "Truck BCM") -> str:
    return c.post("/api/projects", json={"name": name}).json()["id"]


def test_a_project_without_information_reads_as_all_empty(site):
    c = TestClient(app)
    pid = _project(c)
    r = c.get(f"/api/projects/{pid}/info")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "" and body["projectCode"] == ""
    assert body["customer"] == {"oem": "", "plant": "", "partNumber": "", "projectCode": ""}
    assert body["technical"]["networks"] == []
    docs = c.get(f"/api/projects/{pid}/project-docs").json()
    assert set(docs) == {"customer_specs", "sor", "nda", "change_requests"} and all(v == [] for v in docs.values())
    assert c.get("/api/projects/nope/info").status_code == 404


def test_information_is_saved_and_shows_on_the_project_list(site):
    c = TestClient(app)
    pid = _project(c)
    info = c.get(f"/api/projects/{pid}/info").json()
    info["status"] = "RFQ"
    info["projectCode"] = "KX-26-BCM-001"
    info["customer"]["oem"] = "Acme Motors"
    info["milestones"]["sop"] = "2027-09-01"
    info["technical"]["networks"] = ["CAN FD", "LIN"]
    info["compliance"]["asil"] = "B"
    saved = c.put(f"/api/projects/{pid}/info", json=info)
    assert saved.status_code == 200 and saved.json()["updatedAt"]
    again = c.get(f"/api/projects/{pid}/info").json()
    assert again["customer"]["oem"] == "Acme Motors" and again["milestones"]["sop"] == "2027-09-01"
    [row] = c.get("/api/projects").json()
    assert row["customer"] == "Acme Motors" and row["projectStatus"] == "RFQ"


@pytest.mark.parametrize("patch", [
    {"status": "Shipped"},
    {"milestones": {"sop": "01/09/2027"}},
    {"milestones": {"sop": "2027-02-30"}},
    {"technical": {"networks": ["MOST"]}},
    {"technical": {"supplyVoltage": "36 V"}},
    {"compliance": {"asil": "E"}},
    {"customer": {"oem": "x" * 301}},
])
def test_wrong_values_are_refused(site, patch):
    c = TestClient(app)
    pid = _project(c)
    assert c.put(f"/api/projects/{pid}/info", json=patch).status_code == 422


def test_documents_are_added_listed_and_removed_per_slot(site):
    c = TestClient(app)
    pid = _project(c)
    r = c.post(f"/api/projects/{pid}/project-docs/sor",
               files=[("files", ("SOR v2.pdf", b"%PDF-1", "application/pdf")), ("files", ("notes.txt", b"hi", "text/plain"))])
    assert r.status_code == 200 and [d["name"] for d in r.json()] == ["SOR v2.pdf", "notes.txt"]
    docs = c.get(f"/api/projects/{pid}/project-docs").json()
    assert [d["name"] for d in docs["sor"]] == ["notes.txt", "SOR v2.pdf"] and docs["nda"] == []
    assert (site / pid / "project_documents" / "sor" / "SOR v2.pdf").read_bytes() == b"%PDF-1"
    # kept as they are: not requirement documents
    assert c.get(f"/api/projects/{pid}/documents").json() == []
    assert c.delete(f"/api/projects/{pid}/project-docs/sor/notes.txt").status_code == 204
    assert [d["name"] for d in c.get(f"/api/projects/{pid}/project-docs").json()["sor"]] == ["SOR v2.pdf"]
    assert c.delete(f"/api/projects/{pid}/project-docs/sor/notes.txt").status_code == 404


def test_document_names_cannot_leave_their_slot(site):
    c = TestClient(app)
    pid = _project(c)
    assert c.post(f"/api/projects/{pid}/project-docs/secrets",
                  files=[("files", ("a.txt", b"x", "text/plain"))]).status_code == 400
    r = c.post(f"/api/projects/{pid}/project-docs/nda", files=[("files", ("..\\..\\info.json", b"x", "text/plain"))])
    assert r.status_code == 200 and r.json()[0]["name"] == "info.json"
    assert (site / pid / "project_documents" / "nda" / "info.json").exists()
    assert not (site / pid / "info.json").exists()
    assert c.post(f"/api/projects/{pid}/project-docs/nda", files=[("files", ("..", b"x", "text/plain"))]).status_code == 400
    assert c.delete(f"/api/projects/{pid}/project-docs/nda/..%2F..%2Fproject.json").status_code in (400, 404)
    assert (site / pid / "project.json").exists()


def test_only_the_owner_reaches_a_projects_information(site, monkeypatch):
    monkeypatch.setenv("ECU_AUTH", "1")
    auth._fails.clear()
    pw = "correct-horse-9"
    auth.create_admin("boss", pw, "Boss", "boss@karnex.in")
    auth.add_user("asha", pw, "Asha", email="asha@karnex.in")
    auth.add_user("ravi", pw, "Ravi", email="ravi@karnex.in")

    def signed(user):
        c = TestClient(app)
        assert c.post("/api/auth/login", json={"username": user, "password": pw}).status_code == 200
        return c

    asha, ravi = signed("asha"), signed("ravi")
    pid = _project(asha)
    assert asha.get(f"/api/projects/{pid}/info").status_code == 200
    assert ravi.get(f"/api/projects/{pid}/info").status_code == 404
    assert ravi.put(f"/api/projects/{pid}/info", json={"status": "RFI"}).status_code == 404
    assert ravi.get(f"/api/projects/{pid}/project-docs").status_code == 404
    assert ravi.post(f"/api/projects/{pid}/project-docs/nda", files=[("files", ("a.txt", b"x", "text/plain"))]).status_code == 404
    assert TestClient(app).get(f"/api/projects/{pid}/info").status_code == 401
