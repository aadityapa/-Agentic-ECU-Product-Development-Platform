"""Phase 22/23 — recovery + delivery package tests."""
from __future__ import annotations

import io
import zipfile

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.requirement import ApproveRequest
from app.services.analysis_service import AnalysisService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.recovery_service import RecoveryService
from app.services.report_service import ReportService
from app.services.requirement_service import RequirementService
from app.store.analysis_store import AnalysisStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
from app.store.requirement_store import RequirementStore


@pytest.fixture()
def ready(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    docs = DocumentService(doc_store=DocumentStore(data_dir=data))
    astore = AnalysisStore(data_dir=data)
    analysis = AnalysisService(provider=MockProvider(), doc_store=DocumentStore(data_dir=data),
                               analysis_store=astore, project_service=projects)
    rstore = RequirementStore(data_dir=data)
    reqs = RequirementService(req_store=rstore, analysis_store=astore, project_service=projects)
    p = projects.create("Cluster")
    docs.create_manual(p.id, ManualRequirementRequest(text="Speed over CAN."))
    analysis.analyze(p.id)
    reqs.generate(p.id)
    reqs.approve(p.id, ApproveRequest())
    return p, data


def test_backup_and_list_and_restore(ready):
    p, data = ready
    rec = RecoveryService(data_dir=data)
    name = rec.backup(p.id)
    assert name in rec.list_versions(p.id)
    # delete a file then restore
    (data / p.id / "project.json").unlink()
    rec.restore(p.id, name)
    assert (data / p.id / "project.json").is_file()


def test_export_and_import_roundtrip(ready):
    p, data = ready
    rec = RecoveryService(data_dir=data)
    blob = rec.export_project(p.id)
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        assert any("project.json" in n for n in z.namelist())
    rec.import_project("copy-project", blob)
    assert (data / "copy-project" / "project.json").is_file()


def test_summary_notes_no_certification(ready):
    p, data = ready
    rep = ReportService(data_dir=data)
    summary = rep.summary(p.id)
    assert "not production-certified" in summary.lower()
    assert "Requirements:" in summary


def test_delivery_package_contains_summary_and_manifest(ready):
    p, data = ready
    rep = ReportService(data_dir=data)
    blob = rep.delivery_package(p.id)
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        names = z.namelist()
    assert "SUMMARY.md" in names
    assert "tool_manifest.json" in names
    assert any(n.startswith("project/") for n in names)
