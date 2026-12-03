"""Phase 18 — safety & cybersecurity governance tests."""
from __future__ import annotations

import pytest

from app.models.questionnaire import (
    FieldType,
    Provenance,
    QuestionField,
    Questionnaire,
)
from app.services.governance_service import GovernanceService
from app.services.project_service import ProjectService
from app.store.file_store import FileStore
from app.store.questionnaire_store import QuestionnaireStore


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    qstore = QuestionnaireStore(data_dir=data)
    svc = GovernanceService(q_store=qstore, project_service=projects, data_dir=data)
    return projects, qstore, svc


def _q(pid, asil="B", secure=True):
    return Questionnaire(projectId=pid, fields=[
        QuestionField(id="safety.asil", section="s", label="asil", type=FieldType.SELECT,
                      value=asil, provenance=Provenance.USER_ENTERED),
        QuestionField(id="sec.secure_boot", section="s", label="sb", type=FieldType.BOOLEAN,
                      value=secure, provenance=Provenance.USER_ENTERED),
    ])


def test_generate_is_assist_only(wired):
    projects, qstore, svc = wired
    p = projects.create("ABS")
    p.ecuType = "ABS"
    projects.store.save(p)
    qstore.save(_q(p.id))
    gov = svc.generate(p.id)
    assert gov.certified is False
    assert "does not certify" in gov.disclaimer


def test_asil_flows_and_mechanisms_present(wired):
    projects, qstore, svc = wired
    p = projects.create("ABS")
    p.ecuType = "ABS"
    projects.store.save(p)
    qstore.save(_q(p.id, asil="D"))
    gov = svc.generate(p.id)
    assert gov.safety.asil == "D"
    assert gov.safety.safetyMechanisms  # ASIL D => mechanisms
    assert gov.safety.hazards


def test_security_reflects_secure_boot(wired):
    projects, qstore, svc = wired
    p = projects.create("GW")
    p.ecuType = "Gateway"
    projects.store.save(p)
    qstore.save(_q(p.id, secure=True))
    gov = svc.generate(p.id)
    assert gov.security.secureBoot is True
    assert gov.security.threats


def test_governance_unlocks_safety_security_tabs(wired):
    projects, qstore, svc = wired
    p = projects.create("X")
    qstore.save(_q(p.id))
    gov = svc.generate(p.id)
    # Safety & security are produced within governance (folded in), not as
    # separate unlocked tabs.
    assert gov.safety is not None
    assert gov.security is not None
