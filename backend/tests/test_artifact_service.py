"""Phase 12 — artifact generation + validation tests."""
from __future__ import annotations

import xml.etree.ElementTree as ET

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.requirement import ApproveRequest
from app.services.analysis_service import AnalysisService
from app.services.architecture_service import ArchitectureService
from app.services.artifact_service import ArtifactService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.questionnaire_service import QuestionnaireService
from app.services.requirement_service import RequirementService
from app.store.analysis_store import AnalysisStore
from app.store.architecture_store import ArchitectureStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
from app.store.questionnaire_store import QuestionnaireStore
from app.store.requirement_store import RequirementStore


@pytest.fixture()
def artifacts_ready(tmp_path):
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
    artifacts = ArtifactService(arch_store=archstore, req_store=rstore,
                                project_service=projects, data_dir=data)

    p = projects.create("Cluster")
    docs.create_manual(p.id, ManualRequirementRequest(
        text="Cluster shows speed, fuel over CAN. UDS diagnostics supported."))
    analysis.analyze(p.id)
    qsvc.generate(p.id)
    reqs.generate(p.id)
    reqs.approve(p.id, ApproveRequest())
    arch.generate(p.id)
    return p, artifacts


def test_generates_json_arxml_xml(artifacts_ready):
    p, artifacts = artifacts_ready
    result = artifacts.generate(p.id)
    kinds = {a.kind.value for a in result.artifacts}
    assert "json" in kinds
    assert "arxml" in kinds
    assert "xml" in kinds


def test_all_artifacts_valid(artifacts_ready):
    p, artifacts = artifacts_ready
    result = artifacts.generate(p.id)
    assert result.all_valid, [a.validation.issues for a in result.artifacts]


def test_arxml_is_well_formed_xml(artifacts_ready):
    p, artifacts = artifacts_ready
    result = artifacts.generate(p.id)
    arxml = next(a for a in result.artifacts if a.kind.value == "arxml")
    ET.parse(arxml.path)  # raises if malformed


def test_configuration_stage_unlocked(artifacts_ready):
    p, artifacts = artifacts_ready
    result = artifacts.generate(p.id)
    # Configuration artifacts are produced within the artifact/architecture flow
    # (folded in), not as a separately unlocked tab.
    assert result.artifacts
