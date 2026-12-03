"""Phase 15 — simulation generation tests."""
from __future__ import annotations

import zipfile

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.requirement import ApproveRequest
from app.services.analysis_service import AnalysisService
from app.services.architecture_service import ArchitectureService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.questionnaire_service import QuestionnaireService
from app.services.requirement_service import RequirementService
from app.services.simulation_service import SimulationService
from app.store.analysis_store import AnalysisStore
from app.store.architecture_store import ArchitectureStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
from app.store.questionnaire_store import QuestionnaireStore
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
    qstore = QuestionnaireStore(data_dir=data)
    qsvc = QuestionnaireService(q_store=qstore, analysis_store=astore)
    archstore = ArchitectureStore(data_dir=data)
    arch = ArchitectureService(arch_store=archstore, req_store=rstore, q_store=qstore,
                               analysis_store=astore, project_service=projects)
    sim = SimulationService(arch_store=archstore, req_store=rstore,
                            project_service=projects, data_dir=data)
    p = projects.create("Cluster")
    docs.create_manual(p.id, ManualRequirementRequest(text="Cluster shows speed over CAN."))
    analysis.analyze(p.id)
    qsvc.generate(p.id)
    reqs.generate(p.id)
    reqs.approve(p.id, ApproveRequest())
    arch.generate(p.id)
    return p, sim


def test_generates_exportable_package(ready):
    p, sim = ready
    result = sim.generate(p.id)
    assert result.toolPresent is False
    assert result.packagePath
    with zipfile.ZipFile(result.packagePath) as z:
        names = z.namelist()
    assert any("network.cfg" in n for n in names)
    assert any("testcases.tsv" in n for n in names)


def test_test_cases_trace_to_requirements(ready):
    p, sim = ready
    result = sim.generate(p.id)
    assert result.testCases
    assert all(tc.requirementIds for tc in result.testCases)


def test_simulation_stage_unlocked(ready):
    p, sim = ready
    sim.generate(p.id)
    assert sim.projects.get(p.id).tabAvailability["simulation"] is True
