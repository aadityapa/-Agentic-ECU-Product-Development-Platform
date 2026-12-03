"""Phase 12 (subset) — Excel export tests."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.services.analysis_service import AnalysisService
from app.services.document_service import DocumentService
from app.services.export_service import ExportService
from app.services.project_service import ProjectService
from app.services.requirement_service import RequirementService
from app.store.analysis_store import AnalysisStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
from app.store.requirement_store import RequirementStore

openpyxl = pytest.importorskip("openpyxl")


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    docs = DocumentService(doc_store=DocumentStore(data_dir=data))
    astore = AnalysisStore(data_dir=data)
    analysis = AnalysisService(
        provider=MockProvider(),
        doc_store=DocumentStore(data_dir=data),
        analysis_store=astore,
        project_service=projects,
    )
    rstore = RequirementStore(data_dir=data)
    reqs = RequirementService(req_store=rstore, analysis_store=astore, project_service=projects)
    export = ExportService(req_store=rstore)
    return projects, docs, analysis, reqs, export


def test_export_produces_workbook(wired):
    projects, docs, analysis, reqs, export = wired
    p = projects.create("Cluster")
    docs.create_manual(
        p.id,
        ManualRequirementRequest(text="Data over CAN. MCU shall have 256 KB flash."),
    )
    analysis.analyze(p.id)
    reqs.generate(p.id)

    path = export.requirement_workbook(p.id, "Cluster")
    assert path.is_file()

    wb = openpyxl.load_workbook(path)
    assert "Summary" in wb.sheetnames
    assert "Software" in wb.sheetnames
    assert "Traceability" in wb.sheetnames
    # traceability sheet has a header + at least one row
    tr = wb["Traceability"]
    assert tr.max_row >= 2


def test_export_empty_project_still_valid(wired):
    projects, _docs, _an, _reqs, export = wired
    p = projects.create("Empty")
    path = export.requirement_workbook(p.id, "Empty")
    assert path.is_file()
