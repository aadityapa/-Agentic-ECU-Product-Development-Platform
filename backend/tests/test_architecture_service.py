"""Phase 8 gate + Phase 9 architecture generation tests."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.requirement import ApproveRequest
from app.services.analysis_service import AnalysisService
from app.services.approval import RequirementsNotApproved
from app.services.architecture_service import ArchitectureService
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
    qstore = QuestionnaireStore(data_dir=data)
    qsvc = QuestionnaireService(q_store=qstore, analysis_store=astore)
    arch = ArchitectureService(
        arch_store=ArchitectureStore(data_dir=data),
        req_store=rstore,
        q_store=qstore,
        analysis_store=astore,
        project_service=projects,
    )
    return projects, docs, analysis, reqs, qsvc, arch


def _prep(projects, docs, analysis, reqs, qsvc, text):
    p = projects.create("Cluster")
    docs.create_manual(p.id, ManualRequirementRequest(text=text))
    analysis.analyze(p.id)
    qsvc.generate(p.id)
    reqs.generate(p.id)
    return p


def test_gate_blocks_before_approval(wired):
    projects, docs, analysis, reqs, qsvc, arch = wired
    p = _prep(projects, docs, analysis, reqs, qsvc, "Cluster shows speed over CAN. UDS supported.")
    with pytest.raises(RequirementsNotApproved):
        arch.generate(p.id)


def test_generate_after_approval(wired):
    projects, docs, analysis, reqs, qsvc, arch = wired
    p = _prep(projects, docs, analysis, reqs, qsvc, "Cluster shows speed, fuel over CAN. UDS supported.")
    reqs.approve(p.id, ApproveRequest())
    a = arch.generate(p.id)
    assert a.swcs  # SWC decomposition present
    assert any(m.name == "Dcm" for m in a.bsw)  # UDS -> Dcm
    assert any(m.name == "Can" for m in a.mcal)  # CAN -> Can driver
    assert any(m.name == "CanIf" for m in a.bsw)


def test_swcs_trace_to_requirements(wired):
    projects, docs, analysis, reqs, qsvc, arch = wired
    p = _prep(projects, docs, analysis, reqs, qsvc, "Cluster shows speed over CAN.")
    reqs.approve(p.id, ApproveRequest())
    a = arch.generate(p.id)
    assert any(s.requirementIds for s in a.swcs)


def test_generate_unlocks_swc_bsw_mcal_tabs(wired):
    projects, docs, analysis, reqs, qsvc, arch = wired
    p = _prep(projects, docs, analysis, reqs, qsvc, "Cluster shows speed over CAN.")
    reqs.approve(p.id, ApproveRequest())
    result = arch.generate(p.id)
    # SWC/BSW/MCAL are produced inside the architecture stage (folded in), not as
    # separate unlocked tabs.
    assert result.swcs
    assert result.bsw
    assert result.mcal


def test_approve_architecture_closes_decisions(wired):
    projects, docs, analysis, reqs, qsvc, arch = wired
    p = _prep(projects, docs, analysis, reqs, qsvc, "Cluster shows speed over CAN.")
    reqs.approve(p.id, ApproveRequest())
    arch.generate(p.id)
    approved = arch.approve(p.id)
    assert approved.approvalStatus.value == "approved"
    assert all(not d.open for d in approved.decisions)
