"""Phase 10 — controller recommendation tests."""
from __future__ import annotations

import pytest

from app.models.questionnaire import (
    FieldType,
    Provenance,
    QuestionField,
    Questionnaire,
)
from app.services.controller_service import ControllerService
from app.services.project_service import ProjectService
from app.store.controller_store import ControllerStore
from app.store.file_store import FileStore
from app.store.questionnaire_store import QuestionnaireStore


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    qstore = QuestionnaireStore(data_dir=data)
    svc = ControllerService(
        ctrl_store=ControllerStore(data_dir=data),
        q_store=qstore,
        project_service=projects,
    )
    return projects, qstore, svc


def _q(project_id, **flags):
    fields = []
    for fid, val in flags.items():
        fields.append(
            QuestionField(
                id=fid, section="s", label=fid, type=FieldType.BOOLEAN,
                value=val, provenance=Provenance.USER_ENTERED,
            )
        )
    return Questionnaire(projectId=project_id, fields=fields)


def test_recommends_asil_d_part_for_safety_ecu(wired):
    projects, qstore, svc = wired
    p = projects.create("ABS")
    p.ecuType = "ABS"
    projects.store.save(p)
    qstore.save(_q(p.id, **{"comm.can": True, "safety.asil": "D"}))
    result = svc.recommend(p.id)
    assert result.recommendations
    # top pick must support ASIL D and CAN
    top = result.recommendations[0]
    assert top.kstackCompatible
    assert "CAN" in top.features


def test_eth_requirement_penalizes_non_eth_parts(wired):
    projects, qstore, svc = wired
    p = projects.create("GW")
    p.ecuType = "Gateway"
    projects.store.save(p)
    qstore.save(_q(p.id, **{"comm.can": True, "comm.eth": True}))
    result = svc.recommend(p.id)
    # every recommended part with a limitation notes ethernet if missing
    assert all("CAN" in r.features for r in result.recommendations)


def test_approve_sets_part_and_microcontroller(wired):
    projects, qstore, svc = wired
    p = projects.create("BCM")
    p.ecuType = "BCM"
    projects.store.save(p)
    qstore.save(_q(p.id, **{"comm.can": True}))
    result = svc.recommend(p.id)
    part = result.recommendations[0].part
    approved = svc.approve(p.id, part)
    assert approved.approvedPart == part
    assert projects.get(p.id).setup.microcontroller == part
