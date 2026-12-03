"""Phase 7 — structured requirement generation tests."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.requirement import ApprovalStatus, ApproveRequest, RequirementPatch
from app.services.analysis_service import AnalysisService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.requirement_service import NoAnalysis, RequirementService
from app.store.analysis_store import AnalysisStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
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
    reqs = RequirementService(
        req_store=RequirementStore(data_dir=data),
        analysis_store=astore,
        project_service=projects,
    )
    return projects, docs, analysis, reqs


def _prep(projects, docs, analysis, text):
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text=text))
    analysis.analyze(p.id)
    return p


def test_generate_without_analysis_raises(wired):
    projects, _docs, _an, reqs = wired
    p = projects.create("X")
    with pytest.raises(NoAnalysis):
        reqs.generate(p.id)


def test_generate_assigns_ids_and_groups(wired):
    projects, docs, analysis, reqs = wired
    p = _prep(
        projects, docs, analysis,
        "Data sent over CAN. The MCU shall have 256 KB flash. UDS diagnostics supported.",
    )
    generated = reqs.generate(p.id)
    assert generated
    groups = {r.group.value for r in generated}
    # communication -> software, memory -> hardware
    assert "software" in groups
    assert any(r.id.startswith("REQ-") for r in generated)


def test_generated_requirements_keep_traceability(wired):
    projects, docs, analysis, reqs = wired
    p = _prep(projects, docs, analysis, "Speed shown over CAN.")
    generated = reqs.generate(p.id)
    assert all(r.sourceStatementId for r in generated)
    assert all(r.source for r in generated)


def test_regenerate_does_not_duplicate_or_overwrite(wired):
    projects, docs, analysis, reqs = wired
    p = _prep(projects, docs, analysis, "Speed over CAN.")
    first = reqs.generate(p.id)
    # edit one requirement, then regenerate
    reqs.patch(p.id, first[0].id, RequirementPatch(title="Edited title"))
    second = reqs.generate(p.id)
    assert len(second) == len(first)  # no duplicates
    edited = next(r for r in second if r.id == first[0].id)
    assert edited.title == "Edited title"  # manual edit preserved


def test_approve_sets_status(wired):
    projects, docs, analysis, reqs = wired
    p = _prep(projects, docs, analysis, "Speed over CAN.")
    reqs.generate(p.id)
    approved = reqs.approve(p.id, ApproveRequest())
    assert all(r.approvalStatus == ApprovalStatus.APPROVED for r in approved)


def test_generate_unlocks_hardware_software_tabs(wired):
    projects, docs, analysis, reqs = wired
    p = _prep(projects, docs, analysis, "MCU shall have 256 KB flash. Data over CAN.")
    generated = reqs.generate(p.id)
    # HW/SW are folded into the requirements/architecture flow (no separate tabs);
    # generation still classifies statements into hardware & software groups.
    groups = {r.group.value for r in generated}
    assert "hardware" in groups
    assert "software" in groups
