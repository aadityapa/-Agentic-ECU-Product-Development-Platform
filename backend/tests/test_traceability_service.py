"""Phase 19 — traceability + impact analysis tests."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.requirement import ApproveRequest
from app.models.testing import RecordResultRequest, TestStatus
from app.services.analysis_service import AnalysisService
from app.services.architecture_service import ArchitectureService
from app.services.codegen_service import CodegenService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.questionnaire_service import QuestionnaireService
from app.services.requirement_service import RequirementService
from app.services.test_service import TestService
from app.services.traceability_service import TraceabilityService
from app.store.analysis_store import AnalysisStore
from app.store.architecture_store import ArchitectureStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
from app.store.questionnaire_store import QuestionnaireStore
from app.store.requirement_store import RequirementStore


@pytest.fixture()
def full(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    docs = DocumentService(doc_store=DocumentStore(data_dir=data))
    astore = AnalysisStore(data_dir=data)
    analysis = AnalysisService(provider=MockProvider(), doc_store=DocumentStore(data_dir=data),
                               analysis_store=astore, project_service=projects)
    rstore = RequirementStore(data_dir=data)
    reqs = RequirementService(req_store=rstore, analysis_store=astore, project_service=projects)
    qstore = QuestionnaireStore(data_dir=data)
    qsvc = QuestionnaireService(q_store=qstore, analysis_store=astore)
    archstore = ArchitectureStore(data_dir=data)
    arch = ArchitectureService(arch_store=archstore, req_store=rstore, q_store=qstore,
                               analysis_store=astore, project_service=projects)
    cg = CodegenService(arch_store=archstore, project_service=projects, data_dir=data, req_store=rstore)
    tests = TestService(req_store=rstore, arch_store=archstore, project_service=projects, data_dir=data)
    trace = TraceabilityService(req_store=rstore, arch_store=archstore, data_dir=data)

    p = projects.create("Cluster")
    docs.create_manual(p.id, ManualRequirementRequest(text="Cluster shows speed over CAN."))
    analysis.analyze(p.id)
    qsvc.generate(p.id)
    reqs.generate(p.id)
    reqs.approve(p.id, ApproveRequest())
    arch.generate(p.id)
    cg.generate(p.id)
    suite = tests.generate(p.id)
    tests.record(p.id, suite.cases[0].id, RecordResultRequest(status=TestStatus.PASS, actual="ok"))
    return p, trace, suite


def test_matrix_links_requirement_to_swc_code_test(full):
    p, trace, suite = full
    matrix = trace.matrix(p.id)
    assert matrix.links
    linked = [l for l in matrix.links if l.swcs and l.testCases]
    assert linked  # at least one requirement traces to SWC + test


def test_impact_report_lists_affected(full):
    p, trace, suite = full
    rid = suite.cases[0].relatedRequirementIds[0]
    report = trace.impact(p.id, rid)
    assert report.requirementId == rid
    assert report.affectedTests  # the test that covers it


def test_impact_unknown_requirement(full):
    p, trace, _suite = full
    report = trace.impact(p.id, "REQ-DOES-NOT-EXIST")
    assert "not found" in report.note.lower()
