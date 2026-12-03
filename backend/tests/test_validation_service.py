"""Phase 6 — validation tests."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.issue import ResolutionAction, ResolveRequest, Severity
from app.services.analysis_service import AnalysisService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.validation_service import (
    IgnoreNeedsJustification,
    ValidationService,
)
from app.store.analysis_store import AnalysisStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
from app.store.issue_store import IssueStore
from app.store.questionnaire_store import QuestionnaireStore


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
    validation = ValidationService(
        issue_store=IssueStore(data_dir=data),
        analysis_store=astore,
        q_store=QuestionnaireStore(data_dir=data),
        project_service=projects,
    )
    return projects, docs, analysis, validation


def test_validate_flags_ambiguous_and_unconfirmed_ecu(wired):
    projects, docs, analysis, validation = wired
    p = projects.create("X")
    docs.create_manual(
        p.id,
        ManualRequirementRequest(text="Cluster shows speed. It shall be fast."),
    )
    analysis.analyze(p.id)
    issues = validation.validate(p.id)
    rule_ids = {i.ruleId for i in issues}
    assert "ecu-unconfirmed" in rule_ids  # blocker: ECU not confirmed
    assert any(r.startswith("flag-") for r in rule_ids)
    # blocker sorted first
    assert issues[0].severity == Severity.BLOCKER


def test_ignore_requires_justification(wired):
    projects, docs, analysis, validation = wired
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text="It shall be fast."))
    analysis.analyze(p.id)
    issues = validation.validate(p.id)
    issue = issues[0]
    with pytest.raises(IgnoreNeedsJustification):
        validation.resolve(
            p.id, issue.id, ResolveRequest(action=ResolutionAction.IGNORED)
        )


def test_ignore_with_justification_succeeds(wired):
    projects, docs, analysis, validation = wired
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text="It shall be fast."))
    analysis.analyze(p.id)
    issues = validation.validate(p.id)
    issue = issues[0]
    resolved = validation.resolve(
        p.id,
        issue.id,
        ResolveRequest(action=ResolutionAction.IGNORED, justification="Accepted for prototype."),
    )
    assert resolved.resolved
    assert resolved.resolution.justification == "Accepted for prototype."


def test_resolutions_survive_revalidation(wired):
    projects, docs, analysis, validation = wired
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text="It shall be fast."))
    analysis.analyze(p.id)
    issues = validation.validate(p.id)
    flag_issue = next(i for i in issues if i.ruleId.startswith("flag-"))
    validation.resolve(
        p.id,
        flag_issue.id,
        ResolveRequest(action=ResolutionAction.ACCEPTED_RECOMMENDATION),
    )
    # re-validate: the resolution should persist
    again = validation.validate(p.id)
    same = next(i for i in again if i.id == flag_issue.id)
    assert same.resolved


def test_next_open_returns_highest_severity_first(wired):
    projects, docs, analysis, validation = wired
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text="Speed shall be fast."))
    analysis.analyze(p.id)
    validation.validate(p.id)
    nxt = validation.next_open(p.id)
    assert nxt is not None
    assert nxt.severity == Severity.BLOCKER
