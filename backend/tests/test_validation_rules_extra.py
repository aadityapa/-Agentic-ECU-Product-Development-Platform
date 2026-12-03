"""Release-1 gap-closure — additional deterministic validation rules."""
from __future__ import annotations

import uuid

from app.core import workflow
from app.models.project import Project, ProjectStatus
from app.models.questionnaire import (
    FieldType,
    Provenance,
    QuestionField,
    Questionnaire,
)
from app.validation import rules


def _project() -> Project:
    wf = workflow.initial_workflow()
    return Project(id=str(uuid.uuid4()), name="X", status=ProjectStatus.IN_PROGRESS,
                   ecuType="IPC", workflow=wf,
                   tabAvailability=workflow.derive_tab_availability(wf))


def _q(**flags) -> Questionnaire:
    fields = []
    for fid, val in flags.items():
        ftype = FieldType.NUMBER if fid.startswith("mem.") or fid.endswith("baud") else FieldType.BOOLEAN
        fields.append(QuestionField(id=fid, section="s", label=fid, type=ftype,
                                    value=val, provenance=Provenance.USER_ENTERED))
    return Questionnaire(projectId="p1", fields=fields)


def test_memory_budget_missing_flagged():
    issues = rules.run_all(_project(), None, _q(**{"comm.can": True}))
    assert any(i.ruleId == "mem-budget" for i in issues)


def test_diagnostic_inconsistency_flagged_without_diag_requirements():
    q = _q(**{"comm.can": True, "diag.uds": True})
    issues = rules.run_all(_project(), None, q)
    assert any(i.ruleId == "diag-inconsistent" for i in issues)


def test_no_diag_issue_when_uds_disabled():
    q = _q(**{"comm.can": True, "diag.uds": False})
    issues = rules.run_all(_project(), None, q)
    assert not any(i.ruleId == "diag-inconsistent" for i in issues)
