"""Phase 17 — test generation, results and coverage."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.requirement import ApproveRequest
from app.models.testing import RecordResultRequest, TestStatus
from app.services.analysis_service import AnalysisService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.requirement_service import RequirementService
from app.services.test_service import TestService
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
    tests = TestService(req_store=rstore, project_service=projects, data_dir=data)
    p = projects.create("Cluster")
    docs.create_manual(p.id, ManualRequirementRequest(text="Speed over CAN. UDS supported."))
    analysis.analyze(p.id)
    reqs.generate(p.id)
    reqs.approve(p.id, ApproveRequest())
    return p, tests


def test_generate_creates_requirement_tests(ready):
    p, tests = ready
    suite = tests.generate(p.id)
    assert suite.cases
    assert all(c.relatedRequirementIds for c in suite.cases)


def test_record_result_updates_coverage(ready):
    p, tests = ready
    suite = tests.generate(p.id)
    first = suite.cases[0]
    updated = tests.record(p.id, first.id, RecordResultRequest(status=TestStatus.PASS, actual="ok"))
    assert updated.coverage.requirements > 0


def test_all_pass_marks_validated(ready):
    p, tests = ready
    suite = tests.generate(p.id)
    for c in suite.cases:
        tests.record(p.id, c.id, RecordResultRequest(status=TestStatus.PASS, actual="ok"))
    assert tests.projects.get(p.id).status.value == "validated"


def test_results_survive_regeneration(ready):
    p, tests = ready
    suite = tests.generate(p.id)
    cid = suite.cases[0].id
    tests.record(p.id, cid, RecordResultRequest(status=TestStatus.PASS, actual="ok"))
    again = tests.generate(p.id)
    same = next(c for c in again.cases if c.id == cid)
    assert same.status == TestStatus.PASS
